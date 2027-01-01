import { Ok, type Result } from 'enso-common/src/utilities/data/result'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { YjsChannel, YjsChannelServer } from 'ydoc-channel'
import * as Ast from 'ydoc-shared/ast'
import { combineFileParts, splitFileContents } from 'ydoc-shared/ensoFile'
import { computeTextChecksum } from 'ydoc-shared/languageServer'
import type { Path } from 'ydoc-shared/languageServerTypes'
import { createModuleFlusher } from 'ydoc-shared/moduleFlusher'
import { moduleState } from 'ydoc-shared/ydocControl'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { LanguageServerSession, ModulePersistence } from '../languageServerSession'
import { deserializeIdMap, serializeIdMap } from '../serialization'
import type { JavaByteBufferClass } from '../YjsBinaryChannel'
import { applyTextEdit, noChannels, openWithGui, PROJECT_ROOT, sleep } from './sessionTestKit'

/**
 * Stands in for the Language Server's JSON-RPC channel callbacks (`YdocJsonRpcServer.ServerCallbacks`):
 * every channel it is handed becomes a numbered connection, and every request is answered on the
 * connection it arrived on.
 */
function fakeLanguageServer() {
  const requests: { connection: number; method: string }[] = []
  let connections = 0
  const server: YjsChannelServer = {
    onConnect: (untypedChannel) => {
      const channel = untypedChannel as YjsChannel<string>
      const connection = connections++
      channel.subscribe((raw) => {
        const message = JSON.parse(raw)
        if (typeof message.method !== 'string' || message.id == null) return
        requests.push({ connection, method: message.method })
        const result =
          message.method === 'session/initProtocolConnection' ?
            { contentRoots: [{ type: 'Project', id: PROJECT_ROOT }] }
          : message.method === 'file/list' ? { paths: [] }
          : null
        queueMicrotask(() =>
          channel.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })),
        )
      })
    },
  }
  return { server, requests, connections: () => connections }
}

describe('LanguageServerSession', () => {
  let session: LanguageServerSession | undefined

  afterEach(async () => {
    await session?.release()
    session = undefined
  })

  test('restarting the client re-reads the initial state over a new connection', async () => {
    const ls = fakeLanguageServer()
    session = LanguageServerSession.get(
      'ws://restart-test',
      ls.server,
      noChannels,
      noChannels,
      {} as JavaByteBufferClass,
    )
    await vi.waitFor(() => expect(ls.requests.map((r) => r.method)).toContain('file/list'))
    const connectionsBefore = ls.connections()
    const requestsBefore = ls.requests.length

    // `restartClient` is what the session does when handling a Language Server event fails.
    const restartClient = (session as any).restartClient.bind(session) as () => Promise<
      Result<void>
    >
    const result = await restartClient()
    expect(result.ok).toBe(true)

    const afterRestart = ls.requests.slice(requestsBefore)
    expect(afterRestart.map((r) => r.method)).toEqual(
      expect.arrayContaining(['session/initProtocolConnection', 'file/list']),
    )
    // Only the connection made by the restart serves requests; the earlier ones are closed.
    expect(ls.connections()).toBeGreaterThan(connectionsBefore)
    for (const request of afterRestart) {
      expect(request.connection).toBeGreaterThanOrEqual(connectionsBefore)
    }
  })

  test('a late release of a replaced session leaves its replacement registered', async () => {
    // The Language Server dropped, so the first session unregistered and the GUI's reconnect made a
    // second under the same URL; the first is only released when its last GUI socket closes (#593).
    const url = 'ws://replaced-test'
    const ls = fakeLanguageServer()
    const get = () =>
      LanguageServerSession.get(url, ls.server, noChannels, noChannels, {} as JavaByteBufferClass)
    const first = get()
    await vi.waitFor(() => expect(ls.requests.map((r) => r.method)).toContain('file/list'))
    ;(first as any).unregister()
    session = get()
    expect(session).not.toBe(first)

    await first.release()
    expect(LanguageServerSession.sessions.get(url)).toBe(session)
  })

  test('a released session never connects to the Language Server again', async () => {
    // Its retries outlive it: a session whose Language Server went away keeps reading its initial
    // state and then restarting its client on a backoff. Under the Node ydoc host, which outlives
    // its engines, a released session that reconnected opened the modules again on the restarted
    // engine, beside the session the GUI had moved to (#593).
    const ls = fakeLanguageServer()
    const released = LanguageServerSession.get(
      'ws://released-test',
      ls.server,
      noChannels,
      noChannels,
      {} as JavaByteBufferClass,
    )
    await vi.waitFor(() => expect(ls.requests.map((r) => r.method)).toContain('file/list'))
    await released.release()
    const connectionsBefore = ls.connections()
    const requestsBefore = ls.requests.length

    const restartClient = (released as any).restartClient.bind(released) as () => Promise<
      Result<void>
    >
    await restartClient()
    const readInitialState = (released as any).readInitialState.bind(released) as () => Promise<
      Result<void>
    >
    await readInitialState()

    expect(ls.connections()).toBe(connectionsBefore)
    expect(ls.requests.slice(requestsBefore)).toEqual([])
  })

  test('a session marks its index doc, so a GUI can tell a new session from its own', async () => {
    // A GUI that reconnects its index doc after the ydoc host restarted meets a session that has
    // none of its Language Server session, execution context or module docs (#593).
    const ls = fakeLanguageServer()
    const first = LanguageServerSession.get(
      'ws://mark-test-1',
      ls.server,
      noChannels,
      noChannels,
      {} as JavaByteBufferClass,
    )
    const second = LanguageServerSession.get(
      'ws://mark-test-2',
      ls.server,
      noChannels,
      noChannels,
      {} as JavaByteBufferClass,
    )
    try {
      const firstIds = first.model.serverSessions.toArray()
      const secondIds = second.model.serverSessions.toArray()
      expect(firstIds).toHaveLength(1)
      expect(secondIds).toHaveLength(1)
      expect(firstIds[0]).not.toEqual(secondIds[0])
    } finally {
      await first.release()
      await second.release()
    }
  })
})

const MAIN = 'main = 1\n'

/**
 * A Language Server with the modules `src/<name>` (each `content`, by default `MAIN`), that records edits and saves, and
 * lets a test hold edits, reads or saves back, or fail an edit or a save.
 */
function fakeLanguageServerWithModules(
  names: readonly string[] = ['Main.enso'],
  content: string = MAIN,
) {
  const saves: { path: string; currentVersion: string }[] = []
  const edits: { path: string; newVersion: string; execute: boolean }[] = []
  const state = {
    holdEdits: false,
    holdReads: false,
    /**
     * The file, as `file/read` gives it. The real Language Server gives the text of its buffer
     * instead, also after a change on disk (#1101).
     */
    disk: content,
    /** The Language Server's text of the module, which it saves. */
    buffer: content,
    /** Saves are never answered while set. */
    holdSaves: false,
    failNextSave: false,
    /** Every save finds that the file was changed. */
    isDiskChanged: false,
    /** How many of the next edits are rejected, as made to another version. */
    failNextEdits: 0,
  }
  let releaseEdits: (() => void)[] = []
  let heldReads: (() => void)[] = []
  let lastChannel: YjsChannel<string> | undefined
  const server: YjsChannelServer = {
    onConnect: (untypedChannel) => {
      const channel = untypedChannel as YjsChannel<string>
      channel.subscribe((raw) => {
        const message = JSON.parse(raw)
        if (typeof message.method !== 'string' || message.id == null) return
        lastChannel = channel
        const reply = (body: object) =>
          channel.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body }))
        const path = message.params?.path
        const where: string = path?.segments?.join('/') ?? ''
        switch (message.method) {
          case 'session/initProtocolConnection':
            return queueMicrotask(() =>
              reply({ result: { contentRoots: [{ type: 'Project', id: PROJECT_ROOT }] } }),
            )
          case 'file/list':
            return queueMicrotask(() =>
              reply({
                result: {
                  paths: names.map((name) => ({
                    type: 'File',
                    name,
                    path: { rootId: PROJECT_ROOT, segments: ['src'] },
                  })),
                },
              }),
            )
          case 'text/openFile':
            return queueMicrotask(() =>
              reply({
                result: {
                  writeCapability: { method: 'text/canEdit', registerOptions: { path } },
                  content,
                  currentVersion: computeTextChecksum(content),
                },
              }),
            )
          case 'file/read': {
            const answer = () => reply({ result: { contents: state.disk } })
            if (state.holdReads) heldReads.push(answer)
            else queueMicrotask(answer)
            return
          }
          case 'text/applyEdit': {
            edits.push({
              path: message.params.edit.path.segments.join('/'),
              newVersion: message.params.edit.newVersion,
              execute: message.params.execute,
            })
            if (state.failNextEdits > 0) {
              state.failNextEdits -= 1
              return queueMicrotask(() =>
                reply({ error: { code: 3003, message: 'invalid version' } }),
              )
            }
            for (const { range, text } of message.params.edit.edits)
              state.buffer = applyTextEdit(state.buffer, range, text)
            const answer = () => reply({ result: null })
            if (state.holdEdits) releaseEdits.push(answer)
            else queueMicrotask(answer)
            return
          }
          case 'text/save': {
            saves.push({ path: where, currentVersion: message.params.currentVersion })
            if (state.holdSaves) return
            if (state.isDiskChanged)
              return queueMicrotask(() =>
                reply({ error: { code: 3005, message: 'File modified on disk' } }),
              )
            if (state.failNextSave) {
              state.failNextSave = false
              return queueMicrotask(() => reply({ error: { code: 1000, message: 'disk full' } }))
            }
            return queueMicrotask(() => reply({ result: null }))
          }
          default:
            return queueMicrotask(() => reply({ result: null }))
        }
      })
    },
  }
  const release = () => {
    for (const answer of releaseEdits) answer()
    releaseEdits = []
  }
  const releaseReads = () => {
    for (const answer of heldReads) answer()
    heldReads = []
  }
  /** Send a notification, as the Language Server does, on the session's connection. */
  const notify = (method: string, params: object) =>
    lastChannel!.send(JSON.stringify({ jsonrpc: '2.0', method, params }))
  return {
    server,
    saves,
    edits,
    state,
    release,
    releaseReads,
    heldReads: () => heldReads.length,
    notify,
  }
}

describe('Edits made at the same time', () => {
  let session: LanguageServerSession | undefined
  afterEach(async () => {
    vi.restoreAllMocks()
    await session?.release()
    session = undefined
  })

  const method = (lines: string) => `main =\n    a = 1\n    ${lines}\n    a\n`
  // One edit takes the argument to a line of its own, where the other changes it. Merged, the
  // argument names a parent that does not hold it, and the module could not be printed.
  const BEFORE = 'x = foo (bar 1)'
  const EXTRACTED = 'b = bar 1\n    x = foo b'
  const CHANGED = 'x = foo (bar 2)'
  const savedCode = (ls: ReturnType<typeof fakeLanguageServerWithModules>) =>
    splitFileContents(ls.state.buffer).code

  test('by two clients: what they do afterwards is still saved, and reaches both', async () => {
    const repaired = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui('ws://two-clients', ls)
    session = gui.session
    const serverDoc = session.model.modules.get('Main.enso')!
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(serverDoc))
    new Ast.MutableModule(gui.guiDoc).syncToCode(method(EXTRACTED))
    new Ast.MutableModule(other).syncToCode(method(CHANGED))
    gui.deliver()
    Y.applyUpdate(serverDoc, Y.encodeStateAsUpdate(other), 'other')
    await vi.waitFor(() => expect(repaired).toHaveBeenCalled())
    // The clients take the server's doc with its repair.
    for (const doc of [gui.guiDoc, other]) Y.applyUpdate(doc, Y.encodeStateAsUpdate(serverDoc))
    const module = new Ast.MutableModule(gui.guiDoc)
    expect(new Ast.MutableModule(other).root()!.code()).toBe(module.root()!.code())

    module.syncToCode(method('later = 2'))
    gui.deliver()
    gui.flush('later')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'later', ok: true }]),
    )
    expect(savedCode(ls)).toBe(method('later = 2'))
    expect(new Ast.MutableModule(serverDoc).root()!.code()).toBe(method('later = 2'))
  })

  test.each([
    { file: EXTRACTED, typed: CHANGED },
    { file: CHANGED, typed: EXTRACTED },
  ])(
    'by one person, as the file changes on disk ($file, and $typed typed)',
    async ({ file, typed }) => {
      const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
      const gui = await openWithGui(`ws://file-changed-${file.length}`, ls)
      session = gui.session
      const path = { rootId: PROJECT_ROOT, segments: ['src', 'Main.enso'] } as Path
      const module = session.tryGetExistingModuleModel(path)!
      // The session reads the changed file; the edit arrives before the answer.
      ls.state.disk = method(file)
      ls.state.holdReads = true
      const reloaded = module.reload()
      await vi.waitFor(() => expect(ls.heldReads()).toBe(1))
      new Ast.MutableModule(gui.guiDoc).syncToCode(method(typed))
      gui.deliver()
      ls.state.buffer = ls.state.disk
      ls.releaseReads()
      expect((await reloaded).ok).toBe(true)
      // Both changed the same line: both versions are there, and nothing had to be repaired.
      await vi.waitFor(() => expect(savedCode(ls)).toBe(method(`${file}\n    ${typed}`)))

      const serverDoc = session.model.modules.get('Main.enso')!
      Y.applyUpdate(gui.guiDoc, Y.encodeStateAsUpdate(serverDoc))
      new Ast.MutableModule(gui.guiDoc).syncToCode(method('later = 2'))
      gui.deliver()
      await vi.waitFor(() => expect(savedCode(ls)).toBe(method('later = 2')))
    },
  )

  test('by one person, after an edit that was refused: both are kept', async () => {
    const repaired = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui('ws://refused-edit', ls)
    session = gui.session
    const module = new Ast.MutableModule(gui.guiDoc)
    // The session opens the file again, which has the text from before; the next edit arrives first.
    ls.state.failNextEdits = 1
    module.syncToCode(method(EXTRACTED))
    gui.deliver()
    const both = method('b = bar 2\n    x = foo b')
    module.syncToCode(both)
    gui.deliver()
    await vi.waitFor(() => expect(savedCode(ls)).toBe(both))
    expect(repaired).not.toHaveBeenCalled()

    const serverDoc = session.model.modules.get('Main.enso')!
    Y.applyUpdate(gui.guiDoc, Y.encodeStateAsUpdate(serverDoc))
    expect(module.root()!.code()).toBe(both)
    module.syncToCode(method('later = 2'))
    gui.deliver()
    await vi.waitFor(() => expect(savedCode(ls)).toBe(method('later = 2')))
  })

  /** Open a module in a session, and make the next update it gets from the GUI fail. */
  async function withFailingUpdate(url: string) {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui(url, ls)
    session = gui.session
    const failing = vi
      .spyOn(Ast.MutableModule.prototype, 'applyUpdate')
      .mockImplementationOnce(() => {
        throw new Error('not applied')
      })
    const edit = (lines: string) => {
      new Ast.MutableModule(gui.guiDoc).syncToCode(method(lines))
      gui.deliver()
    }
    edit('x = 2')
    await vi.waitFor(() => expect(errors).toHaveBeenCalled())
    expect(failing).toHaveBeenCalled()
    expect(savedCode(ls)).toBe(method(BEFORE))
    return { ls, gui, edit }
  }

  test('an edit that could not be applied is kept, and is saved with the next', async () => {
    const { ls, edit } = await withFailingUpdate('ws://not-applied')
    edit('x = 2\n    y = 3')
    await vi.waitFor(() => expect(savedCode(ls)).toBe(method('x = 2\n    y = 3')))
  })

  test('an edit that could not be applied is written when a version is saved', async () => {
    const { ls, gui } = await withFailingUpdate('ws://not-applied-flush')
    gui.flush('saved')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'saved', ok: true }]),
    )
    expect(savedCode(ls)).toBe(method('x = 2'))
  })

  test('while an edit cannot be applied, saving a version waits without holding up the rest', async () => {
    const { ls, gui } = await withFailingUpdate('ws://never-applied')
    const tries = vi.spyOn(Ast.MutableModule.prototype, 'applyUpdate').mockImplementation(() => {
      throw new Error('not applied')
    })
    tries.mockClear()
    ModulePersistence.FLUSH_DEADLINE_MS = 300
    let ticks = 0
    const timer = setInterval(() => ticks++, 10)
    try {
      gui.flush('refused')
      await vi.waitFor(() =>
        expect(gui.answers).toEqual([
          {
            type: 'flushed',
            id: 'refused',
            ok: false,
            error: expect.stringContaining('did not reach the Language Server in time'),
          },
        ]),
      )
    } finally {
      clearInterval(timer)
      ModulePersistence.FLUSH_DEADLINE_MS = 4_000
    }
    expect(ticks).toBeGreaterThan(3)
    expect(tries.mock.calls.length).toBeLessThan(20)
    expect(ls.saves).toEqual([])
  })

  test('while the file is read again, saving a version waits without holding up the rest', async () => {
    const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui('ws://flush-in-reload', ls)
    session = gui.session
    const path = { rootId: PROJECT_ROOT, segments: ['src', 'Main.enso'] } as Path
    const module = session.tryGetExistingModuleModel(path)!
    await vi.waitFor(async () => expect((await module.reload()).ok).toBe(true))
    // Never answered.
    ls.state.holdReads = true
    void module.reload()
    await vi.waitFor(() => expect(ls.heldReads()).toBe(1))
    ModulePersistence.FLUSH_DEADLINE_MS = 300
    let ticks = 0
    const timer = setInterval(() => ticks++, 10)
    try {
      gui.flush('refused')
      await vi.waitFor(() => expect(gui.answers).toHaveLength(1))
    } finally {
      clearInterval(timer)
      ModulePersistence.FLUSH_DEADLINE_MS = 4_000
    }
    expect(ticks).toBeGreaterThan(3)
  })

  test('the end of a session writes the edits that are not written yet', async () => {
    const { ls } = await withFailingUpdate('ws://not-applied-end')
    await session!.release()
    session = undefined
    expect(savedCode(ls)).toBe(method('x = 2'))

    const waiting = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui('ws://waiting-end', waiting)
    const module = new Ast.MutableModule(gui.guiDoc)
    waiting.state.holdEdits = true
    module.syncToCode(method('x = 2'))
    gui.deliver()
    await vi.waitFor(() => expect(waiting.edits).toHaveLength(1))
    module.syncToCode(method('x = 3'))
    gui.deliver()
    const released = gui.session.release()
    waiting.state.holdEdits = false
    waiting.release()
    await released
    expect(savedCode(waiting)).toBe(method('x = 3'))
  })

  test('the end of a session does not wait for ever for an edit that is not answered', async () => {
    ModulePersistence.DISPOSE_DEADLINE_MS = 50
    try {
      const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
      const gui = await openWithGui('ws://unanswered-end', ls)
      ls.state.holdEdits = true
      new Ast.MutableModule(gui.guiDoc).syncToCode(method('x = 2'))
      gui.deliver()
      await vi.waitFor(() => expect(ls.edits).toHaveLength(1))
      await gui.session.release()
    } finally {
      ModulePersistence.DISPOSE_DEADLINE_MS = 3_000
    }
  })

  test('a reload that fails does not keep the later ones waiting', async () => {
    const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui('ws://failing-reload', ls)
    session = gui.session
    const path = { rootId: PROJECT_ROOT, segments: ['src', 'Main.enso'] } as Path
    const module = session.tryGetExistingModuleModel(path)!
    await vi.waitFor(async () => expect((await module.reload()).ok).toBe(true))
    ls.state.disk = method('x = 5')
    ls.state.buffer = ls.state.disk
    vi.spyOn(Ast.MutableModule.prototype, 'edit').mockImplementationOnce(() => {
      throw new Error('cannot be printed')
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await module.reload()).ok).toBe(false)
    expect(errors).toHaveBeenCalled()
    expect((await module.reload()).ok).toBe(true)
    const serverDoc = session.model.modules.get('Main.enso')!
    expect(new Ast.MutableModule(serverDoc).root()!.code()).toBe(method('x = 5'))
    // And edits are still saved.
    Y.applyUpdate(gui.guiDoc, Y.encodeStateAsUpdate(serverDoc))
    new Ast.MutableModule(gui.guiDoc).syncToCode(method('x = 6'))
    gui.deliver()
    await vi.waitFor(() => expect(savedCode(ls)).toBe(method('x = 6')))
  })

  test('an edit that cannot be written is not reported as saved, and is saved with the next', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ls = fakeLanguageServerWithModules(['Main.enso'], method(BEFORE))
    const gui = await openWithGui('ws://cannot-write', ls)
    session = gui.session
    const passedOn = vi.fn()
    session.model.modules.get('Main.enso')!.on('update', passedOn)
    const module = new Ast.MutableModule(gui.guiDoc)
    // Node state that no client writes, and that writing the file throws on.
    module.root()!.setNodeMetadata({ position: { x: 0, y: 0 }, displaced: {} as any })
    module.syncToCode(method('x = 2'))
    gui.deliver()
    await vi.waitFor(() => expect(errors).toHaveBeenCalled())
    gui.flush('refused')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([
        {
          type: 'flushed',
          id: 'refused',
          ok: false,
          error: expect.stringContaining('could not be written'),
        },
      ]),
    )
    expect(ls.saves).toEqual([])
    // The other clients still get every update.
    expect(passedOn).toHaveBeenCalled()

    // The next edit changes no text, but the text of the one before goes with it.
    passedOn.mockClear()
    module.root()!.setNodeMetadata({ displaced: undefined })
    gui.deliver()
    expect(passedOn).toHaveBeenCalled()
    await vi.waitFor(() => expect(savedCode(ls)).toBe(method('x = 2')))
    gui.flush('saved')
    await vi.waitFor(() =>
      expect(gui.answers).toContainEqual({ type: 'flushed', id: 'saved', ok: true }),
    )
  })
})

describe('flush', () => {
  let flushSession: LanguageServerSession | undefined
  afterEach(async () => {
    vi.restoreAllMocks()
    await flushSession?.release()
    flushSession = undefined
  })

  test('waits for the GUI’s last edit to arrive and reach the LS, then saves its version', async () => {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-waits', ls)
    flushSession = gui.session
    new Ast.MutableModule(gui.guiDoc).syncToCode('main = 2\n')
    ls.state.holdEdits = true
    gui.flush('one')
    await sleep(50)
    // The edit has not arrived: nothing is saved yet.
    expect(ls.saves).toEqual([])
    gui.deliver()
    await vi.waitFor(() => expect(ls.edits).toHaveLength(1))
    await sleep(50)
    // It has arrived, but the LS has not applied it: still nothing.
    expect(ls.saves).toEqual([])
    ls.release()
    await vi.waitFor(() => expect(gui.answers).toEqual([{ type: 'flushed', id: 'one', ok: true }]))
    expect(ls.saves).toEqual([{ path: 'src/Main.enso', currentVersion: ls.edits[0]!.newVersion }])
  })

  test('waits for a last edit that only deletes (it advances no clock)', async () => {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-delete-only', ls)
    flushSession = gui.session
    const root = new Ast.MutableModule(gui.guiDoc).root()!
    root.setNodeMetadata({ colorOverride: 'red' })
    gui.deliver()
    root.setNodeMetadata({ colorOverride: undefined })
    gui.flush('delete')
    await sleep(50)
    // Only the deletion is missing, and the state vector cannot show it: nothing is saved yet.
    expect(ls.saves).toEqual([])
    gui.deliver()
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'delete', ok: true }]),
    )
    expect(ls.saves).toHaveLength(1)
  })

  test('declines when the file goes on being changed on disk', async () => {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-declines', ls)
    flushSession = gui.session
    ls.state.isDiskChanged = true
    gui.flush('two')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([
        {
          type: 'flushed',
          id: 'two',
          ok: false,
          error: expect.stringContaining('modified on disk'),
        },
      ]),
    )
    expect(ls.saves).toHaveLength(2)
  })

  test('a failed save is reported, and retried once after the auto-save delay', async () => {
    ModulePersistence.SAVE_RETRY_MS = 50
    try {
      const ls = fakeLanguageServerWithModules()
      const gui = await openWithGui('ws://flush-retries', ls)
      flushSession = gui.session
      ls.state.failNextSave = true
      gui.flush('three')
      await vi.waitFor(() =>
        expect(gui.answers).toEqual([
          { type: 'flushed', id: 'three', ok: false, error: expect.stringContaining('disk full') },
        ]),
      )
      await vi.waitFor(() => expect(ls.saves).toHaveLength(2))
    } finally {
      ModulePersistence.SAVE_RETRY_MS = 6_000
    }
  })

  test('an edit that never arrives fails the flush at the deadline', async () => {
    ModulePersistence.FLUSH_DEADLINE_MS = 100
    try {
      const ls = fakeLanguageServerWithModules()
      const gui = await openWithGui('ws://flush-never', ls)
      flushSession = gui.session
      new Ast.MutableModule(gui.guiDoc).syncToCode('main = 3\n')
      gui.flush('four')
      await vi.waitFor(() =>
        expect(gui.answers).toEqual([
          {
            type: 'flushed',
            id: 'four',
            ok: false,
            error: expect.stringContaining('did not arrive'),
          },
        ]),
      )
      expect(ls.saves).toEqual([])
    } finally {
      ModulePersistence.FLUSH_DEADLINE_MS = 4_000
    }
  })

  test('one deadline bounds the whole flush, Language Server requests included', async () => {
    ModulePersistence.FLUSH_DEADLINE_MS = 200
    try {
      const ls = fakeLanguageServerWithModules()
      const gui = await openWithGui('ws://flush-slow-ls', ls)
      flushSession = gui.session
      ls.state.holdSaves = true
      const started = Date.now()
      gui.flush('slow')
      await vi.waitFor(() =>
        expect(gui.answers).toEqual([
          {
            type: 'flushed',
            id: 'slow',
            ok: false,
            error: expect.stringContaining('did not save src/Main.enso in time'),
          },
        ]),
      )
      expect(Date.now() - started).toBeLessThan(600)
    } finally {
      ModulePersistence.FLUSH_DEADLINE_MS = 4_000
    }
  })

  test('an edit the Language Server rejected is sent again, and is in the version saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-rejected-edit', ls)
    flushSession = gui.session
    new Ast.MutableModule(gui.guiDoc).syncToCode('main = 4\n')
    ls.state.failNextEdits = 1
    gui.flush('sent-again')
    gui.deliver()
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'sent-again', ok: true }]),
    )
    expect(splitFileContents(ls.state.buffer).code).toBe('main = 4\n')
    expect(ls.saves).toEqual([
      { path: 'src/Main.enso', currentVersion: ls.edits.at(-1)!.newVersion },
    ])
  })

  test('an edit the Language Server goes on rejecting fails the flush', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-dropped-edit', ls)
    flushSession = gui.session
    new Ast.MutableModule(gui.guiDoc).syncToCode('main = 4\n')
    ls.state.failNextEdits = Infinity
    gui.flush('dropped')
    gui.deliver()
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([
        {
          type: 'flushed',
          id: 'dropped',
          ok: false,
          error: expect.stringContaining('could not be written'),
        },
      ]),
    )
    expect(ls.saves).toEqual([])
    // The flush has it sent again, once more as often.
    expect(ls.edits).toHaveLength(2 * ModulePersistence.MAX_REJECTIONS)
  })

  test('saves every module named', async () => {
    const names = ['Main.enso', 'Other.enso']
    const ls = fakeLanguageServerWithModules(names)
    const gui = await openWithGui('ws://flush-many', ls, names)
    flushSession = gui.session
    new Ast.MutableModule(gui.guiDocs.get('Main.enso')!).syncToCode('main = 5\n')
    new Ast.MutableModule(gui.guiDocs.get('Other.enso')!).syncToCode('main = 6\n')
    gui.deliver()
    gui.flush('many')
    await vi.waitFor(() => expect(gui.answers).toEqual([{ type: 'flushed', id: 'many', ok: true }]))
    expect(ls.saves.map((save) => save.path).sort()).toEqual(['src/Main.enso', 'src/Other.enso'])
  })

  test('a module the session does not know is skipped', async () => {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-unknown', ls)
    flushSession = gui.session
    gui.flushModules('unknown', { 'no-such-guid': moduleState(new Y.Doc()) })
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'unknown', ok: true }]),
    )
    expect(ls.saves).toEqual([])
  })

  test('a flush that throws is answered as a failure', async () => {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-throws', ls)
    flushSession = gui.session
    vi.spyOn(gui.session, 'flush').mockRejectedValue(new Error('boom'))
    gui.flush('throws')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([
        { type: 'flushed', id: 'throws', ok: false, error: expect.stringContaining('boom') },
      ]),
    )
  })

  test('the wire contract: the GUI’s flusher against the session', async () => {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui('ws://flush-wire', ls)
    flushSession = gui.session
    const flusher = createModuleFlusher(gui.session.indexDoc.doc, () => [gui.guiDoc])
    try {
      new Ast.MutableModule(gui.guiDoc).syncToCode('main = 7\n')
      gui.deliver()
      expect(await flusher.flush()).toEqual({ kind: 'flushed' })
      expect(ls.saves).toEqual([
        { path: 'src/Main.enso', currentVersion: ls.edits.at(-1)!.newVersion },
      ])
      ls.state.isDiskChanged = true
      expect(await flusher.flush()).toEqual({
        kind: 'declined',
        reason: expect.stringContaining('modified on disk'),
      })
    } finally {
      flusher.close()
    }
  })
})

describe('sendEdits', () => {
  let session: LanguageServerSession | undefined
  let flusher: ReturnType<typeof createModuleFlusher> | undefined
  afterEach(async () => {
    flusher?.close()
    await session?.release()
    flusher = session = undefined
  })

  /** A GUI with an edit that the session has not got, which asks for the edits to be sent. */
  async function editInGui(url: string) {
    const ls = fakeLanguageServerWithModules()
    const gui = await openWithGui(url, ls)
    session = gui.session
    flusher = createModuleFlusher(gui.session.indexDoc.doc, () => [gui.guiDoc])
    new Ast.MutableModule(gui.guiDoc).syncToCode('main = 8\n')
    const editsBefore = ls.edits.length
    const sent = flusher.sendEdits()
    let isAnswered = false
    void sent.then(() => (isAnswered = true))
    return { ls, gui, sent, editsBefore, isAnswered: () => isAnswered }
  }

  test('is answered when the Language Server has the edits, and saves nothing', async () => {
    const { ls, gui, sent, editsBefore, isAnswered } = await editInGui('ws://send-edits')
    await sleep(200)
    expect(isAnswered()).toBe(false)
    gui.deliver()
    expect(await sent).toEqual(Ok())
    expect(ls.edits.length).toBeGreaterThan(editsBefore)
    expect(ls.saves).toEqual([])
  })

  test('says so when the Language Server does not take them', async () => {
    const { ls, gui, sent } = await editInGui('ws://send-edits-refused')
    ls.state.failNextEdits = Infinity
    gui.deliver()
    const result = await sent
    expect(result.ok).toBe(false)
    expect(ls.saves).toEqual([])
  })
})

/** The new-project template, as the Project Manager copies it into every new project. */
const TEMPLATE_MAIN = fileURLToPath(
  new URL('../../../../lib/scala/pkg/src/main/resources/default/src/Main.enso', import.meta.url),
)
/** The id the template's idMap gives the welcome node, `Data.read Examples.welcome`. */
const WELCOME_NODE = 'fcf199e6-d2b1-44b7-be92-a47545d6a593' as ExternalId

describe('the new-project template', () => {
  let templateSession: LanguageServerSession | undefined
  afterEach(async () => {
    await templateSession?.release()
    templateSession = undefined
  })

  // The idMap's spans are resolved against the code in the metadata's `snapshot` whenever that
  // differs from the file's code, so a template whose code changes without a regenerated
  // snapshot loses the welcome node's id, and with it the open visualization the getting-started
  // tests wait for (#482).
  test('opens with the welcome node’s id and its visualization shown', async () => {
    const template = readFileSync(TEMPLATE_MAIN, 'utf8')
    const ls = fakeLanguageServerWithModules(['Main.enso'], template)
    const gui = await openWithGui('ws://new-project-template', ls)
    templateSession = gui.session
    const module = new Ast.MutableModule(gui.session.model.modules.get('Main.enso')!)
    let welcome: Ast.Ast | undefined
    Ast.visitRecursive(module.root()!, (ast) => {
      if (ast.externalId === WELCOME_NODE) welcome ??= ast
    })
    expect(welcome?.code()).toBe('Data.read Examples.welcome')
    expect(welcome?.nodeMetadata.get('visualization')?.visible).toBe(true)
  })

  // The template carries every AST's id, so the server has none to assign and sends no edit: the
  // engine's first compile already has every id, and nothing aborts it (spec section 1, fix 3).
  test('opens without an edit to the Language Server', async () => {
    const ls = fakeLanguageServerWithModules(['Main.enso'], readFileSync(TEMPLATE_MAIN, 'utf8'))
    const gui = await openWithGui('ws://template-no-edit', ls)
    templateSession = gui.session
    await sleep(200)
    expect(ls.edits).toEqual([])
  })

  // `UPDATE_TEMPLATE_ID_MAP=1` rewrites the template's id map with every AST's id, exactly as
  // `syncFileContents` would assign them; the ids the file already has are kept.
  test.runIf(process.env.UPDATE_TEMPLATE_ID_MAP === '1')(
    'writes the template’s full id map',
    () => {
      const { code, idMapJson, metadataJson } = splitFileContents(
        readFileSync(TEMPLATE_MAIN, 'utf8'),
      )
      const module = new Ast.MutableModule(new Y.Doc())
      const { root, spans } = Ast.parseModuleWithSpans(code, module)
      module.setRoot(root)
      Ast.setExternalIds(module, spans, deserializeIdMap(idMapJson!))
      const idMap = Ast.spanMapToIdMap(spans)
      writeFileSync(
        TEMPLATE_MAIN,
        combineFileParts({ code, idMapJson: serializeIdMap(idMap), metadataJson: metadataJson! }),
      )
    },
  )
})

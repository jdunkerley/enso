import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { YjsChannel, YjsChannelServer } from 'ydoc-channel'
import * as Ast from 'ydoc-shared/ast'
import { combineFileParts, splitFileContents } from 'ydoc-shared/ensoFile'
import { computeTextChecksum } from 'ydoc-shared/languageServer'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { ModulePersistence, type LanguageServerSession } from '../languageServerSession'
import { withUnixLineEnds } from '../outsideChange'
import { applyTextEdit, mergeFiles, openWithGui, PROJECT_ROOT, sleep } from './sessionTestKit'

const PATH = { rootId: PROJECT_ROOT, segments: ['src', 'Main.enso'] }

/**
 * Stands in for the Language Server with one module, and treats its text as the real one does
 * (`CollaborativeBuffer.scala`): `file/read` answers from the open buffer, an edit must name the
 * buffer's version, edits are saved after a delay and on closing, nothing is written over a file that
 * was changed outside, and such a change is merged into the buffer a moment after it was made.
 */
function textServer(content: string) {
  const SETTLE_MS = 20
  const state = {
    disk: content,
    autoSaveMs: 150,
    /** The file's time: every write moves it, and so does a touch. */
    time: 0,
    /** Answers to edits are held back while set. */
    holdEdits: false,
    /** Answers to `file/read` are held back while set. They have the contents of when it was asked. */
    holdReads: false,
    /** Every edit is refused while set, not for its version. */
    refuseEdits: false,
  }
  let buffer: string | undefined
  /** What the server last read or wrote. */
  let known = withUnixLineEnds(content)
  let autoSave: ReturnType<typeof setTimeout> | undefined
  let settling: ReturnType<typeof setTimeout> | undefined
  const held: (() => void)[] = []
  const waitingReads: (() => void)[] = []
  const rejected: string[] = []
  let channel: YjsChannel<string> | undefined
  const notify = (method: string, params: object) =>
    channel?.send(JSON.stringify({ jsonrpc: '2.0', method, params }))

  /** The file, as the server compares it and gives it to clients. */
  const onDisk = () => withUnixLineEnds(state.disk)
  /** Keeps the line ends that the file has. */
  const write = (text: string) => {
    const isWindows = /\r\n/.test(state.disk) && !/[^\r]\n/.test(state.disk)
    known = text
    state.disk = isWindows ? text.replaceAll('\n', '\r\n') : text
    state.time += 1
  }
  const takeIn = () => {
    clearTimeout(settling)
    settling = undefined
    if (buffer != null && onDisk() !== known) {
      buffer = mergeFiles(known, state.disk, buffer)
      known = onDisk()
      notify('text/fileModifiedOnDisk', { path: PATH })
      if (buffer !== known) scheduleAutoSave()
    }
    for (const answer of waitingReads.splice(0)) answer()
  }
  const save = () => {
    autoSave = undefined
    if (buffer == null) return
    if (onDisk() !== known) return takeIn()
    write(buffer)
    notify('text/autoSave', { path: PATH })
  }
  const scheduleAutoSave = () => {
    clearTimeout(autoSave)
    autoSave = setTimeout(save, state.autoSaveMs)
  }
  const settle = () => {
    clearTimeout(settling)
    settling = setTimeout(takeIn, SETTLE_MS)
  }
  const watcherEvent = () => {
    notify('file/event', { path: PATH, kind: 'Modified' })
    settle()
  }

  const handle = (method: string, params: any): { result: unknown } | { error: object } => {
    switch (method) {
      case 'session/initProtocolConnection':
        return { result: { contentRoots: [{ type: 'Project', id: PROJECT_ROOT }] } }
      case 'file/list':
        return {
          result: {
            paths: [
              {
                type: 'File',
                name: 'Main.enso',
                path: { rootId: PROJECT_ROOT, segments: ['src'] },
              },
            ],
          },
        }
      case 'text/openFile':
        if (buffer == null) buffer = known = onDisk()
        return {
          result: {
            writeCapability: { method: 'text/canEdit', registerOptions: { path: PATH } },
            content: buffer,
            currentVersion: computeTextChecksum(buffer),
          },
        }
      case 'file/info': {
        const time = `2026-12-31T10:00:${String(state.time).padStart(2, '0')}Z`
        return {
          result: {
            attributes: {
              creationTime: time,
              lastAccessTime: time,
              lastModifiedTime: time,
              kind: { type: 'File', name: 'Main.enso', path: PATH },
              byteSize: state.disk.length,
            },
          },
        }
      }
      case 'file/read':
        return { result: { contents: buffer ?? state.disk } }
      case 'text/applyEdit': {
        const { oldVersion, newVersion, edits } = params.edit
        if (buffer == null) return { error: { code: 3001, message: 'File not opened' } }
        if (state.refuseEdits) {
          rejected.push(newVersion)
          return { error: { code: 3002, message: 'Refused' } }
        }
        if (oldVersion !== computeTextChecksum(buffer)) {
          rejected.push(newVersion)
          return { error: { code: 3003, message: 'Invalid version' } }
        }
        let text = buffer
        for (const edit of edits) text = applyTextEdit(text, edit.range, edit.text)
        if (computeTextChecksum(text) !== newVersion)
          return { error: { code: 3002, message: 'The edit does not give the version it names' } }
        buffer = text
        scheduleAutoSave()
        return { result: null }
      }
      case 'text/save':
        if (params.currentVersion !== computeTextChecksum(buffer!))
          return { error: { code: 3003, message: 'Invalid version' } }
        if (onDisk() !== known) {
          settle()
          return { error: { code: 3005, message: 'File modified on disk' } }
        }
        clearTimeout(autoSave)
        write(buffer!)
        return { result: null }
      case 'text/closeFile':
        if (autoSave != null) {
          if (onDisk() !== known) takeIn()
          clearTimeout(autoSave)
          autoSave = undefined
          write(buffer!)
        }
        clearTimeout(settling)
        settling = undefined
        buffer = undefined
        return { result: null }
      default:
        return { result: null }
    }
  }

  const server: YjsChannelServer = {
    onConnect: (untyped) => {
      const connected = untyped as YjsChannel<string>
      connected.subscribe((raw) => {
        const message = JSON.parse(raw)
        if (typeof message.method !== 'string' || message.id == null) return
        channel = connected
        const answer = () => {
          const body = handle(message.method, message.params)
          const reply = () =>
            connected.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body }))
          const isHeld =
            (message.method === 'text/applyEdit' && state.holdEdits) ||
            (message.method === 'file/read' && state.holdReads)
          if (isHeld) held.push(reply)
          else reply()
        }
        // A client is not given the old text while newer is about to be read.
        if (message.method === 'file/read' && settling != null) waitingReads.push(answer)
        else queueMicrotask(answer)
      })
    },
  }
  return {
    server,
    state,
    rejected,
    code: () => splitFileContents(state.disk).code,
    /** Another program writes the file. */
    changeOutside: (text: string) => {
      state.disk = text
      state.time += 1
      watcherEvent()
    },
    /** Another program writes the file, and the watcher is late. */
    changeOutsideUnseen: (text: string) => {
      state.disk = text
      state.time += 1
    },
    touch: () => {
      state.time += 1
      watcherEvent()
    },
    takeInNow: takeIn,
    held: () => held.length,
    release: () => {
      state.holdEdits = state.holdReads = false
      for (const reply of held.splice(0)) reply()
    },
  }
}

const program = (...lines: string[]) => `main =\n${lines.map((line) => `    ${line}\n`).join('')}`

describe('A file that another program changes while it is open', () => {
  let session: LanguageServerSession | undefined
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(async () => {
    await session?.release()
    session = undefined
    vi.restoreAllMocks()
  })

  let count = 0
  /** A module that is open in the GUI. `type` edits it as a person does, `shown` is what they see. */
  async function open(content: string) {
    const ls = textServer(content)
    const gui = await openWithGui(`ws://outside-${count++}`, ls)
    session = gui.session
    const serverDoc = session.model.modules.get('Main.enso')!
    // The GUI gets the server's updates at once.
    Y.applyUpdate(gui.guiDoc, Y.encodeStateAsUpdate(serverDoc))
    const toGui: Uint8Array[] = []
    let delay = 0
    const deliverOne = () => {
      const update = toGui.shift()
      if (update) Y.applyUpdate(gui.guiDoc, update)
    }
    const catchUp = () => {
      delay = 0
      while (toGui.length > 0) deliverOne()
    }
    serverDoc.on('update', (update: Uint8Array) => {
      toGui.push(update)
      if (delay === 0) catchUp()
      else if (delay < Infinity) setTimeout(deliverOne, delay)
    })
    /** From now on the GUI gets the server's updates so much later, or none, until `catchUp`. */
    const slowDown = (ms = Infinity) => (delay = ms)
    const module = () => new Ast.MutableModule(gui.guiDoc)
    const shown = () => module().root()!.code()
    const type = (change: (code: string) => string) => {
      module().syncToCode(change(shown()))
      gui.deliver()
    }
    const settled = (code: string) =>
      vi.waitFor(() => {
        expect(ls.code()).toBe(code)
        expect(shown()).toBe(code)
      })
    return { ls, gui, module, shown, type, settled, slowDown, catchUp }
  }
  const add = (line: string) => (code: string) =>
    code.replace('    end\n', `    ${line}\n    end\n`)

  test('with nothing typed: the GUI shows the new file', async () => {
    const { ls, settled } = await open(program('a = 1', 'end'))
    ls.changeOutside(program('a = 1', 'outside = 2', 'end'))
    await settled(program('a = 1', 'outside = 2', 'end'))
  })

  test('before an edit is saved, and typed on after it: all of it is in the file', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    type(add('before = 2'))
    await sleep(10)
    ls.changeOutside(program('outside = 0', 'a = 1', 'end'))
    await sleep(60)
    type(add('after = 3'))
    await settled(program('outside = 0', 'a = 1', 'before = 2', 'after = 3', 'end'))
  })

  test('and the watcher is late: the auto-save does not write over it', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    ls.changeOutsideUnseen(program('outside = 0', 'a = 1', 'end'))
    type(add('typed = 2'))
    await settled(program('outside = 0', 'a = 1', 'typed = 2', 'end'))
  })

  test('while an edit is on its way: the edit is rejected, and sent again', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    ls.changeOutsideUnseen(program('outside = 0', 'a = 1', 'end'))
    type(add('typed = 2'))
    // Before the edit arrives.
    ls.takeInNow()
    await settled(program('outside = 0', 'a = 1', 'typed = 2', 'end'))
    expect(ls.rejected).toHaveLength(1)
  })

  test('and lines are typed at the same place while the file is read: both are kept', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
    // `file/read` waits for the server to take the change in.
    await sleep(5)
    type(add('typed = 2'))
    await settled(program('a = 1', 'outside = 0', 'typed = 2', 'end'))
  })

  test('and lines are typed before the GUI has got the change: all are kept', async () => {
    const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
    slowDown()
    ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
    await sleep(60)
    type(add('typed1 = 1'))
    await sleep(20)
    type(add('typed2 = 2'))
    await sleep(20)
    catchUp()
    type(add('typed3 = 3'))
    await settled(program('a = 1', 'outside = 0', 'typed1 = 1', 'typed2 = 2', 'typed3 = 3', 'end'))
  })

  test('and many lines are typed before the GUI has got the change: all are kept', async () => {
    const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
    slowDown()
    ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
    await sleep(60)
    const typed = Array.from({ length: 20 }, (_, i) => `typed${i} = ${i}`)
    for (const line of typed) {
      type(add(line))
      await sleep(2)
    }
    catchUp()
    await settled(program('a = 1', 'outside = 0', ...typed, 'end'))
  })

  test('and the GUI gets every change late, while lines are typed: all are kept', async () => {
    const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
    slowDown(25)
    ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
    const typed = Array.from({ length: 20 }, (_, i) => `typed${i} = ${i}`)
    for (const line of typed) {
      type(add(line))
      await sleep(8)
    }
    catchUp()
    await settled(program('a = 1', 'outside = 0', ...typed, 'end'))
  })

  test('twice before the GUI has got the first change, with lines typed in between', async () => {
    const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
    slowDown()
    ls.changeOutside(program('a = 1', 'outside1 = 0', 'end'))
    await sleep(60)
    type(add('typed1 = 1'))
    await vi.waitFor(() => expect(ls.code()).toContain('typed1'))
    ls.changeOutside(
      ls.state.disk.replace('    outside1 = 0\n', '    outside1 = 0\n    outside2 = 0\n'),
    )
    await sleep(60)
    type(add('typed2 = 2'))
    await sleep(20)
    catchUp()
    await settled(
      program('a = 1', 'outside1 = 0', 'outside2 = 0', 'typed1 = 1', 'typed2 = 2', 'end'),
    )
  })

  test('twice, with edits in between', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    type(add('one = 1'))
    ls.changeOutside(program('outside = 0', 'a = 1', 'end'))
    await settled(program('outside = 0', 'a = 1', 'one = 1', 'end'))
    type(add('two = 2'))
    await sleep(10)
    ls.changeOutside(ls.state.disk.replace('outside = 0', 'outside = 5'))
    await settled(program('outside = 5', 'a = 1', 'one = 1', 'two = 2', 'end'))
  })

  test('without a change of its contents: the edits are saved as usual', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    type(add('typed = 2'))
    await sleep(10)
    ls.touch()
    await settled(program('a = 1', 'typed = 2', 'end'))
    expect(ls.rejected).toEqual([])
  })

  test('as the session ends: the edit on its way is in the file', async () => {
    const { ls, type } = await open(program('a = 1', 'end'))
    ls.changeOutsideUnseen(program('outside = 0', 'a = 1', 'end'))
    ls.takeInNow()
    type(add('typed = 2'))
    await session!.release()
    session = undefined
    expect(ls.code()).toBe(program('outside = 0', 'a = 1', 'typed = 2', 'end'))
  })

  test('before a version is saved: the version has both', async () => {
    const { ls, gui, type } = await open(program('a = 1', 'end'))
    type(add('typed = 2'))
    await sleep(10)
    ls.changeOutsideUnseen(program('outside = 0', 'a = 1', 'end'))
    gui.flush('saved')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'saved', ok: true }]),
    )
    expect(ls.code()).toBe(program('outside = 0', 'a = 1', 'typed = 2', 'end'))
  })

  test('and the outside version has no metadata and no newline at its end', async () => {
    const { ls, type, settled } = await open(program('a = 1', 'end'))
    type(add('one = 1'))
    await settled(program('a = 1', 'one = 1', 'end'))
    expect(ls.state.disk).toContain('METADATA')
    ls.changeOutside('main =\n    a = 1\n    outside = 0')
    await sleep(60)
    type((code) => code.replace('    outside', '    typed = 2\n    outside'))
    await settled('main =\n    a = 1\n    typed = 2\n    outside = 0')
    expect(ls.rejected).toEqual([])
  })

  test('to nothing, and typing goes on', async () => {
    const { ls, shown, type, settled } = await open(program('a = 1', 'end'))
    ls.changeOutside('')
    await vi.waitFor(() => expect(shown()).toBe(''))
    type(() => program('typed = 1'))
    await settled(program('typed = 1'))
    type(() => '')
    await settled('')
  })

  test('to Windows line ends: lines and positions stay where they are, and so do the line ends', async () => {
    const { ls, gui, module, type, shown } = await open(program('a = 11', 'b = 22', 'end'))
    const move = (x: number) => {
      const node = [...module().root()!.children()].find((child) => child instanceof Ast.Ast)!
      module()
        .getVersion(node as Ast.Ast)
        .setNodeMetadata({ position: { x, y: 0 } })
      gui.deliver()
    }
    move(70)
    await vi.waitFor(() => expect(ls.state.disk).toContain('[70,'))
    ls.changeOutside(ls.state.disk.replace('a = 11', 'a = 12').replaceAll('\n', '\r\n'))
    type(add('typed = 2'))
    const expected = program('a = 12', 'b = 22', 'typed = 2', 'end')
    await vi.waitFor(() => {
      expect(shown()).toBe(expected)
      const saved = splitFileContents(withUnixLineEnds(ls.state.disk))
      expect(saved.code).toBe(expected)
      expect(saved.metadataJson).toContain('[70,')
    })
    expect(ls.state.disk).not.toMatch(/[^\r]\n/)
  })

  test('again, before the first change is read to the end: the second is shown, too', async () => {
    const { ls, shown } = await open(program('a = 1', 'end'))
    ls.state.holdReads = true
    ls.changeOutside(program('a = 2', 'end'))
    await vi.waitFor(() => expect(ls.held()).toBeGreaterThan(0))
    await sleep(50)
    ls.changeOutsideUnseen(program('a = 3', 'end'))
    ls.takeInNow()
    await sleep(20)
    ls.release()
    await vi.waitFor(() => expect(shown()).toBe(program('a = 3', 'end')))
  })

  test('unseen before a version is saved, with no other save near: the version has both', async () => {
    const { ls, gui, type } = await open(program('a = 1', 'end'))
    ls.state.autoSaveMs = 60_000
    type(add('typed = 2'))
    await sleep(10)
    ls.changeOutsideUnseen(program('outside = 0', 'a = 1', 'end'))
    gui.flush('saved')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'saved', ok: true }]),
    )
    expect(ls.code()).toBe(program('outside = 0', 'a = 1', 'typed = 2', 'end'))
  })

  test('an edit that is refused again and again stays, and is sent when something changes', async () => {
    const { ls, gui, shown, type, settled } = await open(program('a = 1', 'end'))
    ls.state.refuseEdits = true
    type(add('typed = 1'))
    const { MAX_REJECTIONS } = ModulePersistence
    await vi.waitFor(() => expect(ls.rejected).toHaveLength(MAX_REJECTIONS))
    await sleep(100)
    expect(ls.rejected).toHaveLength(MAX_REJECTIONS)
    expect(shown()).toBe(program('a = 1', 'typed = 1', 'end'))
    // No version is reported as saved without it.
    gui.flush('refused')
    await vi.waitFor(() =>
      expect(gui.answers).toEqual([
        { type: 'flushed', id: 'refused', ok: false, error: expect.stringContaining('written') },
      ]),
    )
    expect(ls.rejected).toHaveLength(2 * MAX_REJECTIONS)
    // Nor is it sent for ever when the file is only touched.
    ls.touch()
    await vi.waitFor(() => expect(ls.rejected).toHaveLength(3 * MAX_REJECTIONS))
    await sleep(100)
    expect(ls.rejected).toHaveLength(3 * MAX_REJECTIONS)
    ls.state.refuseEdits = false
    ls.touch()
    await settled(program('a = 1', 'typed = 1', 'end'))
    ls.changeOutside(program('outside = 0', 'a = 1', 'typed = 1', 'end'))
    await settled(program('outside = 0', 'a = 1', 'typed = 1', 'end'))
    gui.flush('saved')
    await vi.waitFor(() =>
      expect(gui.answers).toContainEqual({ type: 'flushed', id: 'saved', ok: true }),
    )
  })

  test('keeps a node where it was moved, and takes the file’s positions of the others', async () => {
    const a = '00000000-0000-4000-8000-00000000000a' as ExternalId
    const b = '00000000-0000-4000-8000-00000000000b' as ExternalId
    const code = program('a = 11', 'b = 22', 'end')
    const file = (text: string, positions: Record<string, [number, number]>) =>
      combineFileParts({
        code: text,
        idMapJson: JSON.stringify([
          [{ index: { value: code.indexOf('11') }, size: { value: 2 } }, a],
          [{ index: { value: code.indexOf('22') }, size: { value: 2 } }, b],
        ]),
        metadataJson: JSON.stringify({
          ide: {
            node: Object.fromEntries(
              Object.entries(positions).map(([id, vector]) => [id, { position: { vector } }]),
            ),
          },
        }),
      })
    const { ls, gui, module } = await open(file(code, { [a]: [0, 0], [b]: [0, 0] }))
    const node = (id: ExternalId) => {
      let found: Ast.Ast | undefined
      Ast.visitRecursive(module().root()!, (ast) => {
        if (ast.externalId === id) found = ast
      })
      return found!
    }
    // Opening the file completed its id map: only once that is saved is nothing left unsaved.
    await vi.waitFor(() => expect(ls.state.disk).toContain('snapshot'))
    module()
      .getVersion(node(a))
      .setNodeMetadata({ position: { x: 100, y: 0 } })
    // Another program moves the other node, and the server takes that in before our move arrives.
    ls.changeOutsideUnseen(file(code, { [a]: [0, 0], [b]: [0, -200] }))
    gui.deliver()
    ls.takeInNow()
    await vi.waitFor(() => {
      expect(ls.rejected).toHaveLength(1)
      expect(node(a).nodeMetadata.get('position')).toMatchObject({ x: 100, y: 0 })
      expect(node(b).nodeMetadata.get('position')).toMatchObject({ x: 0, y: 200 })
      const saved = JSON.parse(splitFileContents(ls.state.disk).metadataJson!)
      expect(saved.ide.node[a].position.vector[0]).toBe(100)
      expect(saved.ide.node[b].position.vector[1]).toBe(-200)
    })
  })
})

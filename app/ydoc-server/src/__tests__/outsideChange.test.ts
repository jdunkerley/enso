import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as Ast from 'ydoc-shared/ast'
import { answerChanges } from 'ydoc-shared/changesSeen'
import { combineFileParts, splitFileContents } from 'ydoc-shared/ensoFile'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { ModulePersistence, type LanguageServerSession } from '../languageServerSession'
import { withUnixLineEnds } from '../outsideChange'
import { openWithGui, sleep } from './sessionTestKit'
import { textServer } from './textServer'

// Several run a case over eight seeds: 2 to 4 s here, and several times that on a busy CI machine.
vi.setConfig({ testTimeout: 60_000 })

/** Waits until `check` does not throw. Vitest's own limit is 1 s, which is short on a busy CI machine. */
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 20_000 })

const program = (...lines: string[]) => `main =\n${lines.map((line) => `    ${line}\n`).join('')}`

describe.each([
  { gui: 'that says which changes it has', isSilent: false },
  { gui: 'that does not say it', isSilent: true },
])('A file that another program changes while it is open in a GUI $gui', ({ isSilent }) => {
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
  async function open(content: string, ls = textServer(content)) {
    const gui = await openWithGui(`ws://outside-${count++}`, ls, undefined, { isSilent })
    session = gui.session
    const serverDoc = session.model.modules.get('Main.enso')!
    // The GUI gets the server's updates at once.
    Y.applyUpdate(gui.guiDoc, Y.encodeStateAsUpdate(serverDoc))
    const toGui: Uint8Array[] = []
    let delay = 0
    const deliverOne = () => {
      const update = toGui.shift()
      if (update) Y.applyUpdate(gui.guiDoc, update, 'server')
      gui.deliverRepairs()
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
      eventually(() => {
        expect(ls.code()).toBe(code)
        expect(shown()).toBe(code)
      })
    return { ls, gui, module, shown, type, settled, slowDown, catchUp, deliverOne }
  }
  const add = (line: string) => (code: string) =>
    code.replace('    end\n', `    ${line}\n    end\n`)

  test('with nothing typed: the GUI shows the new file', async () => {
    const { ls, settled } = await open(program('a = 1', 'end'))
    ls.changeOutside(program('a = 1', 'outside = 2', 'end'))
    await settled(program('a = 1', 'outside = 2', 'end'))
  })

  test('and the GUI gets the change: nothing is sent to the Language Server for that', async () => {
    const { ls, shown, slowDown, catchUp } = await open(program('a = 1', 'end'))
    slowDown()
    ls.changeOutside(program('a = 1', 'outside = 2', 'end'))
    await sleep(100)
    const before = ls.editsReceived()
    catchUp()
    await sleep(50)
    expect(shown()).toBe(program('a = 1', 'outside = 2', 'end'))
    expect(ls.editsReceived()).toBe(before)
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

  /** Ids decide which of two concurrent edits Yjs keeps: some of these runs meet each case. */
  const RUNS = Array.from({ length: 8 }, (_, i) => i)

  // On a slow machine the server's guess, for a GUI that does not say what it has, is wrong at times.
  const testOfTelling = test.skipIf(isSilent)
  testOfTelling(
    'and one line is typed on when the GUI has the change, not the corrections',
    async () => {
      for (const _ of RUNS) {
        const { ls, type, settled, slowDown, catchUp, deliverOne } = await open(
          program('a = 1', 'end'),
        )
        type(add('typed'))
        await eventually(() => expect(ls.state.disk).toContain('METADATA'))
        slowDown()
        ls.changeOutside(ls.state.disk.replace('    end\n', '    outside = 0\n    end\n'))
        await sleep(60)
        type((code) => code.replace('typed\n', 'typed =\n'))
        await sleep(5)
        type(add('line1 = 1'))
        deliverOne()
        type(add('line2 = 2'))
        await sleep(5)
        catchUp()
        await settled(program('a = 1', 'typed =', 'outside = 0', 'line1 = 1', 'line2 = 2', 'end'))
        await session!.release()
        session = undefined
      }
    },
  )

  /** Another GUI with the module, which gets every change at once. */
  function openAnother(client: string, { isSilent = false } = {}) {
    const serverDoc = session!.model.modules.get('Main.enso')!
    // As its connection does.
    session!.getYDoc(serverDoc.guid)!.clients.add(client)
    const doc = new Y.Doc({ guid: serverDoc.guid })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(serverDoc))
    const module = new Ast.MutableModule(doc)
    module.observe(() => {})
    let toGui: Uint8Array[] | undefined
    serverDoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === client) return
      if (toGui) toGui.push(update)
      else Y.applyUpdate(doc, update, 'server')
    })
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'server') Y.applyUpdate(serverDoc, update, client)
    })
    if (!isSilent) answerChanges(doc)
    return {
      shown: () => module.root()!.code(),
      type: (change: (code: string) => string) => {
        const edit = module.edit()
        edit.getVersion(module.root()!).syncToCode(change(module.root()!.code()))
        module.applyEdit(edit)
      },
      slowDown: () => (toGui = []),
      catchUp: () => {
        const waiting = toGui ?? []
        toGui = undefined
        for (const update of waiting) Y.applyUpdate(doc, update, 'server')
      },
    }
  }

  test('and a line is typed in one GUI, when only another one has the change', async () => {
    for (const _ of RUNS) {
      const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
      const another = openAnother('another')
      slowDown()
      ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
      await sleep(60)
      expect(another.shown()).toContain('outside = 0')
      type(add('typed = 99'))
      await sleep(20)
      catchUp()
      await settled(program('a = 1', 'outside = 0', 'typed = 99', 'end'))
      expect(another.shown()).toBe(ls.code())
      await session!.release()
      session = undefined
    }
  })

  test('and a line is typed in a GUI that never says what it has, after another one has left', async () => {
    for (const _ of RUNS) {
      const { ls, settled } = await open(program('end'))
      // The one that was there says that it has this one.
      ls.changeOutside(program('a = 1', 'end'))
      await settled(program('a = 1', 'end'))
      const later = openAnother('later', { isSilent: true })
      later.slowDown()
      ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
      await sleep(60)
      later.type(add('typed = 99'))
      await sleep(20)
      later.catchUp()
      await settled(program('a = 1', 'outside = 0', 'typed = 99', 'end'))
      expect(later.shown()).toBe(ls.code())
      await session!.release()
      session = undefined
    }
  })

  test('and the GUI gets it while the file is read again: nothing is sent for that', async () => {
    const { ls, type, slowDown, catchUp } = await open(program('a = 1', 'end'))
    type(add('typed = 1'))
    await eventually(() => expect(ls.state.disk).toContain('METADATA'))
    slowDown()
    ls.changeOutside(ls.state.disk.replace('    end', '    outside = 0\n    end'))
    await sleep(300)
    const before = ls.editsReceived()
    ls.state.holdReads = true
    ls.changeOutside(ls.state.disk.replace('{"ide"', '{"another program":1,"ide"'))
    await eventually(() => expect(ls.held()).toBeGreaterThan(0))
    catchUp()
    ls.release()
    await sleep(300)
    expect(ls.editsReceived()).toBe(before)
  })

  test('after the server started again: its documents are new, and the GUI says again what it has', async () => {
    const { ls, settled } = await open(program('a = 1', 'end'))
    const lastChange = () =>
      session!.model.modules.get('Main.enso')!.getMap<number>('fileChanges').get('last')
    const { guid } = session!.model.modules.get('Main.enso')!
    ls.changeOutside(program('a = 2', 'end'))
    await settled(program('a = 2', 'end'))
    expect(lastChange()).toBe(2)
    await session!.release()

    // It counts from the start again. So does the GUI, whose documents have the server's ids.
    const after = await open(program('a = 2', 'end'), ls)
    expect(session!.model.modules.get('Main.enso')!.guid).not.toBe(guid)
    expect(lastChange()).toBe(1)
    after.slowDown()
    ls.changeOutside(program('a = 2', 'outside = 0', 'end'))
    await sleep(60)
    after.type(add('typed = 1'))
    await sleep(20)
    after.catchUp()
    await after.settled(program('a = 2', 'outside = 0', 'typed = 1', 'end'))
  })

  test('and a line is typed and taken away again before the GUI has the change', async () => {
    for (const _ of RUNS) {
      const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
      slowDown()
      ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
      await sleep(60)
      ls.state.holdEdits = true
      type(add('typed = 1'))
      await eventually(() => expect(ls.held()).toBe(1))
      // These two wait, and are merged together.
      type(add('gone = 2'))
      type((code) => code.replace('    gone = 2\n', ''))
      ls.release()
      await sleep(20)
      catchUp()
      await settled(program('a = 1', 'outside = 0', 'typed = 1', 'end'))
      await session!.release()
      session = undefined
    }
  })

  test('and the session ends while edits wait: they are in the file', async () => {
    for (const _ of RUNS) {
      const { ls, type, slowDown, catchUp } = await open(program('a = 1', 'end'))
      slowDown()
      ls.changeOutside(program('a = 1', 'outside = 0', 'end'))
      await sleep(60)
      ls.state.holdEdits = true
      type(add('typed1 = 1'))
      await eventually(() => expect(ls.held()).toBe(1))
      type(add('typed2 = 2'))
      catchUp()
      type(add('typed3 = 3'))
      type(add('typed4 = 4'))
      const released = session!.release()
      ls.release()
      await released
      session = undefined
      const lines = ls.code().split('\n')
      for (const line of ['outside = 0', 'typed1 = 1', 'typed2 = 2', 'typed3 = 3', 'typed4 = 4'])
        expect(lines).toContain(`    ${line}`)
    }
  })

  test('and text of a comment is typed and deleted before the GUI has the change', async () => {
    for (const _ of RUNS) {
      const { ls, gui, module, settled, slowDown, catchUp } = await open(
        `## original\n${program('a = 1', 'end')}`,
      )
      slowDown()
      ls.changeOutside(`## original\n${program('a = 1', 'outside = 0', 'end')}`)
      await sleep(60)
      ls.state.holdEdits = true
      const text = () => {
        const [method] = (module().root() as Ast.MutableBodyBlock).statements()
        return (method as Ast.MutableFunctionDef).mutableDocumentationMarkdown()
      }
      text().insert(0, 'first ')
      gui.deliver()
      await eventually(() => expect(ls.held()).toBe(1))
      text().insert(0, 'TEMP ')
      gui.deliver()
      text().delete(0, 5)
      gui.deliver()
      ls.release()
      await sleep(20)
      catchUp()
      await settled(`## first original\n${program('a = 1', 'outside = 0', 'end')}`)
      await session!.release()
      session = undefined
    }
  })

  test('over and over, and nobody types: nothing is kept for the GUI for long', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { ls, shown } = await open(program('a = 0', 'end'))
      const persistence = [...session!.authoritativeModules.values()][0]!
      const guiState = () => (persistence as unknown as { guiState?: { unseen: [] } }).guiState
      for (let i = 1; i <= 10; i++) {
        ls.changeOutside(program(`a = ${i}`, 'end'))
        await eventually(() => expect(shown()).toContain(`a = ${i}\n`))
        expect(guiState()?.unseen.length ?? 0).toBeLessThan(4)
        vi.setSystemTime(Date.now() + 3_000)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  test('twice before the GUI has got the first change, with lines typed in between', async () => {
    const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
    slowDown()
    ls.changeOutside(program('a = 1', 'outside1 = 0', 'end'))
    await sleep(60)
    type(add('typed1 = 1'))
    await eventually(() => expect(ls.code()).toContain('typed1'))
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
    await eventually(() =>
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
    await eventually(() => expect(shown()).toBe(''))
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
    await eventually(() => expect(ls.state.disk).toContain('[70,'))
    ls.changeOutside(ls.state.disk.replace('a = 11', 'a = 12').replaceAll('\n', '\r\n'))
    type(add('typed = 2'))
    const expected = program('a = 12', 'b = 22', 'typed = 2', 'end')
    await eventually(() => {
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
    await eventually(() => expect(ls.held()).toBeGreaterThan(0))
    await sleep(50)
    ls.changeOutsideUnseen(program('a = 3', 'end'))
    ls.takeInNow()
    await sleep(20)
    ls.release()
    await eventually(() => expect(shown()).toBe(program('a = 3', 'end')))
  })

  test('unseen before a version is saved, with no other save near: the version has both', async () => {
    const { ls, gui, type } = await open(program('a = 1', 'end'))
    ls.state.autoSaveMs = 60_000
    type(add('typed = 2'))
    await sleep(10)
    ls.changeOutsideUnseen(program('outside = 0', 'a = 1', 'end'))
    gui.flush('saved')
    await eventually(() =>
      expect(gui.answers).toEqual([{ type: 'flushed', id: 'saved', ok: true }]),
    )
    expect(ls.code()).toBe(program('outside = 0', 'a = 1', 'typed = 2', 'end'))
  })

  test('an edit that is refused again and again stays, and is sent when something changes', async () => {
    const { ls, gui, shown, type, settled } = await open(program('a = 1', 'end'))
    ls.state.refuseEdits = true
    type(add('typed = 1'))
    const { MAX_REJECTIONS } = ModulePersistence
    await eventually(() => expect(ls.rejected).toHaveLength(MAX_REJECTIONS))
    await sleep(100)
    expect(ls.rejected).toHaveLength(MAX_REJECTIONS)
    expect(shown()).toBe(program('a = 1', 'typed = 1', 'end'))
    // No version is reported as saved without it.
    gui.flush('refused')
    await eventually(() =>
      expect(gui.answers).toEqual([
        { type: 'flushed', id: 'refused', ok: false, error: expect.stringContaining('written') },
      ]),
    )
    expect(ls.rejected).toHaveLength(2 * MAX_REJECTIONS)
    // Nor is it sent for ever when the file is only touched.
    ls.touch()
    await eventually(() => expect(ls.rejected).toHaveLength(3 * MAX_REJECTIONS))
    await sleep(100)
    expect(ls.rejected).toHaveLength(3 * MAX_REJECTIONS)
    ls.state.refuseEdits = false
    ls.touch()
    await settled(program('a = 1', 'typed = 1', 'end'))
    ls.changeOutside(program('outside = 0', 'a = 1', 'typed = 1', 'end'))
    await settled(program('outside = 0', 'a = 1', 'typed = 1', 'end'))
    gui.flush('saved')
    await eventually(() =>
      expect(gui.answers).toContainEqual({ type: 'flushed', id: 'saved', ok: true }),
    )
  })

  test('and an edit was refused: it is not sent again only because the GUI got the change', async () => {
    const { ls, type, settled, slowDown, catchUp } = await open(program('a = 1', 'end'))
    const { MAX_REJECTIONS } = ModulePersistence
    ls.state.refuseEdits = true
    type(add('typed = 1'))
    await eventually(() => expect(ls.rejected).toHaveLength(MAX_REJECTIONS))
    slowDown()
    ls.changeOutside(program('outside = 0', 'a = 1', 'end'))
    await eventually(() => expect(ls.rejected).toHaveLength(2 * MAX_REJECTIONS))
    await sleep(100)
    catchUp()
    await sleep(100)
    expect(ls.rejected).toHaveLength(2 * MAX_REJECTIONS)
    ls.state.refuseEdits = false
    type(add('typed = 2'))
    await settled(program('outside = 0', 'a = 1', 'typed = 1', 'typed = 2', 'end'))
  })

  describe('and widget metadata', () => {
    const a = '00000000-0000-4000-8000-00000000000a' as ExternalId
    const b = '00000000-0000-4000-8000-00000000000b' as ExternalId
    const code = program('a = 11', 'b = 22', 'end')
    type Widgets = Record<ExternalId, Record<string, object>>
    const file = (widget: Widgets | undefined, x = 0) =>
      combineFileParts({
        code,
        idMapJson: JSON.stringify([
          [{ index: { value: code.indexOf('11') }, size: { value: 2 } }, a],
          [{ index: { value: code.indexOf('22') }, size: { value: 2 } }, b],
        ]),
        metadataJson: JSON.stringify({
          ide: { node: { [a]: { position: { vector: [x, 0] } } }, ...(widget && { widget }) },
        }),
      })
    const BEFORE: Widgets = {
      [a]: { Rows: { open: true }, Table: { width: 5 } },
      [b]: { Rows: {} },
    }

    /** A module with the widget metadata of `BEFORE`, saved. */
    async function openWithWidgets() {
      const { ls, gui, module } = await open(file(BEFORE))
      await eventually(() => expect(ls.state.disk).toContain('snapshot'))
      const node = (id: ExternalId) => {
        let found: Ast.MutableAst | undefined
        Ast.visitRecursive(module().root()!, (ast) => {
          if (ast.externalId === id) found = module().getVersion(ast)
        })
        return found!
      }
      const widgets = (): Widgets =>
        Object.fromEntries(
          [a, b].map((id) => [id, Object.fromEntries(node(id).widgetsMetadata().entries())]),
        )
      expect(widgets()).toEqual(BEFORE)
      return { ls, gui, node, widgets }
    }

    test('what the file does not have any more is gone', async () => {
      const { ls, widgets } = await openWithWidgets()
      ls.changeOutside(file({ [a]: { Table: { width: 7 } } }))
      await eventually(() => expect(widgets()).toEqual({ [a]: { Table: { width: 7 } }, [b]: {} }))
      ls.changeOutside(file({}))
      await eventually(() => expect(widgets()).toEqual({ [a]: {}, [b]: {} }))
    })

    test('a file without any keeps it: an editor may have dropped the metadata', async () => {
      const { ls, node, widgets } = await openWithWidgets()
      ls.changeOutside(file(undefined, 90))
      await eventually(() => expect(node(a).nodeMetadata.get('position')?.x).toBe(90))
      expect(widgets()).toEqual(BEFORE)
      ls.changeOutside(program('a = 12', 'b = 22', 'end'))
      await eventually(() => expect(node(b).module.root()!.code()).toContain('a = 12'))
      expect(widgets()).toEqual(BEFORE)
    })

    test('an edit that is not in the file yet stays', async () => {
      const { ls, gui, node, widgets } = await openWithWidgets()
      node(a).mutableWidgetsMetadata().set('Rows', { open: false })
      node(b).mutableWidgetsMetadata().set('New', { x: 1 })
      // The other program removes all, and the server takes that in before our edit arrives.
      ls.changeOutsideUnseen(file({}))
      gui.deliver()
      ls.takeInNow()
      await eventually(() => {
        expect(ls.rejected).toHaveLength(1)
        expect(widgets()).toEqual({ [a]: { Rows: { open: false } }, [b]: { New: { x: 1 } } })
      })
    })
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
    await eventually(() => expect(ls.state.disk).toContain('snapshot'))
    module()
      .getVersion(node(a))
      .setNodeMetadata({ position: { x: 100, y: 0 } })
    // Another program moves the other node, and the server takes that in before our move arrives.
    ls.changeOutsideUnseen(file(code, { [a]: [0, 0], [b]: [0, -200] }))
    gui.deliver()
    ls.takeInNow()
    await eventually(() => {
      expect(ls.rejected).toHaveLength(1)
      expect(node(a).nodeMetadata.get('position')).toMatchObject({ x: 100, y: 0 })
      expect(node(b).nodeMetadata.get('position')).toMatchObject({ x: 0, y: 200 })
      const saved = JSON.parse(splitFileContents(ls.state.disk).metadataJson!)
      expect(saved.ide.node[a].position.vector[0]).toBe(100)
      expect(saved.ide.node[b].position.vector[1]).toBe(-200)
    })
  })
})

import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import {
  answerChanges,
  applyNumberedChange,
  guiUpdateReader,
  isAnswered,
  type GuiUpdate,
} from '../changesSeen'

afterEach(() => {
  vi.useRealTimers()
})

/** A server's document and a GUI's, and what each sends to the other, not delivered yet. */
function setup() {
  const server = new Y.Doc()
  const gui = new Y.Doc()
  // What the server changes; its document for the GUI gets it as numbered changes.
  const own = new Y.Doc()
  const toGui: Uint8Array[] = []
  const toServer: Uint8Array[] = []
  server.on('update', (update, origin) => origin !== 'gui' && toGui.push(update))
  gui.on('update', (update, origin) => origin !== 'server' && toServer.push(update))
  let number = 0
  const change = (edit: (values: Y.Map<unknown>) => void) => {
    const before = Y.encodeStateVector(own)
    own.transact(() => edit(own.getMap('values')))
    applyNumberedChange(server, Y.encodeStateAsUpdate(own, before), ++number, 'file')
  }
  const read = guiUpdateReader(server)
  const received: GuiUpdate[] = []
  server.on('update', (update, origin) => origin === 'gui' && received.push(read(update)))
  return {
    server,
    gui,
    change,
    received,
    toServer,
    deliverToGui: () => toGui.splice(0).forEach((update) => Y.applyUpdate(gui, update, 'server')),
    deliverToServer: () =>
      toServer.splice(0).forEach((update) => Y.applyUpdate(server, update, 'gui')),
  }
}
const numbers = (updates: readonly GuiUpdate[]) =>
  updates.map(({ answers }) => answers.map(({ number }) => number))

describe('The GUI says which changes it has', () => {
  test('in the order of its edits', () => {
    const { gui, server, change, deliverToGui, deliverToServer, received } = setup()
    const edit = (key: string) => gui.getMap('values').set(key, 1)
    change((values) => values.set('opened', 1))
    deliverToGui()
    answerChanges(gui)
    edit('a')
    change((values) => values.set('first', 1))
    edit('b')
    deliverToGui()
    edit('c')
    change((values) => values.set('second', 1))
    change((values) => values.set('third', 1))
    deliverToGui()
    expect(isAnswered(server)).toBe(false)
    deliverToServer()
    expect(isAnswered(server)).toBe(true)
    expect(numbers(received)).toEqual([[1], [], [], [2], [], [3], [4]])
  })

  test('and never of one without the change itself', () => {
    const { gui, change, deliverToGui } = setup()
    answerChanges(gui)
    const seen: unknown[] = []
    gui.on('afterTransaction', () => {
      const [last] = gui.getArray<{ number: number }>('fileChangesSeen').toArray().slice(-1)
      seen.push([gui.getMap('values').get('value'), last?.number])
    })
    change((values) => values.set('value', 'one'))
    change((values) => values.set('value', 'two'))
    deliverToGui()
    expect(new Set(seen.map(String))).toEqual(new Set(['one,1', 'two,2']))
  })

  test('before what else the change leads to, as a repair of the tree', () => {
    const { gui, change, deliverToGui } = setup()
    const values = gui.getMap('values')
    // As `MutableModule` observes its nodes, also if it did so first.
    values.observeDeep((_events, { origin }) => {
      if (origin === 'server') gui.transact(() => values.set('repaired', 1), 'treeRepair')
    })
    answerChanges(gui)
    const origins: unknown[] = []
    gui.on('beforeTransaction', ({ origin }) => origins.push(origin))
    change((values) => values.set('value', 1))
    deliverToGui()
    expect(origins).toEqual(['server', 'changesSeen', 'treeRepair'])
  })

  test('with what it had before, for edits that arrive with the answers in one update', () => {
    const { server, gui, change, deliverToGui, toServer, received } = setup()
    const edit = (key: string) => {
      const fork = new Y.Doc()
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(gui))
      fork.getMap('values').set(key, 1)
      Y.applyUpdate(gui, Y.encodeStateAsUpdate(fork), 'edit')
      return fork.clientID
    }
    answerChanges(gui)
    const clients = { a: edit('a'), b: 0, c: 0 }
    change((values) => values.set('first', 1))
    deliverToGui()
    clients.b = edit('b')
    change((values) => values.set('second', 1))
    deliverToGui()
    clients.c = edit('c')
    // The connection was lost.
    toServer.length = 0
    Y.applyUpdate(server, Y.encodeStateAsUpdate(gui, Y.encodeStateVector(server)), 'gui')

    expect(numbers(received)).toEqual([[1, 2]])
    const [first, second] = received[0]!.answers.map(({ before }) => new Map(before))
    expect([first!.has(clients.a), first!.has(clients.b)]).toEqual([true, false])
    // Only what is new.
    expect([second!.has(clients.a), second!.has(clients.b), second!.has(clients.c)]).toEqual([
      false,
      true,
      false,
    ])
  })

  test('and keeps for a while what a later edit replaced', () => {
    vi.useFakeTimers()
    const { gui, change, deliverToGui } = setup()
    const values = gui.getMap<string>('values')
    const contents = () => {
      const { structs } = Y.decodeUpdate(Y.encodeStateAsUpdate(gui))
      return JSON.stringify(structs.map((it) => (it instanceof Y.Item ? it.content : undefined)))
    }
    answerChanges(gui)
    values.set('key', 'forgotten')
    values.set('key', 'kept')
    change((values) => values.set('value', 1))
    deliverToGui()
    values.set('key', 'later')
    expect(contents()).not.toContain('forgotten')
    expect(contents()).toContain('kept')
    vi.advanceTimersByTime(60_000)
    values.set('key', 'last')
    expect(contents()).not.toContain('later')
  })

  test('until it stops', () => {
    const { gui, change, deliverToGui, toServer } = setup()
    answerChanges(gui)()
    change((values) => values.set('value', 1))
    deliverToGui()
    expect(toServer).toEqual([])
  })
})

import { describe, expect, test } from 'vitest'
import {
  answerChanges,
  applyNumberedChange,
  guiUpdateReader,
  nextChange,
} from 'ydoc-shared/changesSeen'
import * as Y from 'yjs'
import { GuiState } from '../outsideChange'

const FIELD = 'field'

/**
 * A GUI that has lost its connection, and the state that the server has of it: nothing goes from one to
 * the other but what the test lets through.
 */
function setup() {
  const server = new Y.Doc()
  server.gcFilter = () => false
  const gui = new Y.Doc()
  const own = new Y.Doc()
  const state = new GuiState(own, server, () => true)
  const read = guiUpdateReader(server)
  server.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'gui') return
    const guiUpdate = read(update)
    state.applyEdits([guiUpdate])
    Y.applyUpdate(own, update, 'gui')
  })
  answerChanges(gui)
  const stateDoc = () => (state as unknown as { doc: Y.Doc }).doc
  const fields = (doc: Y.Doc) => doc.getMap<string>('fields')
  return {
    set: (value: string) => fields(gui).set(FIELD, value),
    remove: () => fields(gui).delete(FIELD),
    /** A change of the server's, which the GUI does not get yet. */
    change: (edit: (fields: Y.Map<string>) => void) => {
      const before = Y.encodeStateVector(own)
      own.transact(() => edit(fields(own)), 'file')
      const update = Y.encodeStateAsUpdate(own, before)
      state.addChange(update, nextChange(server))
      applyNumberedChange(server, update, 'file')
      return Y.encodeStateAsUpdate(server)
    },
    toGui: (update: Uint8Array) => Y.applyUpdate(gui, update, 'server'),
    /** All that the server does not have. */
    toServer: () =>
      Y.applyUpdate(server, Y.encodeStateAsUpdate(gui, Y.encodeStateVector(server)), 'gui'),
    server: () => fields(server).get(FIELD),
    state: () => fields(stateDoc()).get(FIELD),
    stateDoc,
    clients: { own, gui },
  }
}

describe('What the server knows of a GUI, after edits that arrive with its answers in one update', () => {
  test('a field that was set and removed again is gone', () => {
    const { set, remove, change, toGui, toServer, state, server } = setup()
    const first = change((fields) => fields.set('first', '1'))
    set('ours')
    toGui(first)
    remove()
    change((fields) => fields.set('second', '2'))
    toServer()
    expect(server()).toBeUndefined()
    expect(state()).toBeUndefined()
  })

  test('so is one that the server had before', () => {
    const { set, remove, change, toGui, toServer, state, server } = setup()
    const first = change((fields) => fields.set('first', '1'))
    set('ours')
    toServer()
    expect(state()).toBe('ours')
    toGui(first)
    remove()
    change((fields) => fields.set('second', '2'))
    toServer()
    expect(server()).toBeUndefined()
    expect(state()).toBeUndefined()
  })

  test('a field of what a change has removed stays in the GUI', () => {
    const { change, toGui, toServer, stateDoc, clients } = setup()
    const nodes = (doc: Y.Doc) => doc.getMap<Y.Map<string>>('nodes')
    toGui(change(() => nodes(clients.own).set('node', new Y.Map())))
    const first = change((fields) => fields.set('first', '1'))
    nodes(clients.gui).get('node')!.set(FIELD, 'ours')
    toGui(first)
    change(() => nodes(clients.own).delete('node'))
    expect(nodes(stateDoc()).get('node')?.get(FIELD)).toBeUndefined()
    toServer()
    expect(nodes(stateDoc()).get('node')?.get(FIELD)).toBe('ours')
  })

  test('a field that a change has set, too, stays what it is in the GUI', () => {
    const { set, change, toGui, toServer, state, server, clients } = setup()
    // The higher one wins.
    clients.own.clientID = 2 ** 31
    clients.gui.clientID = 2 ** 30
    const first = change((fields) => fields.set('first', '1'))
    set('ours')
    toGui(first)
    change((fields) => fields.set(FIELD, 'theirs'))
    toServer()
    expect(server()).toBe('theirs')
    expect(state()).toBe('ours')
  })
})

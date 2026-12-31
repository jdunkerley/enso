import { expect, test, vi } from 'vitest'
import { Awareness } from 'y-protocols/awareness'
import { MutableModule } from 'ydoc-shared/ast'
import * as Y from 'yjs'
import { Awareness as ProjectAwareness } from '../../stores/awareness'
import { attachProvider } from '../crdt'

test('disposing a provider destroys it, and the providers of its subdocs', () => {
  // `disconnect` alone leaves y-websocket's check and resync intervals running, and they keep the
  // provider and its doc alive: every rebuilt project store leaked the previous one's docs (#593).
  const doc = new Y.Doc()
  const awareness = new Awareness(doc)
  const attached = attachProvider('ws://127.0.0.1:9', 'index', { ls: '', data: '' }, doc, awareness)
  const subdoc = new Y.Doc()
  doc.getMap('modules').set('Main', subdoc)
  subdoc.load()
  const prototype = Object.getPrototypeOf(attached.provider)
  const original = prototype.destroy
  const destroyed: unknown[] = []
  const spy = vi.spyOn(prototype, 'destroy').mockImplementation(function (this: unknown) {
    destroyed.push(this)
    return original.call(this)
  })

  attached.dispose()

  spy.mockRestore()
  awareness.destroy()
  // The index doc's provider and the subdoc's.
  expect(destroyed).toContain(attached.provider)
  expect(destroyed).toHaveLength(2)
})

test('two tabs with one project do not share its documents', async () => {
  // Each has a session of its own on the ydoc server, at the same address.
  const tabs = ['gui-rpc-a', 'gui-rpc-b'].map((ls) => {
    const doc = new Y.Doc()
    const awareness = new Awareness(doc)
    const params = { ls, data: `data-${ls}` }
    return {
      doc,
      awareness,
      ...attachProvider('ws://127.0.0.1:9', 'index', params, doc, awareness),
    }
  })
  const [first, second] = tabs as [(typeof tabs)[0], (typeof tabs)[0]]
  // A tab hears of what the other had before it, and of what is changed later.
  first.doc.getMap('modules').set('Main', 'of the first')
  second.provider.disconnect()
  second.provider.connect()
  first.doc.getMap('modules').set('Other', 'of the first')
  // A broadcast to another tab takes a turn of the event loop.
  await new Promise((resolve) => setTimeout(resolve, 20))

  expect(second.doc.getMap('modules').toJSON()).toEqual({})
  expect(second.awareness.getStates().has(first.doc.clientID)).toBe(false)
  for (const { dispose, awareness } of tabs) {
    dispose()
    awareness.destroy()
  }
})

/** A project's index doc with the ids Yjs gave them, and the provider of it and of its one module. */
function attachWithModule(room: string, awareness: Awareness, doc: Y.Doc) {
  const attached = attachProvider('ws://127.0.0.1:9', room, { ls: 'a', data: 'b' }, doc, awareness)
  const module = new Y.Doc({ guid: `${room}-module`, shouldLoad: false })
  doc.getMap('modules').set('Main', module)
  module.load()
  return { ...attached, module }
}

test('all providers are destroyed, though a document has got another client id', () => {
  // A module's edits are made under ids that repairs do not have, and Yjs itself gives a document
  // another id if it meets its own. The presence of the client is kept under the first one.
  const doc = new Y.Doc()
  const awareness = new Awareness(doc)
  const { provider, module, dispose } = attachWithModule('id-changed', awareness, doc)
  const vis = new Y.Doc({ shouldLoad: false })
  doc.getMap('visualizations').set('vis', vis)
  vis.load()
  const newId = module.clientID + 1
  module.clientID = newId

  const destroyed = vi.spyOn(Object.getPrototypeOf(provider), 'destroy')
  expect(dispose).not.toThrow()
  expect(destroyed).toHaveBeenCalledTimes(3)
  expect(destroyed.mock.results.every(({ type }) => type === 'return')).toBe(true)
  expect(module.clientID).toBe(newId)
  destroyed.mockRestore()
  awareness.destroy()
})

test('the documents of a project have client ids for edits before their presence is announced', () => {
  const doc = new Y.Doc()
  // As one in four of the ids that Yjs draws, it is kept for repairs.
  doc.clientID = 5
  const awareness = new ProjectAwareness(doc).internal
  const { module, dispose } = attachWithModule('low-id', awareness, doc)
  const { clientID } = module
  expect(clientID).toBe(awareness.clientID)
  new MutableModule(module).syncToCode('main = 1')
  expect(module.clientID).toBe(clientID)
  dispose()
  awareness.destroy()
})

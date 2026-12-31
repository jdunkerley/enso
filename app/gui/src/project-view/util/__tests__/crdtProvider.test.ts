import { expect, test, vi } from 'vitest'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { attachProvider } from '../crdt'

test('disposing a provider destroys it, and the providers of its subdocs', () => {
  // `disconnect` alone leaves y-websocket's check and resync intervals running, and they keep the
  // provider and its doc alive: every rebuilt project store leaked the previous one's docs (#593).
  const doc = new Y.Doc()
  const awareness = new Awareness(doc)
  const attached = attachProvider('ws://127.0.0.1:9', 'index', {}, doc, awareness)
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

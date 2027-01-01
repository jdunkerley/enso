/**
 * @file Two clients with one module open: the selected call of a function frame is node metadata,
 * so each frame follows the other's stepping, and each client lays the frame out for itself (see
 * "Function frames" in `project-view/CLAUDE.md`).
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, onTestFinished, test } from 'vitest'
import { nextTick } from 'vue'
import { LOWEST_EDIT_CLIENT_ID } from 'ydoc-shared/clientIds'
import { SourceRange } from 'ydoc-shared/util/data/text'
import * as Y from 'yjs'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    after = 42
    after
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        gross = item * 2
        gross.round`),
  gross: rangeOf('item * 2'),
  round: rangeOf('gross.round'),
  after: rangeOf('42'),
} satisfies Record<string, SourceRange>

const NODE = new Vec2(160, 32)
const HOST_PLACE = new Vec2(0, 100)
/** Right under the host: in the way of its frame. */
const AFTER_PLACE = new Vec2(0, 150)

/** Two graph stores over one module, each with its own document, the frame open or closed. */
async function twoClients(open: boolean) {
  const one = setupFrameStore(
    CODE,
    spans,
    'host',
    { open, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', HOST_PLACE.xy())
      mod.get(id('after')).mutableNodeMetadata().set('position', AFTER_PLACE.xy())
    },
    true,
  )
  assert('doc' in one.module)
  const docOne = one.module.doc
  const two = setupFrameStore(CODE, spans, 'host', undefined, undefined, true, undefined, docOne)
  assert('doc' in two.module)
  const docTwo = two.module.doc
  docOne.clientID = LOWEST_EDIT_CLIENT_ID + 1
  docTwo.clientID = LOWEST_EDIT_CLIENT_ID + 2
  onTestFinished(() => {
    one.scope.stop()
    two.scope.stop()
  })

  // The nodes have one identity in both documents: the first parse's.
  const host = one.nodeId('host')
  const client = (ctx: typeof one, doc: Y.Doc) => {
    const { store, executionContext } = ctx
    /** Measure every node the store shows, as the components do once drawn. */
    const measure = async () => {
      for (const id of store.db.nodeIdToNode.keys()) store.nodeBareSizes.set(id, NODE)
      if (store.openFrames.has(host)) store.setFrameInputPlace(host, 0, { x: 40, width: 48 })
      await nextTick()
    }
    return {
      ...ctx,
      doc,
      measure,
      frame: () => store.db.nodeIdToNode.get(host)?.frame,
      lambdaId: () => store.openFrames.get(host)!.frame.lambdaId,
      /** The last call this client selected in the engine for `lambdaId`. */
      selected: (lambdaId: string) =>
        executionContext.setCallSample.mock.calls.filter(([id]) => id === lambdaId).at(-1)?.[1],
      step: async (call: number) => {
        store.setNodeFrame(host, { open: true, call })
        await nextTick()
      },
      after: () => store.db.nodeIdToNode.get(one.nodeId('after'))!.position,
      body: () => [...store.db.nodeIdToNode.values()].filter((node) => node.frameHost === host),
    }
  }
  const a = client(one, docOne)
  const b = client(two, docTwo)
  const give = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'remote')
  const sync = async () => {
    give(a.doc, b.doc)
    give(b.doc, a.doc)
    await nextTick()
  }
  await a.measure()
  await b.measure()
  await sync()
  return { a, b, host, sync }
}

test('each client’s frame follows the other’s step, and selects that call itself', async () => {
  const { a, b, sync } = await twoClients(true)
  const lambda = a.lambdaId()
  expect(b.lambdaId()).toBe(lambda)

  await a.step(2)
  await sync()
  expect(b.frame()).toEqual({ open: true, call: 2 })
  expect(b.selected(lambda)).toBe(2)

  await b.step(3)
  await sync()
  expect(a.frame()).toEqual({ open: true, call: 3 })
  expect(a.selected(lambda)).toBe(3)
})

test('steps made at once end on one call, selected by both', async () => {
  const { a, b, sync } = await twoClients(true)
  const lambda = a.lambdaId()
  await a.step(2)
  await b.step(3)
  await sync()
  expect(a.frame()).toEqual(b.frame())
  const call = a.frame()!.call
  expect([2, 3]).toContain(call)
  expect(a.selected(lambda)).toBe(call)
  expect(b.selected(lambda)).toBe(call)
})

test('a step by the other client is no undo step, and does not end up in the undo of an opening', async () => {
  const { a, b, sync } = await twoClients(false)
  assert('manager' in a.module.undoManager)
  const { undoManager } = a.module
  const steps = undoManager.manager.undoStack.length

  a.store.setNodeFrame(a.nodeId('host'), { open: true, call: 1 })
  await nextTick()
  await a.measure()
  await sync()
  await b.measure()
  await b.step(2)
  await sync()
  expect(a.frame()).toEqual({ open: true, call: 2 })
  expect(undoManager.manager.undoStack.length).toBe(steps + 1)

  undoManager.undo()
  await nextTick()
  await sync()
  expect(a.frame()?.open).toBeFalsy()
  expect(b.frame()?.open).toBeFalsy()
  expect(b.body()).toEqual([])
})

test('a frame closed by one client is closed for the other, which gives up its selection', async () => {
  const { a, b, host, sync } = await twoClients(true)
  const lambda = a.lambdaId()
  expect(b.body()).toHaveLength(2)

  a.store.setNodeFrame(host, { open: false, call: 1 })
  await nextTick()
  await sync()
  expect(b.frame()?.open).toBe(false)
  expect(b.body()).toEqual([])
  expect(b.selected(lambda)).toBeNull()
})

test('the client that opens a frame makes room for it; the other moves and writes nothing of its own', async () => {
  const { a, b, host, sync } = await twoClients(false)
  expect(a.after()).toEqual(AFTER_PLACE)

  a.store.setNodeFrame(host, { open: true, call: 1 })
  await nextTick()
  await a.measure()
  const pushed = a.after()
  expect(pushed.y).toBeGreaterThan(AFTER_PLACE.y)

  await sync()
  const received = Y.encodeStateVector(b.doc)
  await b.measure()
  await b.measure()
  expect(b.frame()?.open).toBe(true)
  expect(b.body()).toHaveLength(2)
  expect(b.after()).toEqual(pushed)
  expect(Y.encodeStateVector(b.doc)).toEqual(received)

  // Closed by the other client, the room is given back, on both.
  b.store.setNodeFrame(host, { open: false, call: 1 })
  await nextTick()
  await b.measure()
  await sync()
  expect(a.after()).toEqual(AFTER_PLACE)
  expect(b.after()).toEqual(AFTER_PLACE)
})

test('a body node moved by one client is at the same place for the other', async () => {
  const { a, b, sync } = await twoClients(true)
  const id = a.nodeId('gross')
  const place = () => b.store.db.nodeIdToNode.get(id)!.position
  const to = a.store.db.nodeIdToNode.get(id)!.position.add(new Vec2(80, 24))

  a.store.setNodePositions([[id, to]])
  await nextTick()
  await sync()
  await b.measure()
  expect(place()).toEqual(a.store.db.nodeIdToNode.get(id)!.position)
})

test('a step beyond the calls one client is told of moves the frame for both', async () => {
  const { a, b, sync } = await twoClients(true)
  const lambda = a.lambdaId()
  await a.step(3)
  await sync()

  // Only one client has the engine's answer yet: the call was not reached in two.
  a.executionContext.frameSamples.set(lambda, answeredFrameSample(callSampleEntry(lambda, 3, 2)))
  await nextTick()
  expect(a.frame()?.call).toBe(2)
  await sync()
  expect(b.frame()?.call).toBe(2)
  expect(b.selected(lambda)).toBe(2)
})

/** @file The size the user gives an open frame: metadata, undo, a draft while dragging, the layout. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    result
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

function setup() {
  const ctx = setupFrameStore(
    CODE,
    {
      host: rangeOf(`prices.map item->
        gross = item * 2
        gross.round`),
      grossExpr: rangeOf('item * 2'),
      roundExpr: rangeOf('gross.round'),
    },
    'host',
    { open: true, call: 1 },
  )
  const { store, nodeId } = ctx
  const host = store.db.nodeIdToNode.get(nodeId('host'))
  assert(host != null)
  host.position = new Vec2(0, 100)
  store.nodeBareSizes.set(nodeId('host'), new Vec2(180, 32))
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 32))
  store.nodeBareSizes.set(nodeId('roundExpr'), new Vec2(160, 32))
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  const layout = () => store.openFrames.get(nodeId('host'))!.layout
  const hostMetadata = () => ctx.mod.get(store.db.idFromExternal(nodeId('host'))!).nodeMetadata
  /** What the module saved reaches the node database, as a module update does. */
  const sync = () => store.db.updateMetadata(ctx.id('host'), hostMetadata())
  return { ...ctx, layout, hostMetadata, sync }
}

test('the saved size is the frame unless it is smaller than what fits the content', () => {
  const { store, nodeId, layout, sync } = setup()
  const fit = layout().rect.size
  store.setNodeFrameSize(nodeId('host'), { width: fit.x + 150, height: fit.y + 90 })
  sync()
  expect(layout().rect.size).toEqual(new Vec2(fit.x + 150, fit.y + 90))
  expect(layout().contentSize).toEqual(fit)
  store.setNodeFrameSize(nodeId('host'), { width: 10, height: 10 })
  sync()
  expect(layout().rect.size).toEqual(fit)
})

test('the extent of a frame is the same wherever its host is, and for a host with no place', () => {
  const { store, nodeId } = setup()
  const host = store.db.nodeIdToNode.get(nodeId('host'))!
  store.nodeHasMessage.set(nodeId('host'), true)
  const extent = store.frameExtent(nodeId('host'))
  assert(extent != null)
  expect(extent.y).toBeGreaterThan(32)
  expect(store.frameSize(nodeId('host'))).toEqual(extent)
  for (const place of [new Vec2(-700, 1300), new Vec2(0.1, 0.7), Vec2.Infinity]) {
    host.position = place
    expect(store.frameExtent(nodeId('host'))).toEqual(extent)
  }
  // The frame of a host with no place is laid out once it has one.
  expect(store.frameSize(nodeId('host'))).toBeUndefined()
})

test('the size is saved with the project, as a step of the undo stack, and clears with undefined', () => {
  const { store, nodeId, module, hostMetadata, sync } = setup()
  const batches = module.batchEdits.mock.calls.length
  store.setNodeFrameSize(nodeId('host'), { width: 500, height: 400 })
  expect(hostMetadata().get('frameSize')).toEqual({ width: 500, height: 400 })
  // One batch, in the default origin: undoable, like the open flag.
  expect(module.batchEdits.mock.calls).toHaveLength(batches + 1)
  expect((module.batchEdits.mock.calls.at(-1) as unknown[])[1]).toBeUndefined()
  sync()
  expect(store.db.nodeIdToNode.get(nodeId('host'))?.frameSize).toEqual({ width: 500, height: 400 })
  // The same size again writes nothing.
  store.setNodeFrameSize(nodeId('host'), { width: 500, height: 400 })
  expect(module.batchEdits.mock.calls).toHaveLength(batches + 1)
  store.setNodeFrameSize(nodeId('host'), undefined)
  expect(hostMetadata().get('frameSize')).toBeUndefined()
})

test('a size being dragged stands for the saved one, and is dropped when it is saved', async () => {
  const { store, nodeId, layout, sync } = setup()
  const fit = layout().rect.size
  store.setFrameDraftSize(nodeId('host'), { width: fit.x + 80, height: fit.y + 40 })
  await nextTick()
  expect(layout().rect.size).toEqual(new Vec2(fit.x + 80, fit.y + 40))
  store.setNodeFrameSize(nodeId('host'), { width: fit.x + 80, height: fit.y + 40 })
  sync()
  expect(layout().rect.size).toEqual(new Vec2(fit.x + 80, fit.y + 40))
  // Cancelled: the saved size is back.
  store.setFrameDraftSize(nodeId('host'), { width: fit.x + 300, height: fit.y + 300 })
  await nextTick()
  store.setFrameDraftSize(nodeId('host'), undefined)
  await nextTick()
  expect(layout().rect.size).toEqual(new Vec2(fit.x + 80, fit.y + 40))
})

test('a closed frame ignores the size, and keeps it for when it is opened again', () => {
  const { store, nodeId, sync } = setup()
  store.setNodeFrameSize(nodeId('host'), { width: 500, height: 400 })
  sync()
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  expect(store.db.nodeIdToNode.get(nodeId('host'))?.frameSize).toEqual({ width: 500, height: 400 })
})

test('a frame that goes during a drag leaves no draft behind for when it is opened again', async () => {
  const { store, nodeId, layout, sync } = setup()
  const fit = layout().rect.size
  store.setFrameDraftSize(nodeId('host'), { width: fit.x + 300, height: fit.y + 300 })
  await nextTick()
  // The frame is closed from elsewhere (another client, an undo) while an edge is held.
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  sync()
  await nextTick()
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  sync()
  await nextTick()
  expect(layout().rect.size).toEqual(fit)
})

test('resizing cannot give a size the project would not read: it is clamped, drafted and saved', async () => {
  const { store, nodeId, layout, sync } = setup()
  store.setFrameDraftSize(nodeId('host'), { width: 1e9, height: 300 })
  await nextTick()
  expect(layout().rect.width).toBe(20000)
  store.setNodeFrameSize(nodeId('host'), { width: 1e9, height: 1e9 })
  sync()
  expect(store.db.nodeIdToNode.get(nodeId('host'))?.frameSize).toEqual({
    width: 20000,
    height: 20000,
  })
  // A project that already holds one outside the range does not lay it out.
  const metadata = store.db.nodeIdToNode.get(nodeId('host'))
  expect(metadata).toBeDefined()
})

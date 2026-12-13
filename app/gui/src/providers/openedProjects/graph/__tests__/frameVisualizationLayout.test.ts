/**
 * @file Pinning or resizing the visualization of a function frame's body node lays out its host;
 * the host's own visualization hangs below its frame.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { HOST_VISUALIZATION_GAP } from '$/providers/openedProjects/graph/frameLayout'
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
  grossExpr: rangeOf('item * 2'),
  roundExpr: rangeOf('gross.round'),
  after: rangeOf('42'),
  lambda: rangeOf(`item->
        gross = item * 2
        gross.round`),
} satisfies Record<string, SourceRange>

/** The graph with the frame open, every node placed and measured. */
function setup(open = true) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open, call: 1 })
  const { store, nodeId } = ctx
  const place = (name: keyof typeof spans, y: number) => {
    const node = store.db.nodeIdToNode.get(nodeId(name))
    assert(node != null)
    node.position = new Vec2(0, y)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  }
  place('host', 100)
  place('after', 400)
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 32))
  store.nodeBareSizes.set(nodeId('roundExpr'), new Vec2(160, 32))
  const savedY = (name: keyof typeof spans) => {
    const id = store.db.idFromExternal(nodeId(name))
    assert(id != null)
    return ctx.mod.get(id).nodeMetadata.get('position')?.y
  }
  return { ...ctx, savedY }
}

test('the node below an open frame is pushed when a body visualization is pinned', () => {
  const { store, nodeId, savedY } = setup()
  // The frame fits above the node below it: nothing moves.
  expect(savedY('after')).toBeUndefined()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  const y = savedY('after')
  expect(y).toBeDefined()
  expect(y!).toBeGreaterThan(400)
})

test('a body visualization that shrinks lets the node below return', () => {
  const { store, nodeId, savedY } = setup()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  expect(savedY('after')).toBeGreaterThan(400)
  store.setNodeVisualization(nodeId('grossExpr'), { visible: false })
  expect(savedY('after')).toBe(400)
})

test('the body node is never moved by the layout', () => {
  const { store, nodeId, savedY } = setup()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  expect(savedY('grossExpr')).toBeUndefined()
  expect(savedY('roundExpr')).toBeUndefined()
})

test("the host's own visualization hangs below its open frame, and the node below is pushed clear of both", async () => {
  const { store, nodeId, savedY } = setup()
  // Every part measured: the frame open at load is taken as laid out.
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await nextTick()
  const layout = () => store.openFrames.get(nodeId('host'))!.layout
  const frameBottom = layout().rect.bottom
  expect(savedY('after')).toBeUndefined()
  store.setNodeVisualization(nodeId('host'), { visible: true, height: 200 })
  // Opening the host's visualization does not move the frame.
  expect(layout().rect.bottom).toBe(frameBottom)
  expect(layout().hostVisualizationTop).toBe(frameBottom + HOST_VISUALIZATION_GAP)
  const y = savedY('after')
  expect(y).toBeDefined()
  expect(y!).toBeGreaterThanOrEqual(layout().hostVisualizationTop + 200)
  store.setNodeVisualization(nodeId('host'), { visible: false })
  expect(savedY('after')).toBe(400)
})

test("the host's edges leave from below its message and visualization, not through them", () => {
  const { store, nodeId, db } = (() => {
    const ctx = setup()
    return { ...ctx, db: ctx.store.db }
  })()
  const hostSource = () => {
    const root = db.idFromExternal(nodeId('host'))
    assert(root != null)
    return store.frameSourceRects.get(root)!
  }
  // The edge leaves from the frame's bottom edge, under the node's own port.
  const port = {
    x: store.openFrames.get(nodeId('host'))!.layout.rect.left + 80,
    y: store.openFrames.get(nodeId('host'))!.layout.rect.bottom,
  }
  // Nothing under the frame: the edge starts at the output port.
  expect(hostSource().bottom).toBe(port.y)
  expect(hostSource().center().x).toBe(port.x)
  // A message shown in full under the frame: the edge starts below it.
  store.nodeHasMessage.add(nodeId('host'))
  store.nodeMessageWidths.set(nodeId('host'), 300)
  const layout = store.openFrames.get(nodeId('host'))!.layout
  expect(hostSource().top).toBeLessThanOrEqual(port.y)
  // A message wider than the node does not move where the edges start sideways.
  expect(hostSource().center().x).toBe(port.x)
  expect(hostSource().bottom).toBe(layout.bottom)
  // The visualization under it: the edge starts below the visualization.
  db.nodeIdToNode.get(nodeId('host'))!.vis = {
    identifier: null,
    visible: true,
    width: null,
    height: 200,
  }
  const after = store.openFrames.get(nodeId('host'))!.layout
  expect(hostSource().bottom).toBe(after.hostVisualizationTop + 200)
  expect(hostSource().left).toBeLessThanOrEqual(after.rect.left)
})

test('a body visualization takes no room while the lambda did not run, as it is not drawn then', () => {
  const ctx = setup()
  const { store, nodeId, eid, executionContext } = ctx
  const lambda = eid('lambda')
  const height = () => store.openFrames.get(nodeId('host'))!.layout.rect.height
  const bare = height()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  const gross = store.db.idFromExternal(nodeId('grossExpr'))!
  store.db.updateMetadata(gross, ctx.mod.get(gross).nodeMetadata)
  // Awaiting an answer (the frame has no sample yet): the room is kept, so the frame does not jump
  // between one call and the next.
  const reserved = height()
  expect(reserved).toBeGreaterThanOrEqual(bare + 400)
  // Sampled: the visualization is drawn.
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(callSampleEntry(lambda, 1, 3, { status: 'sampled' })),
  )
  expect(height()).toBe(reserved)
  // The lambda did not run (any of the three ways): nothing is drawn, nothing is reserved.
  for (const status of ['notEvaluated', 'notFound', 'notReached'] as const) {
    executionContext.frameSamples.set(
      lambda,
      answeredFrameSample(callSampleEntry(lambda, 1, 0, { status })),
    )
    expect(height()).toBe(bare)
  }
  // A call beyond the last that ran, with calls to step back to, is not "did not run".
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(callSampleEntry(lambda, 5, 3, { status: 'notReached' })),
  )
  expect(height()).toBe(reserved)
})

test('a node being dragged is pushed as ever when no frame is open: it is fixed only to keep a frame off it', () => {
  const { store, nodeId, savedY } = setup(false)
  store.nodeBareSizes.set(nodeId('after'), new Vec2(160, 32))
  // `after` is under `host`; a visualization of `host` grows over it.
  store.db.nodeIdToNode.get(nodeId('after'))!.position = new Vec2(0, 140)
  store.setNodesDragged([nodeId('after')])
  store.setNodeVisualization(nodeId('host'), { visible: true, height: 300 })
  expect(savedY('after')).toBeGreaterThan(140)
})

test('a node being dragged is not pushed by a frame that opens over it', () => {
  const { store, nodeId, savedY } = setup(false)
  store.nodeBareSizes.set(nodeId('after'), new Vec2(160, 32))
  store.db.nodeIdToNode.get(nodeId('after'))!.position = new Vec2(0, 140)
  store.setNodesDragged([nodeId('after')])
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  expect(savedY('after')).toBeUndefined()
})

/**
 * @file Pinning or resizing the visualization of a function frame's body node lays out its host;
 * the host's own visualization is attached under its frame.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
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
async function setup({ open = true, afterY = 430 } = {}) {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open, call: 1 },
    (mod, id) => {
      const place = (name: 'host' | 'after', y: number) =>
        mod.get(id(name)).mutableNodeMetadata().set('position', { x: 0, y, home: true })
      place('host', 100)
      place('after', afterY)
    },
    true,
  )
  const { store, nodeId } = ctx
  for (const name of ['host', 'after', 'grossExpr', 'roundExpr'] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  const y = (name: keyof typeof spans) => store.db.nodeIdToNode.get(nodeId(name))!.position.y
  const frameBottom = () => store.openFrames.get(nodeId('host'))!.layout.rect.bottom
  await nextTick()
  const placesOfBody = () =>
    (['grossExpr', 'roundExpr'] as const).map((name) =>
      ctx.mod.get(ctx.id(name)).nodeMetadata.get('position'),
    )
  return { ...ctx, y, frameBottom, placesOfBody }
}

test('the node below an open frame is pushed when a body visualization is pinned, and returns', async () => {
  const { store, nodeId, y, placesOfBody } = await setup()
  // The frame fits above the node below it: nothing moves.
  expect(y('after')).toBe(430)
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  expect(y('after')).toBeGreaterThan(430)
  // The lines themselves are never moved by the layout.
  expect(placesOfBody()).toEqual([undefined, undefined])
  store.setNodeVisualization(nodeId('grossExpr'), { visible: false })
  expect(y('after')).toBe(430)
})

test("the host's own visualization is attached under its open frame, and the node below is pushed clear of both", async () => {
  const { store, nodeId, y, frameBottom } = await setup()
  const layout = () => store.openFrames.get(nodeId('host'))!.layout
  const bottom = frameBottom()
  store.setNodeVisualization(nodeId('host'), { visible: true, height: 200 })
  // Opening the host's visualization does not move the frame: it is attached under it, no gap, at
  // its width.
  expect(frameBottom()).toBe(bottom)
  expect(layout().hostVisualization?.top).toBe(bottom)
  expect(layout().hostVisualization?.width).toBe(layout().rect.width)
  expect(y('after')).toBeGreaterThanOrEqual(bottom + 200)
  store.setNodeVisualization(nodeId('host'), { visible: false })
  expect(y('after')).toBe(430)
})

test("an input chip's measured place is where its edges start, and the frame is no wider for it", async () => {
  const { store, nodeId, frameBottom } = await setup()
  const before = frameBottom()
  const width = store.openFrames.get(nodeId('host'))?.layout.rect.width
  // The chip is in the node's row, whose natural width is the node's: measuring the chip lays out
  // where its edges start, and changes neither the frame's width nor its height.
  store.setFrameInputPlace(nodeId('host'), 0, { x: 70, width: 400 })
  await nextTick()
  const layout = store.openFrames.get(nodeId('host'))?.layout
  expect(layout?.inputs[0]?.left).toBe(
    store.db.nodeIdToNode.get(nodeId('host'))!.position.x + 70 + 200,
  )
  expect(layout?.rect.width).toBe(width)
  expect(frameBottom()).toBeCloseTo(before)
})

test("the host's edges leave from below its visualization and message, not through them", async () => {
  const { store, nodeId } = await setup()
  const { db } = store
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
  // The visualization attached under the frame: the port is on its bottom edge, and the edge
  // starts there, below the message under it.
  db.nodeIdToNode.get(nodeId('host'))!.vis = {
    identifier: null,
    visible: true,
    width: null,
    height: 200,
  }
  const after = store.openFrames.get(nodeId('host'))!.layout
  expect(after.hostVisualization?.bottom).toBe(after.rect.bottom + 200)
  expect(hostSource().top).toBe(after.hostVisualization?.bottom)
  expect(hostSource().bottom).toBe(after.bottom)
  expect(after.bottom).toBe(after.hostMessageTop + 24)
  expect(hostSource().left).toBeLessThanOrEqual(after.rect.left)
  // Without the message, the edge starts on the visualization's bottom edge.
  store.nodeHasMessage.delete(nodeId('host'))
  expect(hostSource().bottom).toBe(after.rect.bottom + 200)
})

test("a host's visualization wider than the frame widens it; the frame's extent for the layout leaves it out", async () => {
  const { store, nodeId } = await setup()
  const layout = () => store.openFrames.get(nodeId('host'))!.layout
  const narrow = layout().rect.width
  const extent = store.frameSize(nodeId('host'))!
  store.db.nodeIdToNode.get(nodeId('host'))!.vis = {
    identifier: null,
    visible: true,
    width: narrow + 300,
    height: 120,
  }
  // The frame and the visualization are one box, always as wide.
  expect(layout().rect.width).toBe(narrow + 300)
  expect(layout().hostVisualization?.width).toBe(narrow + 300)
  expect(layout().outline.height).toBe(layout().rect.height + 120)
  // The extent that the visualization is added to (`nodeBox`) is the frame's alone.
  expect(store.frameSize(nodeId('host'))).toEqual(extent)
  // The saved width is the visualization's own, untouched by being shown at the frame's width.
  expect(store.db.nodeIdToNode.get(nodeId('host'))!.vis?.width).toBe(narrow + 300)
})

test('a body visualization takes no room while the lambda did not run, as it is not drawn then', async () => {
  const ctx = await setup()
  const { store, nodeId, eid, executionContext } = ctx
  const lambda = eid('lambda')
  const height = () => store.openFrames.get(nodeId('host'))!.layout.rect.height
  const bare = height()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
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

/**
 * @file A line of a function frame that grows (resized, its visualization opened, a message under
 * it) pushes the placed lines below it as drawn, writing nothing; they return when it shrinks.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        net = gross + 1
        net.round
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
        net = gross + 1
        net.round`),
  gross: rangeOf('item * 2'),
  net: rangeOf('gross + 1'),
  round: rangeOf('net.round'),
  after: rangeOf('42'),
} satisfies Record<string, SourceRange>

const NODE = new Vec2(160, 32)
const LINES = ['gross', 'net', 'round'] as const

/** The graph with the frame open, every node placed and measured. */
async function setup() {
  const place = { host: { x: 0, y: 100 }, after: { x: 0, y: 600 } }
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      for (const name of ['host', 'after'] as const)
        mod.get(id(name)).mutableNodeMetadata().set('position', place[name])
    },
    true,
  )
  const { store, nodeId } = ctx
  for (const name of ['host', 'after'] as const) store.nodeBareSizes.set(nodeId(name), NODE)
  for (const name of LINES) store.nodeBareSizes.set(nodeId(name), NODE)
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await nextTick()
  const drawn = (name: keyof typeof spans) => store.db.nodeIdToNode.get(nodeId(name))!.position
  const metadata = (name: keyof typeof spans) => {
    const id = store.db.idFromExternal(nodeId(name))
    assert(id != null)
    return ctx.mod.get(id).nodeMetadata.get('position')
  }
  const layout = () => store.openFrames.get(nodeId('host'))!.layout
  /** Where a line is drawn, with its measured box. */
  const box = (name: (typeof LINES)[number]) =>
    new Rect(
      store.db.nodeIdToNode.get(nodeId(name))!.position,
      store.nodeBareSizes.get(nodeId(name))!,
    )
  return { ...ctx, metadata, drawn, layout, box }
}

/** Two boxes overlap. */
function intersects(a: Rect, b: Rect) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

test('resizing a line of an untouched frame pushes the line below, and it returns when undone', async () => {
  const { store, nodeId, metadata, box } = await setup()
  // The resize saves every line's place (no line jumps), then the node is measured taller.
  store.setNodeHeight(nodeId('gross'), 120)
  const saved = LINES.map((name) => ({ ...metadata(name)! }))
  expect(saved.every((place) => place.x != null)).toBe(true)
  store.nodeBareSizes.set(nodeId('gross'), new Vec2(160, 120))
  await nextTick()
  expect(intersects(box('gross'), box('net'))).toBe(false)
  expect(intersects(box('net'), box('round'))).toBe(false)
  expect(box('net').top).toBeGreaterThanOrEqual(box('gross').bottom)
  // The places saved are where the user put the lines: the push writes nothing.
  expect(LINES.map((name) => ({ ...metadata(name)! }))).toEqual(saved)
  // Back to its size: the lines below are drawn at their places again.
  store.setNodeHeight(nodeId('gross'), undefined)
  store.nodeBareSizes.set(nodeId('gross'), NODE)
  await nextTick()
  const origin = store.openFrames.get(nodeId('host'))!.layout.contentOrigin
  expect(box('net').top).toBe(origin.y + saved[1]!.y)
  expect(box('round').top).toBe(origin.y + saved[2]!.y)
})

test("opening a middle line's visualization pushes the line below in a frame with saved places", async () => {
  const { store, nodeId, metadata, layout } = await setup()
  // Give the lines places: the first one moved saves the others.
  const origin = layout().contentOrigin
  store.setNodePositions([[nodeId('gross'), origin.add(new Vec2(60, 80))]])
  await nextTick()
  const roundBefore = store.db.nodeIdToNode.get(nodeId('round'))!.position
  const savedRound = { ...metadata('round')! }
  store.setNodeVisualization(nodeId('net'), { visible: true, height: 200 })
  await nextTick()
  const net = store.db.nodeIdToNode.get(nodeId('net'))!.position
  const round = store.db.nodeIdToNode.get(nodeId('round'))!.position
  // The visualization hangs under `net`: `round` is drawn below it.
  expect(round.y).toBeGreaterThanOrEqual(net.y + NODE.y + 200)
  expect({ ...metadata('round')! }).toEqual(savedRound)
  // The edge into `return` starts at the last line as drawn, and `return` is below it.
  const edge = store.frameOutputEdges.find((e) => e.sourceNodeId === nodeId('round'))!
  expect(store.frameReturnTargets.get(edge.port)!.y).toBe(layout().returnChip.top)
  expect(layout().returnChip.top).toBeGreaterThan(round.y + NODE.y)
  store.setNodeVisualization(nodeId('net'), { visible: false })
  await nextTick()
  expect(store.db.nodeIdToNode.get(nodeId('round'))!.position).toEqual(roundBefore)
})

test('a message under a line pushes the line below; gone, the line returns', async () => {
  const { store, nodeId, layout } = await setup()
  store.setNodePositions([[nodeId('gross'), layout().contentOrigin.add(new Vec2(60, 80))]])
  await nextTick()
  const netBefore = store.db.nodeIdToNode.get(nodeId('net'))!.position
  store.nodeHasMessage.add(nodeId('gross'))
  await nextTick()
  const gross = store.db.nodeIdToNode.get(nodeId('gross'))!.position
  const net = store.db.nodeIdToNode.get(nodeId('net'))!.position
  expect(net.y).toBeGreaterThan(netBefore.y)
  expect(net.y).toBeGreaterThanOrEqual(gross.y + NODE.y + 5 + 24)
  store.nodeHasMessage.delete(nodeId('gross'))
  await nextTick()
  expect(store.db.nodeIdToNode.get(nodeId('net'))!.position).toEqual(netBefore)
})

test('the frame grown by a push pushes the node below the frame, which returns after', async () => {
  const { store, nodeId, drawn, layout } = await setup()
  store.setNodePositions([[nodeId('gross'), layout().contentOrigin.add(new Vec2(60, 80))]])
  await nextTick()
  expect(drawn('after').y).toBe(600)
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 500 })
  await nextTick()
  // The lines below the visualization are drawn below it, and the node below the frame is clear
  // of the frame grown to hold them.
  const round = store.db.nodeIdToNode.get(nodeId('round'))!.position
  const gross = store.db.nodeIdToNode.get(nodeId('gross'))!.position
  expect(round.y).toBeGreaterThan(gross.y + 500)
  expect(layout().rect.bottom).toBeGreaterThan(round.y + NODE.y)
  expect(drawn('after').y).toBeGreaterThanOrEqual(layout().bottom)
  store.setNodeVisualization(nodeId('gross'), { visible: false })
  await nextTick()
  expect(drawn('after').y).toBe(600)
})

test('a dragged line pushes nothing and is not pushed until it is dropped', async () => {
  const { store, nodeId, layout } = await setup()
  store.setNodePositions([[nodeId('gross'), layout().contentOrigin.add(new Vec2(60, 80))]])
  await nextTick()
  const netBefore = store.db.nodeIdToNode.get(nodeId('net'))!.position
  store.setNodesDragged([nodeId('gross')])
  store.nodeBareSizes.set(nodeId('gross'), new Vec2(160, 200))
  await nextTick()
  expect(store.db.nodeIdToNode.get(nodeId('net'))!.position).toEqual(netBefore)
  store.setNodesDragged([])
  await nextTick()
  expect(store.db.nodeIdToNode.get(nodeId('net'))!.position.y).toBeGreaterThan(netBefore.y)
})

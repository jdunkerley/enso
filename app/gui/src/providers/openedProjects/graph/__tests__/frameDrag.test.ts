/**
 * @file Dragging lines of a function frame, as the graph editor's drag does it: a drag that ends
 * with no net movement, or is cancelled, leaves every line's saved place as it was, writes nothing
 * and leaves no undo step; a drag that moves saves where the line is dropped.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick, watchEffect } from 'vue'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        first = item * 2
        second = first + 1
        second.round
    result
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        first = item * 2
        second = first + 1
        second.round`),
  first: rangeOf('item * 2'),
  second: rangeOf('first + 1'),
  third: rangeOf('second.round'),
} satisfies Record<string, SourceRange>

const LINES = ['first', 'second', 'third'] as const
type Line = (typeof LINES)[number]

/** Saved places for a frame someone has edited: the lines one under another, apart. */
const EDITED: Record<Line, { x: number; y: number }> = {
  first: { x: 20, y: 20 },
  second: { x: 20, y: 80 },
  third: { x: 20, y: 140 },
}

/**
 * A live store with the frame open and measured, and the app's undo manager. With `edited`, the
 * lines have the saved places {@link EDITED}; without, the frame is one no one has edited.
 */
async function setup(edited: boolean) {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      if (edited)
        for (const line of LINES)
          mod
            .get(id(line))
            .mutableNodeMetadata()
            .set('position', { ...EDITED[line], inFrame: true })
    },
    true,
  )
  for (const name of ['host', ...LINES] as const)
    ctx.store.nodeBareSizes.set(ctx.nodeId(name), new Vec2(160, 32))
  await nextTick()
  const { module } = ctx
  assert('doc' in module)
  const undo = new NodesUndoManager(module.doc.getMap('nodes'), {
    captureTimeout: 0,
    // As the app's (`module.ts`): a change with no origin is the user's too.
    trackedOrigins: new Set<unknown>([null, ...localUserActionOrigins]),
  })
  /** Every line's saved position, copied. */
  const saved = () =>
    LINES.map((name) => {
      const position = ctx.mod
        .get(ctx.store.db.idFromExternal(ctx.nodeId(name))!)
        .nodeMetadata.get('position')
      return position && { ...position }
    })
  const origin = () => ctx.store.openFrames.get(ctx.nodeId('host'))!.layout.contentOrigin
  /** Each line's place in the frame, as drawn. */
  const drawn = () =>
    LINES.map((name) => ctx.store.db.nodeIdToNode.get(ctx.nodeId(name))!.position.sub(origin()))
  /** The number of module updates that changed metadata, from now on. */
  const metadataUpdates = () => {
    let count = 0
    const handle = ctx.mod.observe((update) => {
      if (update.metadataUpdated.length > 0) count += 1
    })
    // `observe` reports the current state first.
    count = 0
    return () => {
      ctx.mod.unobserve(handle)
      return count
    }
  }
  return { ...ctx, undo, saved, origin, drawn, metadataUpdates }
}

type Ctx = Awaited<ReturnType<typeof setup>>

/**
 * A drag of the lines `names`, as `useNodesDragging` makes it: started where they are drawn, moved
 * by each of `offsets` in turn, then dropped (`finish`) or cancelled.
 */
async function drag(ctx: Ctx, names: Line[], offsets: Vec2[], end: 'finish' | 'cancel') {
  const { store, module, nodeId } = ctx
  const ids: NodeId[] = names.map((name) => nodeId(name))
  const initial = new Map(ids.map((id) => [id, store.db.nodeIdToNode.get(id)!.position]))
  const at = (offset: Vec2) => ids.map((id) => [id, initial.get(id)!.add(offset)] as const)
  store.startNodesDrag(ids)
  // The drag's first update is at zero offset.
  for (const offset of [Vec2.Zero, ...offsets]) {
    module.batchEdits(() => store.dragNodePositions(at(offset)))
    await nextTick()
  }
  if (end === 'cancel') {
    module.batchEdits(() => store.dragNodePositions(at(Vec2.Zero)))
    store.endNodesDrag([])
  } else {
    const last = offsets.at(-1) ?? Vec2.Zero
    store.endNodesDrag(last.equals(Vec2.Zero) ? [] : at(last))
  }
  await nextTick()
}

/** The line `second` drawn below its place: `first`'s visualization grows into it. */
async function pushSecond(ctx: Ctx) {
  ctx.store.setNodeVisualization(ctx.nodeId('first'), { visible: true, height: 200 })
  await nextTick()
  ctx.undo.clear()
  const pushed = ctx.drawn()[1]!
  expect(pushed.y).toBeGreaterThan(EDITED.second.y)
  return pushed
}

test('a click on a line drawn below its place (pushed) writes nothing, and the line stays pushed', async () => {
  const ctx = await setup(true)
  const pushed = await pushSecond(ctx)
  const before = ctx.saved()
  const updates = ctx.metadataUpdates()
  await drag(ctx, ['second'], [], 'finish')
  expect(updates()).toBe(0)
  expect(ctx.saved()).toEqual(before)
  expect(ctx.undo.undoStack.length).toBe(0)
  expect(ctx.drawn()[1]).toEqual(pushed)
  // The visualization closes: the line is back at its place.
  ctx.store.setNodeVisualization(ctx.nodeId('first'), { visible: false })
  await nextTick()
  expect(ctx.drawn()[1]).toEqual(new Vec2(EDITED.second.x, EDITED.second.y))
})

test('a pushed line dragged is drawn under the pointer from where it was drawn, and saved where it is dropped', async () => {
  const ctx = await setup(true)
  const pushed = await pushSecond(ctx)
  const offset = new Vec2(200, 30)
  const { store, nodeId, module } = ctx
  const id = nodeId('second')
  store.startNodesDrag([id])
  module.batchEdits(() => store.dragNodePositions([[id, ctx.origin().add(pushed)]]))
  await nextTick()
  // Taking hold of it does not move it.
  expect(ctx.drawn()[1]).toEqual(pushed)
  module.batchEdits(() => store.dragNodePositions([[id, ctx.origin().add(pushed).add(offset)]]))
  await nextTick()
  expect(ctx.drawn()[1]).toEqual(pushed.add(offset))
  store.endNodesDrag([[id, ctx.origin().add(pushed).add(offset)]])
  await nextTick()
  expect(ctx.saved()[1]).toEqual({ ...pushed.add(offset).xy(), inFrame: true })
  expect(ctx.undo.undoStack.length).toBe(1)
})

test.each(['cancel', 'finish'] as const)(
  'a pushed line dragged away and back (%s) in an edited frame writes nothing',
  async (end) => {
    const ctx = await setup(true)
    const pushed = await pushSecond(ctx)
    const before = ctx.saved()
    const updates = ctx.metadataUpdates()
    await drag(ctx, ['second'], [new Vec2(150, 60), Vec2.Zero], end)
    expect(updates()).toBe(0)
    expect(ctx.saved()).toEqual(before)
    expect(ctx.undo.undoStack.length).toBe(0)
    expect(ctx.drawn()[1]).toEqual(pushed)
  },
)

test('a drag cancelled away from its start in an edited frame writes nothing', async () => {
  const ctx = await setup(true)
  const before = ctx.saved()
  const drawnBefore = ctx.drawn()
  const updates = ctx.metadataUpdates()
  await drag(ctx, ['second'], [new Vec2(150, 60)], 'cancel')
  expect(updates()).toBe(0)
  expect(ctx.saved()).toEqual(before)
  expect(ctx.undo.undoStack.length).toBe(0)
  expect(ctx.drawn()).toEqual(drawnBefore)
})

test.each([true, false])(
  'a drag that returns to its start writes nothing and leaves no undo step (edited frame: %s)',
  async (edited) => {
    const ctx = await setup(edited)
    const before = ctx.saved()
    const drawnBefore = ctx.drawn()
    const updates = ctx.metadataUpdates()
    await drag(ctx, ['second'], [new Vec2(150, 60), new Vec2(-40, 300), Vec2.Zero], 'finish')
    expect(updates()).toBe(0)
    expect(ctx.saved()).toEqual(before)
    expect(ctx.undo.undoStack.length).toBe(0)
    expect(ctx.drawn()).toEqual(drawnBefore)
  },
)

test('while a line of a frame no one edited is dragged, the other lines stay where they were drawn', async () => {
  const ctx = await setup(false)
  const stacked = ctx.drawn()
  const { store, nodeId, module } = ctx
  const id = nodeId('first')
  store.startNodesDrag([id])
  module.batchEdits(() => store.dragNodePositions([[id, ctx.origin().add(new Vec2(300, 400))]]))
  await nextTick()
  expect(ctx.drawn()).toEqual([new Vec2(300, 400), stacked[1], stacked[2]])
  store.endNodesDrag([[id, ctx.origin().add(new Vec2(300, 400))]])
  await nextTick()
  // Dropped: the line is saved there, the others where they were drawn (so that none jumps), in one
  // undo step.
  expect(ctx.drawn()).toEqual([new Vec2(300, 400), stacked[1], stacked[2]])
  expect(ctx.saved()).toEqual([
    { x: 300, y: 400, inFrame: true },
    { ...stacked[1]!.xy(), inFrame: true },
    { ...stacked[2]!.xy(), inFrame: true },
  ])
  expect(ctx.undo.undoStack.length).toBe(1)
  ctx.undo.undo()
  await nextTick()
  expect(ctx.saved()).toEqual([undefined, undefined, undefined])
  expect(ctx.drawn()).toEqual(stacked)
})

test('two lines dragged together are saved where both are dropped', async () => {
  const ctx = await setup(false)
  const stacked = ctx.drawn()
  await drag(ctx, ['second', 'third'], [new Vec2(200, 10)], 'finish')
  expect(ctx.saved()).toEqual([
    { ...stacked[0]!.xy(), inFrame: true },
    { ...stacked[1]!.add(new Vec2(200, 10)).xy(), inFrame: true },
    { ...stacked[2]!.add(new Vec2(200, 10)).xy(), inFrame: true },
  ])
  expect(ctx.undo.undoStack.length).toBe(1)
})

test('a line dragged in a frame whose row has a fractional height settles (no endless re-layout)', async () => {
  const ctx = await setup(false)
  const { store, nodeId, module } = ctx
  // A row measured at a zoom other than 100% (the height seen in the IDE at 90%), and a host above
  // the scene origin, as there: the place below is not found for a host at y = 50.
  const rowHeight = 32.00001313951282
  store.nodeBareSizes.set(nodeId('host'), new Vec2(160, rowHeight))
  store.setNodePositions([[nodeId('host'), new Vec2(374, -128)]])
  await nextTick()
  const layout = store.openFrames.get(nodeId('host'))!.layout
  const host = layout.rect.pos
  const origin = layout.contentOrigin
  // A place (in fractions of a pixel, as a drag at 90% gives) whose position rounds differently
  // with the row height added before it (the content origin plus the place) and after it (the host
  // plus the row height and the place, as the layout adds them): the drag and the layout must still
  // agree on where the line is.
  const place = Array.from({ length: 2000 }, (_, k) => new Vec2(64 + k / 90, 60 + k / 90)).find(
    (p) => origin.add(p).y !== host.y + (rowHeight + p.y),
  )
  assert(place != null)
  const id = nodeId('first')
  const target = origin.add(place)
  store.startNodesDrag([id])
  // As `useNodesDragging` does: an effect that reads where the node is (it drops a node something
  // else has moved) and writes it where the pointer is.
  let runs = 0
  const stop = watchEffect(() => {
    runs += 1
    if (runs > 50) return
    void store.db.nodeIdToNode.get(id)!.position
    module.batchEdits(() => store.dragNodePositions([[id, target]]))
  })
  for (let i = 0; i < 5; i++) await nextTick()
  stop()
  expect(runs).toBeLessThan(10)
  store.endNodesDrag([[id, target]])
  await nextTick()
})

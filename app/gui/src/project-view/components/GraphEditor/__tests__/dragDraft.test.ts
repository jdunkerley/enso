/**
 * @file A drag of nodes of the method on the real graph store: they are drawn at drafts, and only the
 * drop writes, as one edit and one undo step.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { useNodesDragging } from '@/components/GraphEditor/nodesDragging'
import { assert } from '@/util/assert'
import type { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, onTestFinished, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const { project, selection } = vi.hoisted(() => ({
  project: { value: undefined as any },
  selection: {
    selected: new Set<unknown>(),
    isSelected: (id: unknown): boolean => selection.selected.has(id),
  },
}))
vi.mock('$/components/WithCurrentProject.vue', () => ({ useCurrentProject: () => project.value }))
vi.mock('@/providers/graphSelection', () => ({ useGraphSelection: () => selection }))

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    below = prices.take 5
    beside = prices.take 6
    beside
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
  below: rangeOf('prices.take 5'),
  beside: rangeOf('prices.take 6'),
}
type Name = keyof typeof spans

/** `host` with its frame open, `below` under it and `beside` far on the right of both. */
async function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      const place = (name: Name, x: number, y: number) =>
        mod.get(id(name)).mutableNodeMetadata().set('position', { x, y })
      place('host', 0, 100)
      place('below', 0, 500)
      place('beside', 900, 100)
    },
    true,
  )
  const { store, module, nodeId, mod, id, scope } = ctx
  assert('doc' in module)
  for (const name of Object.keys(spans) as Name[])
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await nextTick()
  project.value = { module: { value: module }, graph: { value: store } }
  const select = (...names: Name[]) => {
    selection.selected = new Set(names.map(nodeId))
  }
  select()
  const dragging = scope.run(() => useNodesDragging())!
  onTestFinished(() => scope.stop())
  let writes = 0
  module.doc.on('afterTransaction', (tr) => {
    if (tr.changed.size > 0) writes++
  })
  const undo = module.undoManager.manager
  const metadata = (name: Name) => mod.get(id(name)).nodeMetadata
  return {
    ...ctx,
    dragging,
    undo,
    select,
    metadata,
    writes: () => writes,
    drag: async (name: Name, x: number, y: number) => {
      dragging.startOrUpdate(nodeId(name), new Vec2(x, y))
      await nextTick()
    },
    /** Something else than this client's user writes. */
    fromElsewhere: async (write: (metadata: Ast.MutableNodeMetadata) => void, name: Name) => {
      module.doc.transact(() => write(mod.get(id(name)).mutableNodeMetadata()), 'remote')
      await nextTick()
    },
    drawn: (name: Name) => store.db.nodeIdToNode.get(nodeId(name))!.position,
    saved: (name: Name) => metadata(name).get('position'),
    /** All that is saved of the layout, and all that is drawn. */
    picture: () =>
      (['host', 'below', 'beside'] as const).map((name) => ({
        position: metadata(name).get('position'),
        displaced: metadata(name).get('displaced'),
        drawn: store.db.nodeIdToNode.get(nodeId(name))!.position,
      })),
  }
}

test('a drag and its cancel write nothing, and leave no undo step', async () => {
  const { drag, dragging, drawn, picture, writes, undo } = await setup()
  const before = picture()
  await drag('beside', 40, 70)
  expect(drawn('beside')).toEqual(new Vec2(940, 170))
  await drag('beside', -300, 200)
  dragging.cancelDrag()
  await nextTick()
  expect(picture()).toEqual(before)
  expect(writes()).toBe(0)
  expect(undo.undoStack).toHaveLength(0)
})

test('a drag that comes back to its start writes nothing', async () => {
  const { drag, dragging, picture, writes } = await setup()
  const before = picture()
  await drag('below', 40, 70)
  await drag('below', 0, 0)
  dragging.finishDrag()
  await nextTick()
  expect(picture()).toEqual(before)
  expect(writes()).toBe(0)
})

test('a drop is one edit, and a step of its own on the undo stack', async () => {
  const { store, nodeId, drag, dragging, drawn, saved, writes, undo } = await setup()
  store.setNodePositions([[nodeId('below'), new Vec2(0, 600)]])
  await drag('beside', 10, 10)
  await drag('beside', 40, 70)
  expect(writes()).toBe(1)
  dragging.finishDrag()
  expect(writes()).toBe(2)
  expect(saved('beside')).toEqual({ x: 940, y: 170 })
  store.setNodePositions([[nodeId('below'), new Vec2(0, 700)]])
  await nextTick()
  // The three edits are made within the time that would make them one step.
  expect(undo.undoStack).toHaveLength(3)
  undo.undo()
  expect(drawn('beside')).toEqual(new Vec2(940, 170))
  undo.undo()
  await nextTick()
  expect(drawn('beside')).toEqual(new Vec2(900, 100))
  expect(drawn('below')).toEqual(new Vec2(0, 600))
})

test('a host that is dragged takes its frame and its lines along', async () => {
  const { store, nodeId, drag, dragging, drawn } = await setup()
  const frame = () => store.openFrames.get(nodeId('host'))!.layout.rect
  const { pos } = frame()
  const line = drawn('gross')
  await drag('host', 50, -30)
  expect(frame().pos).toEqual(pos.add(new Vec2(50, -30)))
  expect(drawn('gross')).toEqual(line.add(new Vec2(50, -30)))
  dragging.cancelDrag()
  await nextTick()
  expect(frame().pos).toEqual(pos)
  expect(drawn('gross')).toEqual(line)
})

test('a node moved by something else leaves the drag, the others go on', async () => {
  const { select, drag, dragging, fromElsewhere, drawn, saved } = await setup()
  select('below', 'beside')
  await drag('below', 10, 10)
  await fromElsewhere((metadata) => metadata.set('position', { x: 5, y: 900 }), 'below')
  await drag('below', 40, 70)
  expect(drawn('below')).toEqual(new Vec2(5, 900))
  expect(drawn('beside')).toEqual(new Vec2(940, 170))
  dragging.finishDrag()
  expect(saved('below')).toEqual({ x: 5, y: 900 })
  expect(saved('beside')).toEqual({ x: 940, y: 170 })
})

test('a node moved by something else to where it is dragged leaves the drag as well', async () => {
  const { drag, dragging, fromElsewhere, drawn } = await setup()
  await drag('beside', 10, 10)
  await fromElsewhere((metadata) => metadata.set('position', { x: 910, y: 110 }), 'beside')
  await drag('beside', 40, 70)
  expect(drawn('beside')).toEqual(new Vec2(910, 110))
  dragging.cancelDrag()
  expect(drawn('beside')).toEqual(new Vec2(910, 110))
})

test('a height from elsewhere does not take the node from the pointer', async () => {
  const { store, nodeId, drag, dragging, fromElsewhere, drawn, saved } = await setup()
  await drag('beside', 40, 70)
  await fromElsewhere((metadata) => metadata.set('position', { x: 900, y: 100, h: 90 }), 'beside')
  expect(drawn('beside')).toEqual(new Vec2(940, 170))
  expect(store.db.nodeIdToNode.get(nodeId('beside'))!.height).toBe(90)
  dragging.finishDrag()
  expect(saved('beside')).toEqual({ x: 940, y: 170, h: 90 })
})

test('a node deleted meanwhile leaves the drag; undone, it is where it was', async () => {
  const { store, nodeId, select, drag, dragging, undo, drawn, saved } = await setup()
  select('below', 'beside')
  await drag('below', 40, 70)
  await store.deleteNodes([nodeId('below')])
  await nextTick()
  await drag('below', 50, 80)
  undo.undo()
  await nextTick()
  await drag('below', 60, 90)
  expect(drawn('below')).toEqual(new Vec2(0, 500))
  dragging.finishDrag()
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  expect(saved('beside')).toEqual({ x: 960, y: 190 })
})

test.each([
  ['grows', { visible: true, height: 500 }],
  ['shrinks', { visible: false }],
])('a pushed node is dragged while the frame above it %s, and cancelled', async (_, change) => {
  const { store, nodeId, drag, dragging, picture, saved, metadata } = await setup()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  expect(saved('below')!.y).toBeGreaterThan(500)
  expect(metadata('below').get('displaced')?.home).toEqual({ x: 0, y: 500 })
  const before = picture()
  await drag('below', 700, 40)
  store.setNodeVisualization(nodeId('gross'), change)
  await nextTick()
  await drag('below', 700, 80)
  dragging.cancelDrag()
  await nextTick()
  // The frame leaves a dragged node alone: it has its place, its home and its picture as before.
  expect(picture()).toEqual(before)
  // Not dragged any more, it makes room, or goes home, with the next change.
  store.setNodeVisualization(nodeId('gross'), { visible: false })
  await nextTick()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  expect(picture()).toEqual(before)
})

test('something opened over the draft of a node does not push it, nor save the draft', async () => {
  const { store, nodeId, drag, dragging, picture, saved } = await setup()
  const before = picture()
  // `below` is held where the visualization of `beside` is going to be.
  await drag('below', 900, -300)
  store.setNodeVisualization(nodeId('beside'), { visible: true, height: 300 })
  await nextTick()
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  dragging.cancelDrag()
  await nextTick()
  expect(picture()[1]).toEqual(before[1])
})

test('dropped, a pushed node forgets its home, and what it pushed goes back', async () => {
  const { store, nodeId, drag, dragging, metadata, saved } = await setup()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  expect(metadata('below').get('displaced')).toBeDefined()
  await drag('below', 700, 0)
  dragging.finishDrag()
  expect(metadata('below').get('displaced')).toBeUndefined()
  expect(saved('below')!.x).toBe(700)
})

test('the dragged nodes snap to the others, not to one another', async () => {
  const { store, drag, drawn } = await setup()
  for (const [id, { position }] of store.db.nodeIdToNode.entries())
    if (position.isFinite()) store.nodeRects.set(id, new Rect(position, new Vec2(160, 32)))
    else store.nodeRects.set(id, new Rect(new Vec2(-5000, -5000), new Vec2(160, 32)))
  await drag('beside', -893, 0)
  await vi.waitFor(() => expect(drawn('beside').x).toBe(0))
})

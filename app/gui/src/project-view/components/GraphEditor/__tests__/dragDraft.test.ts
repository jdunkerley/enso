/**
 * @file A drag of nodes of the method on the real graph store: they are drawn at drafts, and only the
 * drop writes, as one edit and one undo step.
 */
import {
  setupFrameStore,
  withoutMark,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { useNodesDragging } from '@/components/GraphEditor/nodesDragging'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, onTestFinished, test, vi } from 'vitest'
import { effectScope, nextTick, watchEffect } from 'vue'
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
    saved: (name: Name) => withoutMark(metadata(name).get('position')),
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
  const { store, nodeId, drag, dragging, picture, saved, drawn } = await setup()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  expect(drawn('below').y).toBeGreaterThan(500)
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  const before = picture()
  await drag('below', 700, 40)
  store.setNodeVisualization(nodeId('gross'), change)
  await nextTick()
  await drag('below', 700, 80)
  expect(drawn('below').x).toBe(700)
  dragging.cancelDrag()
  await nextTick()
  // It is where the frame, as it is now, lets it be.
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  const { bottom } = store.openFrames.get(nodeId('host'))!.layout
  expect(drawn('below')).toEqual(new Vec2(0, Math.max(500, bottom + 32)))
  store.setNodeVisualization(nodeId('gross'), { visible: false })
  await nextTick()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  expect(picture()).toEqual(before)
})

test('something opened over the draft of a node does not push it, nor save the draft', async () => {
  const { store, nodeId, drag, dragging, drawn, saved } = await setup()
  // `below` is held where the visualization of `beside` is going to be.
  await drag('below', 900, -300)
  store.setNodeVisualization(nodeId('beside'), { visible: true, height: 300 })
  await nextTick()
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  dragging.cancelDrag()
  await nextTick()
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  expect(drawn('below')).toEqual(new Vec2(0, 500))
})

test('dropped, a pushed node forgets its home, and what it pushed goes back', async () => {
  const { store, nodeId, drag, dragging, drawn, saved } = await setup()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  const pushed = drawn('below')
  expect(pushed.y).toBeGreaterThan(500)
  await drag('below', 700, 0)
  dragging.finishDrag()
  expect(saved('below')).toMatchObject({ x: 700, y: pushed.y })
  store.setNodeVisualization(nodeId('gross'), { visible: false })
  await nextTick()
  expect(drawn('below')).toEqual(new Vec2(700, pushed.y))
})

test('the dragged nodes snap to the others, not to one another', async () => {
  const { store, drag, drawn } = await setup()
  for (const [id, { position }] of store.db.nodeIdToNode.entries())
    if (position.isFinite()) store.nodeRects.set(id, new Rect(position, new Vec2(160, 32)))
    else store.nodeRects.set(id, new Rect(new Vec2(-5000, -5000), new Vec2(160, 32)))
  await drag('beside', -893, 0)
  await vi.waitFor(() => expect(drawn('beside').x).toBe(0))
})

test('nodes moved with the arrow keys are saved where they are drawn when their selection goes', async () => {
  const { nodeId, dragging, drawn, saved, undo } = await setup()
  dragging.moveByArrows(nodeId('beside'), Vec2.Zero, 'start')
  dragging.moveByArrows(nodeId('beside'), new Vec2(40, 0), 'move')
  await nextTick()
  // Escape, with the key still held.
  dragging.moveByArrows(undefined, new Vec2(70, 0), 'move')
  dragging.moveByArrows(undefined, new Vec2(90, 0), 'stop')
  expect(drawn('beside')).toEqual(new Vec2(940, 100))
  expect(saved('beside')).toEqual({ x: 940, y: 100 })
  expect(undo.undoStack).toHaveLength(1)
  // The next move is one of its own.
  dragging.moveByArrows(nodeId('below'), new Vec2(10, 0), 'start')
  dragging.moveByArrows(nodeId('below'), new Vec2(10, 0), 'stop')
  expect(saved('beside')).toEqual({ x: 940, y: 100 })
  expect(saved('below')).toEqual({ x: 10, y: 500 })
})

test('another method opened while an arrow key is held ends the drag without a trace', async () => {
  const { store, nodeId, module, dragging, drawn, saved, writes } = await setup()
  const method = module.getMethodAst(undefined)
  assert(method.ok)
  dragging.moveByArrows(nodeId('beside'), new Vec2(40, 0), 'start')
  await nextTick()
  const watchContext = { watchEffect: () => Object.assign(() => {}, {}) as never }
  const other = Ast.parseModule('other =\n    1\n').statements().next().value
  assert(other instanceof Ast.FunctionDef)
  store.db.updateNodes(other, watchContext)
  expect(store.db.nodeIdToNode.has(nodeId('beside'))).toBe(false)
  dragging.moveByArrows(undefined, new Vec2(90, 0), 'stop')
  expect(writes()).toBe(0)
  store.db.updateNodes(method.value, { watchEffect })
  expect(saved('beside')).toEqual({ x: 900, y: 100 })
  expect(drawn('beside')).toEqual(new Vec2(900, 100))
})

test('the graph closed during a drag leaves no draft behind, and writes nothing', async () => {
  const { nodeId, drawn, writes } = await setup()
  const view = effectScope()
  const dragging = view.run(() => useNodesDragging())!
  const line = drawn('gross')
  dragging.startOrUpdate(nodeId('beside'), new Vec2(40, 70))
  await nextTick()
  expect(drawn('beside')).toEqual(new Vec2(940, 170))
  view.stop()
  expect(drawn('beside')).toEqual(new Vec2(900, 100))
  const next = effectScope()
  next.run(() => useNodesDragging())!.startOrUpdate(nodeId('gross'), new Vec2(40, 70))
  await nextTick()
  expect(drawn('gross')).not.toEqual(line)
  next.stop()
  await nextTick()
  expect(drawn('gross')).toEqual(line)
  expect(writes()).toBe(0)
})

test.each([
  ['clicked', []],
  [
    'dragged back to its start',
    [
      [700, 40],
      [0, 0],
    ],
  ],
] as const)('a pushed node that is only %s keeps its home', async (_, offsets) => {
  const { store, nodeId, drag, dragging, picture, saved, writes } = await setup()
  store.setNodeVisualization(nodeId('gross'), { visible: true, height: 400 })
  await nextTick()
  const [before, written] = [picture(), writes()]
  await drag('below', 0, 0)
  for (const [x, y] of offsets) await drag('below', x, y)
  dragging.finishDrag()
  await nextTick()
  expect(saved('below')).toEqual({ x: 0, y: 500 })
  expect(picture()).toEqual(before)
  expect(writes()).toBe(written)
})

test('a line of a frame that something else moves leaves the drag, and is drawn there', async () => {
  const { store, nodeId, drag, dragging, fromElsewhere, drawn, saved } = await setup()
  const origin = store.openFrames.get(nodeId('host'))!.layout.contentOrigin
  store.setNodePositions([[nodeId('gross'), origin.add(new Vec2(20, 20))]])
  await nextTick()
  await drag('gross', 40, 70)
  expect(drawn('gross')).toEqual(origin.add(new Vec2(60, 90)))
  const place = { x: 200, y: 30, inFrame: true } as const
  await fromElsewhere((metadata) => metadata.set('position', place), 'gross')
  await drag('gross', 50, 80)
  await nextTick()
  expect(drawn('gross')).toEqual(origin.add(new Vec2(200, 30)))
  dragging.finishDrag()
  expect(saved('gross')).toEqual(place)
})

test('a node that moves into a frame leaves the drag, and so does a line that moves out', async () => {
  const { store, nodeId, drag, dragging, module, saved } = await setup()
  const write = async (code: string) => {
    module.edit((edit) => (edit.root() as Ast.MutableBodyBlock).syncToCode(code))
    await nextTick()
    await nextTick()
  }
  const line = '    beside = prices.take 6\n'
  const inside = CODE.replace(line, '').replace('item->\n', `item->\n    ${line}`)
  const host = nodeId('host')
  await drag('beside', 40, 70)
  await write(inside)
  const node = () => store.db.nodeIdToNode.get(nodeId('beside'))!
  expect(node().frameHost).toBe(host)
  await drag('beside', 50, 80)
  const stacked = () => {
    const { layout, frame } = store.openFrames.get(host)!
    return layout.body[frame.body.findIndex((line) => line.externalId === nodeId('beside'))]!
  }
  expect(node().position).toEqual(stacked())
  expect(stacked().x).toBeLessThan(500)
  dragging.finishDrag()
  expect(saved('beside')).toEqual({ x: 900, y: 100 })
  // And out again, dragged as a line: it is at its saved place in the scene.
  await drag('beside', 40, 70)
  await write(CODE)
  await drag('beside', 50, 80)
  expect(node().frameHost).toBeUndefined()
  expect(node().position).toEqual(new Vec2(900, 100))
  dragging.finishDrag()
  expect(saved('beside')).toEqual({ x: 900, y: 100 })
})

test('the draft of a node goes at once when the node moves into a frame', async () => {
  const { store, nodeId, module } = await setup()
  const id = nodeId('beside')
  store.startNodesDrag([id])
  store.dragNodePositions([[id, new Vec2(940, 170)]])
  const line = '    beside = prices.take 6\n'
  module.edit((edit) =>
    (edit.root() as Ast.MutableBodyBlock).syncToCode(
      CODE.replace(line, '').replace('item->\n', `item->\n    ${line}`),
    ),
  )
  await nextTick()
  const node = store.db.nodeIdToNode.get(id)!
  expect(node.frameHost).toBe(nodeId('host'))
  expect(store.db.placeOf(id)).toEqual(node.position)
  expect(node.position).not.toEqual(new Vec2(940, 170))
})

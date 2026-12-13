import {
  createDisplacement,
  nodeBox,
  type NodeChange,
} from '$/providers/openedProjects/graph/displacement'
import { HOST_VISUALIZATION_GAP } from '$/providers/openedProjects/graph/frameLayout'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { visualizationSize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import type { NodeDisplacementMetadata } from 'ydoc-shared/ast'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

const SHOWN: VisualizationMetadata = {
  identifier: null,
  visible: true,
  width: null,
  height: null,
}

interface Spec {
  id: string
  x: number
  y: number
  w?: number
  h?: number
  vis?: VisualizationMetadata
  frame?: Vec2
  fixed?: boolean
}

function graph(specs: Spec[]) {
  const nodes = new Map(
    specs.map((s) => [
      s.id as NodeId,
      {
        id: s.id as NodeId,
        position: new Vec2(s.x, s.y),
        vis: s.vis,
        frame: s.frame,
        fixed: s.fixed ?? false,
      },
    ]),
  )
  const bare = new Map(specs.map((s) => [s.id as NodeId, new Vec2(s.w ?? 100, s.h ?? 32)]))
  const displaced = new Map<NodeId, NodeDisplacementMetadata>()
  const displacement = createDisplacement({
    nodes: () => nodes.values(),
    bareSize: (id) => bare.get(id),
    readDisplaced: (id) => displaced.get(id),
    write: (id, placement) => {
      nodes.get(id)!.position = placement.position
      if (placement.displaced) displaced.set(id, placement.displaced)
      else displaced.delete(id)
    },
  })
  /** What the store does: lay out, then write the change itself. */
  function change(id: string, update: NodeChange, adds = true) {
    displacement.afterChange(new Map([[id as NodeId, update]]), adds)
    const node = nodes.get(id as NodeId)!
    if ('vis' in update) node.vis = update.vis ?? undefined
    if ('frame' in update) node.frame = update.frame
    if (update.position) node.position = update.position
  }
  const y = (id: string) => nodes.get(id as NodeId)!.position.y
  const x = (id: string) => nodes.get(id as NodeId)!.position.x
  return { nodes, displaced, displacement, change, x, y }
}

test('nodeBox: the visualization sits under the node and may be wider', () => {
  expect(nodeBox(new Vec2(10, 20), new Vec2(100, 32), undefined)).toEqual({
    left: 10,
    top: 20,
    right: 110,
    bottom: 52,
  })
  expect(nodeBox(new Vec2(10, 20), new Vec2(100, 32), SHOWN)).toEqual({
    left: 10,
    top: 20,
    right: 210,
    bottom: 202,
  })
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), { ...SHOWN, visible: false })).toEqual({
    left: 0,
    top: 0,
    right: 100,
    bottom: 32,
  })
})

test('showing a visualization pushes the node below, hiding it puts it back', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  expect(g.y('B')).toBe(202)
  expect(g.displaced.get('B' as NodeId)?.home).toEqual({ x: 0, y: 52 })
  g.change('A', { vis: undefined })
  expect(g.y('B')).toBe(52)
  expect(g.displaced.size).toBe(0)
})

test('widening by the right handle pushes right; by the left handle pushes nothing', () => {
  const start: Spec[] = [
    { id: 'A', x: 0, y: 0, vis: SHOWN },
    { id: 'C', x: 220, y: 40 },
  ]
  const right = graph(start)
  right.change('A', { vis: { ...SHOWN, width: 300 } })
  expect(right.x('C')).toBe(320)

  const left = graph(start)
  left.change('A', {
    vis: { ...SHOWN, width: 300 },
    position: new Vec2(-100, 0),
  })
  expect(left.x('C')).toBe(220)
  expect(left.displaced.size).toBe(0)
})

test('several nodes changing at once are handled top to bottom, whatever the order given', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
    { id: 'C', x: 0, y: 104 },
  ])
  g.displacement.afterChange(
    new Map([
      ['B' as NodeId, { vis: SHOWN }],
      ['A' as NodeId, { vis: SHOWN }],
    ]),
    true,
  )
  expect(g.y('B')).toBe(202)
  expect(g.y('C')).toBe(404)
})

test('a pusher moved by hand releases its nodes and pushes nothing new', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
    { id: 'Q', x: 500, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  g.change('A', { position: new Vec2(500, 0) }, false)
  expect(g.y('B')).toBe(52)
  expect(g.y('Q')).toBe(52)
})

test('a pushed node moved by hand loses its home at the next layout', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  g.change('B', { position: new Vec2(300, 300) }, false)
  expect(g.displaced.size).toBe(0)
  g.change('A', { vis: undefined })
  expect(g.nodes.get('B' as NodeId)!.position).toEqual(new Vec2(300, 300))
})

test('a move by hand forgets the home of every node given, moved or not', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
    { id: 'C', x: 120, y: 52 },
  ])
  g.change('A', { vis: { ...SHOWN, width: 300 } })
  expect(g.y('B')).toBe(202)
  expect(g.y('C')).toBe(202)
  // Tidy up gives B its current place and moves C: both are where the user wants them now.
  g.displacement.afterMove(
    new Map([
      ['B' as NodeId, new Vec2(0, 202)],
      ['C' as NodeId, new Vec2(400, 202)],
    ]),
  )
  expect(g.displaced.size).toBe(0)
  expect(g.y('B')).toBe(202)
  expect(g.x('C')).toBe(400)
  g.change('A', { vis: undefined })
  expect(g.y('B')).toBe(202)
})

test('removing a pusher returns the nodes it pushed', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  g.displacement.afterRemoval(['A' as NodeId])
  expect(g.y('B')).toBe(52)
})

test('a node with no measured size neither moves nor pushes', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0, w: 0, h: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  expect(g.y('B')).toBe(52)
})

test('opening a function frame pushes the node below, closing it puts it back', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
    { id: 'C', x: 400, y: 52 },
  ])
  // The frame's extent is measured from the node's top: the node, its frame and its message.
  g.change('A', { frame: new Vec2(240, 232) })
  expect(g.y('B')).toBe(252)
  expect(g.y('C')).toBe(52)
  g.change('A', { frame: undefined })
  expect(g.y('B')).toBe(52)
  expect(g.displaced.size).toBe(0)
})

test('a host removed with its frame open puts back what the frame pushed', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { frame: new Vec2(240, 232) })
  expect(g.y('B')).toBe(252)
  // Gone (undo, another client): the layout of its frame closing is all that is left to say so.
  g.nodes.delete('A' as NodeId)
  g.displacement.afterChange(new Map([['A' as NodeId, { frame: undefined }]]), true)
  expect(g.y('B')).toBe(52)
  expect(g.displaced.size).toBe(0)
})

test('an open frame is measured from the node top, and widens the box', () => {
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), undefined, new Vec2(240, 132))).toEqual({
    left: 0,
    top: 0,
    right: 240,
    bottom: 132,
  })
})

test("with a frame open, the host's visualization hangs below the frame", () => {
  const vis = { ...SHOWN, width: 300, height: 150 }
  const viz = visualizationSize(300, 150, 100)
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), vis, new Vec2(240, 132))).toEqual({
    left: 0,
    top: 0,
    right: Math.max(240, viz.x),
    bottom: 132 + HOST_VISUALIZATION_GAP + viz.y,
  })
})

test("a host's visualization opening under an open frame pushes the node below the frame", () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 300 },
  ])
  g.change('A', { frame: new Vec2(240, 232) })
  expect(g.y('B')).toBe(300)
  g.change('A', { vis: { ...SHOWN, height: 150 } })
  expect(g.y('B')).toBeGreaterThanOrEqual(232 + HOST_VISUALIZATION_GAP + 150)
  g.change('A', { vis: { ...SHOWN, visible: false } })
  expect(g.y('B')).toBe(300)
})

// An open function frame's lines take clicks: a node over the frame would hide them and take their
// clicks, so the host's box is kept clear when either is moved by hand.

/** Move `id` by hand to (`x`, `y`), as a finished drag does. */
function moveByHand(g: ReturnType<typeof graph>, id: string, x: number, y: number) {
  const placed = g.displacement.afterMove(new Map([[id as NodeId, new Vec2(x, y)]]))
  if (!placed.has(id as NodeId)) g.nodes.get(id as NodeId)!.position = new Vec2(x, y)
}

test('a host with an open frame dragged away and back pushes the nodes it lands on below its box', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0, frame: new Vec2(240, 232) },
    { id: 'B', x: 0, y: 300 },
    { id: 'C', x: 120, y: 372 },
  ])
  g.change('A', { frame: new Vec2(240, 532) })
  expect(g.y('B')).toBe(564)
  // Away: what it pushed returns home.
  moveByHand(g, 'A', 300, 0)
  expect(g.y('B')).toBe(300)
  expect(g.y('C')).toBe(372)
  // Back: the box lands on them. They go below it, as when the frame grew.
  moveByHand(g, 'A', 0, 0)
  expect(g.y('B')).toBe(532 + 32)
  expect(g.y('C')).toBeGreaterThanOrEqual(532 + 32)
  // They keep their homes: the frame closing lets them back.
  g.change('A', { frame: undefined })
  expect(g.y('B')).toBe(300)
  expect(g.y('C')).toBe(372)
  expect(g.displaced.size).toBe(0)
})

test('a node pushed below a moved host pushes what it reaches in turn', () => {
  const g = graph([
    { id: 'A', x: 500, y: 0, frame: new Vec2(240, 232) },
    { id: 'B', x: 0, y: 100 },
    { id: 'C', x: 0, y: 290 },
  ])
  moveByHand(g, 'A', 0, 0)
  expect(g.y('B')).toBe(264)
  // B now reaches C, 26px below where B was: C keeps the gap it had to B.
  expect(g.y('C')).toBeGreaterThanOrEqual(264 + 32)
})

test('a node dropped onto an open frame is pushed below the host’s box, and back when it closes', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0, frame: new Vec2(240, 232) },
    { id: 'N', x: 600, y: 0 },
  ])
  moveByHand(g, 'N', 50, 100)
  expect(g.y('N')).toBe(264)
  expect(g.x('N')).toBe(50)
  g.change('A', { frame: undefined })
  expect(g.nodes.get('N' as NodeId)!.position).toEqual(new Vec2(50, 100))
})

test('without an open frame a node moved by hand still pushes nothing and is not pushed', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0, vis: SHOWN },
    { id: 'N', x: 600, y: 0 },
  ])
  moveByHand(g, 'N', 20, 20)
  expect(g.nodes.get('N' as NodeId)!.position).toEqual(new Vec2(20, 20))
  moveByHand(g, 'A', 10, 10)
  expect(g.nodes.get('N' as NodeId)!.position).toEqual(new Vec2(20, 20))
})

test('a pushed node given unmoved with its moved pusher stays where it was given, with no home', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  const pushedTo = g.y('B')
  expect(pushedTo).toBeGreaterThan(52)
  // Tidy up: A moved further down, B given where it is now.
  const placed = g.displacement.afterMove(
    new Map([
      ['A' as NodeId, new Vec2(0, 40)],
      ['B' as NodeId, new Vec2(0, pushedTo)],
    ]),
  )
  for (const [id, x, y] of [
    ['A', 0, 40],
    ['B', 0, pushedTo],
  ] as const)
    if (!placed.has(id as NodeId)) g.nodes.get(id as NodeId)!.position = new Vec2(x, y)
  expect(g.y('B')).toBe(pushedTo)
  expect(g.displaced.size).toBe(0)
})

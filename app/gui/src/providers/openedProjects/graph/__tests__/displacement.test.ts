import { createDisplacement, type NodeChange } from '$/providers/openedProjects/graph/displacement'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { nodeBox } from '$/providers/openedProjects/graph/nodeBox'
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
    displacement.layOut({ changed: new Map([[id as NodeId, update]]), pushes: adds })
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
  g.displacement.layOut({
    changed: new Map([
      ['B' as NodeId, { vis: SHOWN }],
      ['A' as NodeId, { vis: SHOWN }],
    ]),
  })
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
  g.displacement.layOut({
    moved: new Map([
      ['B' as NodeId, new Vec2(0, 202)],
      ['C' as NodeId, new Vec2(400, 202)],
    ]),
  })
  expect(g.displaced.size).toBe(0)
  expect(g.y('B')).toBe(202)
  expect(g.x('C')).toBe(400)
  g.change('A', { vis: undefined })
  expect(g.y('B')).toBe(202)
})

test('a moved pusher and a pushed node given with it leave the others alone (#742)', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
    { id: 'D', x: 0, y: 280 },
  ])
  g.change('A', { vis: SHOWN })
  expect(g.y('B')).toBe(202)
  expect(g.y('D')).toBe(280)
  // Align gives both, and moves only `A`: below its new place `B` would be pushed onto `D`.
  g.displacement.layOut({
    moved: new Map([
      ['A' as NodeId, new Vec2(0, 100)],
      ['B' as NodeId, new Vec2(0, 202)],
    ]),
  })
  expect(g.y('B')).toBe(202)
  expect(g.y('D')).toBe(280)
  expect(g.displaced.size).toBe(0)
})

test('a pushed node given at its place keeps those that it pushes, and lets them go home', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 100 },
    { id: 'C', x: 150, y: 100 },
  ])
  g.change('A', { vis: SHOWN })
  g.change('B', { vis: SHOWN })
  const [x, y] = [g.x('C'), g.y('C')]
  expect([x, y]).not.toEqual([150, 100])
  // Align left: both are in line already.
  g.displacement.layOut({
    moved: new Map([
      ['A' as NodeId, new Vec2(0, 0)],
      ['B' as NodeId, new Vec2(0, g.y('B'))],
    ]),
  })
  expect([g.x('C'), g.y('C')]).toEqual([x, y])
  g.change('B', { vis: undefined })
  g.change('A', { vis: undefined })
  expect([g.x('C'), g.y('C')]).toEqual([150, 100])
})

test('one edit removes a pusher, moves one node and opens another', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
    { id: 'C', x: 400, y: 0 },
    { id: 'E', x: 400, y: 52 },
    { id: 'M', x: 800, y: 0 },
  ])
  g.change('A', { vis: SHOWN })
  g.displacement.layOut({
    removed: new Set(['A' as NodeId]),
    changed: new Map([['C' as NodeId, { vis: SHOWN }]]),
    moved: new Map([['M' as NodeId, new Vec2(800, 300)]]),
  })
  expect(g.y('B')).toBe(52)
  expect(g.y('E')).toBe(202)
})

test('removing a pusher returns the nodes it pushed', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 52 },
  ])
  g.change('A', { vis: SHOWN })
  g.displacement.layOut({ removed: new Set(['A' as NodeId]) })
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
  g.displacement.layOut({ changed: new Map([['A' as NodeId, { frame: undefined }]]) })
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

test("with a frame open, the host's visualization is attached under the frame, at least as wide", () => {
  const vis = { ...SHOWN, width: 300, height: 150 }
  const viz = visualizationSize(300, 150, 100)
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), vis, new Vec2(240, 132))).toEqual({
    left: 0,
    top: 0,
    right: Math.max(240, viz.x),
    bottom: 132 + viz.y,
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
  expect(g.y('B')).toBeGreaterThanOrEqual(232 + 150)
  g.change('A', { vis: { ...SHOWN, visible: false } })
  expect(g.y('B')).toBe(300)
})

// A node moved by hand ends exactly where it was given, whatever the layout of the nodes around it
// does.

/** Move every node of `moves` by hand, writing as the store does. */
function moveAllByHand(g: ReturnType<typeof graph>, moves: Record<string, [number, number]>) {
  const positions = new Map(
    Object.entries(moves).map(([id, [x, y]]) => [id as NodeId, new Vec2(x, y)] as const),
  )
  g.displacement.layOut({ moved: positions })
  for (const [id, position] of positions) g.nodes.get(id)!.position = position
}

test('Align with no frame open: a node given a position is not pushed off it by a push chain', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'C', x: 0, y: 60 },
    { id: 'B', x: 0, y: 350 },
  ])
  g.change('A', { vis: SHOWN })
  expect(g.y('C')).toBeGreaterThan(202)
  // Align Bottom of A and B: A moves down to B's bottom, its visualization pushes C, and C's push
  // reaches B. B is where Align put it all the same.
  moveAllByHand(g, { A: [0, 350], B: [0, 350] })
  expect(g.nodes.get('B' as NodeId)!.position).toEqual(new Vec2(0, 350))
  expect(g.nodes.get('A' as NodeId)!.position).toEqual(new Vec2(0, 350))
  expect(g.displaced.has('B' as NodeId)).toBe(false)
  expect(g.displaced.has('A' as NodeId)).toBe(false)
})

test('a drag with no frame open: a dragged node is not pushed off where it was dropped', () => {
  const g = graph([
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 120, y: 0 },
    { id: 'C', x: 250, y: 40 },
  ])
  g.change('A', { vis: SHOWN })
  expect(g.x('B')).toBeGreaterThan(210)
  expect(g.x('C')).toBe(250)
  // Drag A and C up-right together: A pushes B further right, and B's push reaches C.
  moveAllByHand(g, { A: [40, -20], C: [300, 20] })
  expect(g.nodes.get('C' as NodeId)!.position).toEqual(new Vec2(300, 20))
  expect(g.displaced.has('C' as NodeId)).toBe(false)
})

/**
 * @file The named cases of `layoutEdit` (step 2 of
 * `docs/superpowers/plans/2026-12-30-pushed-nodes-are-derived.md`) made on the graph store, as the
 * user makes them: what is drawn after each step, and after undoing and redoing them all.
 */
import {
  HOMES_NODES,
  setupHomes,
  type HomesNode,
  type Positions,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { Vec2 } from '@/util/data/vec2'
import { expect, onTestFinished, test } from 'vitest'

type Place = readonly [x: number, y: number]
/** What is done, and where nodes are drawn then. */
interface Step {
  open?: HomesNode[]
  close?: HomesNode[]
  move?: Partial<Record<HomesNode, Place>>
  /** The height of a visualization that is open. */
  height?: Partial<Record<HomesNode, number>>
  drawn: Partial<Record<HomesNode, Place>>
}
interface Case {
  /** The width of a node on one line, and with its visualization, which makes it 182 px high. */
  widths?: [number, number]
  homes: Partial<Record<HomesNode, Place>>
  steps: Step[]
}

const column = (...ys: number[]) =>
  Object.fromEntries(ys.map((y, i) => [HOMES_NODES[i]!, [0, y] as const]))

/** The nodes are `a`, `b`, `c`, `n` and `m`, in this order down a column. */
const CASES: Record<string, Case> = {
  'the followers of a nudged node stay, and go back with it': {
    homes: column(0, 70, 140, 210, 280),
    steps: [
      { open: ['a'], drawn: { b: [0, 214], c: [0, 278], n: [0, 342], m: [0, 406] } },
      { move: { b: [6, 214] }, drawn: { b: [6, 214], c: [0, 278], n: [0, 342], m: [0, 406] } },
      { close: ['a'], drawn: { b: [6, 214], c: [0, 278], n: [0, 342], m: [0, 406] } },
      { move: { b: [0, 70] }, drawn: column(0, 70, 140, 210, 280) },
    ],
  },
  'a pushed node moved up a little takes its followers along': {
    homes: column(0, 74, 150, 226),
    steps: [
      { open: ['a'], drawn: { b: [0, 214] } },
      { move: { b: [0, 194] }, drawn: { b: [0, 194], c: [0, 278], n: [0, 342] } },
    ],
  },
  'what was put under one open node makes way for another': {
    homes: { a: [0, 0], b: [0, 100], c: [900, 0] },
    steps: [
      { open: ['b'], drawn: {} },
      { move: { c: [0, 150] }, drawn: { c: [0, 150] } },
      { close: ['b'], drawn: { c: [0, 150] } },
      { open: ['a'], drawn: { b: [0, 214], c: [0, 264] } },
    ],
  },
  'a node put free of all stays there': {
    widths: [150, 300],
    homes: column(0, 70, 140),
    steps: [
      { open: ['a', 'c'], drawn: {} },
      { move: { b: [6, 214] }, drawn: { b: [6, 214] } },
      { close: ['a'], drawn: {} },
      { move: { b: [200, 150] }, drawn: { b: [200, 150] } },
    ],
  },
  'a pusher on the left, moved by a little': {
    widths: [150, 300],
    homes: { a: [0, 0], b: [200, 0] },
    steps: [
      { open: ['a'], drawn: { b: [332, 0] } },
      { move: { a: [49, 0] }, drawn: { b: [350, 0] } },
    ],
  },
  'and by a little more': {
    widths: [150, 300],
    homes: { a: [0, 0], b: [200, 0] },
    steps: [
      { open: ['a'], drawn: {} },
      { move: { a: [51, 0] }, drawn: { b: [383, 0] } },
    ],
  },
  'a pusher that grew, moved past the node it pushes': {
    homes: { a: [0, 0], b: [900, 0] },
    steps: [
      { open: ['a'], drawn: {} },
      { move: { b: [0, 192] }, drawn: { b: [0, 192] } },
      { height: { a: 190 }, drawn: { b: [0, 232] } },
      { move: { a: [0, 300] }, drawn: { a: [0, 300], b: [0, 192] } },
    ],
  },
  'a pusher moved away (#1000)': {
    homes: column(0, 70, 140),
    steps: [
      { open: ['a'], drawn: { b: [0, 214], c: [0, 278] } },
      { move: { a: [400, 0] }, drawn: { b: [0, 70], c: [0, 140] } },
    ],
  },
  'a pusher moved down, but not past': {
    homes: column(0, 70, 140),
    steps: [
      { open: ['a'], drawn: {} },
      { move: { a: [0, 100] }, drawn: { b: [0, 314], c: [0, 378] } },
    ],
  },
  'a node put where it is': {
    homes: column(0, 70),
    steps: [
      { open: ['a'], drawn: { b: [0, 214] } },
      { move: { b: [0, 214] }, drawn: {} },
    ],
  },
}

test.each(Object.entries(CASES))('%s', async (_, { widths = [100, 200], homes, steps }) => {
  const positions: Positions = Object.fromEntries(
    Object.entries(homes).map(([name, [x, y]]) => [name, { x, y, home: true }]),
  )
  const ctx = setupHomes(positions)
  onTestFinished(() => ctx.scope.stop())
  const [bare, width] = widths
  for (const name of HOMES_NODES) ctx.store.nodeBareSizes.set(ctx.nodeId(name), new Vec2(bare, 32))
  await ctx.settle()
  const show = (name: HomesNode, visible: boolean, height = 150) =>
    ctx.step(() => ctx.store.setNodeVisualization(ctx.nodeId(name), { visible, width, height }))
  const states = [{ saved: ctx.saved(), picture: ctx.picture() }]
  for (const [i, { open = [], close = [], move, height = {}, drawn }] of steps.entries()) {
    const record = () => {
      const state = { saved: ctx.saved(), picture: ctx.picture() }
      if (ctx.undo.undoStack.length === states.length) states.push(state)
    }
    for (const name of open) {
      await show(name, true)
      record()
    }
    for (const name of close) {
      await show(name, false)
      record()
    }
    for (const [name, to] of Object.entries(height)) {
      await show(name as HomesNode, true, to)
      record()
    }
    if (move) {
      const moves = Object.entries(move).map(([name, [x, y]]) => [name, new Vec2(x, y)])
      await ctx.move(Object.fromEntries(moves))
      record()
    }
    for (const [name, [x, y]] of Object.entries(drawn))
      expect(ctx.drawn(name as HomesNode), `${name} after step ${i + 1}`).toEqual(new Vec2(x, y))
  }
  expect(ctx.undo.undoStack).toHaveLength(states.length - 1)
  const state = () => ({ saved: ctx.saved(), picture: ctx.picture() })
  for (const before of states.slice(0, -1).reverse()) {
    await ctx.undoStep()
    expect(state()).toEqual(before)
  }
  for (const after of states.slice(1)) {
    await ctx.redoStep()
    expect(state()).toEqual(after)
  }
})

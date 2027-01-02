/**
 * @file A node that is taller than a row with nothing open on it (a table being typed in, a text of
 * several lines) moves what it would hide, and nothing else.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesCtx,
  type Positions,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { SHRINK_SETTLE_MS } from '$/providers/openedProjects/graph/nodePlaces'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const home = (x: number, y: number) => ({ x, y, home: true as const })
/** `b`, which is going to be tall, with `n` under its row; `m` clear of both even then. */
const COLUMN = {
  a: home(3000, 0),
  b: home(0, 100),
  n: home(0, 170),
  m: home(0, 300),
  c: home(5000, 0),
}
const TALL = new Vec2(ROW.x, 158)
/** 8 px below `b` when it is tall. */
const CLEARED = 100 + TALL.y + 8

/** What `GraphNode` measures, for `b`. */
async function grow(ctx: HomesCtx, size: Vec2) {
  ctx.store.nodeBareSizes.set(ctx.nodeId('b'), size)
  await ctx.settle()
}
async function setup(positions: Positions) {
  const ctx = setupHomes(positions)
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  return ctx
}
const homes = (ctx: HomesCtx) =>
  Object.fromEntries(
    HOMES_NODES.map((name) => {
      const { x, y } = ctx.metadata(name)!.get('position')!
      return [name, { x, y }]
    }),
  )

describe('a node that grows by what it shows', () => {
  test('moves the node it would hide, saves nothing, and lets it go when it is low again', async () => {
    const ctx = await setup(COLUMN)
    const saved = homes(ctx)
    await grow(ctx, TALL)
    expect(ctx.drawn('n').y).toBe(CLEARED)
    expect(ctx.drawn('m').y).toBe(300)
    expect(homes(ctx)).toEqual(saved)
    expect(ctx.strayWrites).toEqual([])
    expect(ctx.undo.undoStack).toHaveLength(0)
    await grow(ctx, ROW)
    await vi.advanceTimersByTimeAsync(SHRINK_SETTLE_MS + 1)
    await ctx.settle()
    expect(ctx.drawn('n').y).toBe(170)
  })

  test('is not moved into by a node it was put on, which stays there when it is saved', async () => {
    const ctx = await setup({ ...COLUMN, n: home(3000, 400) })
    await grow(ctx, TALL)
    await ctx.move({ n: new Vec2(20, 160) })
    expect(ctx.drawn('n')).toEqual(new Vec2(20, 160))
    // An edit elsewhere does not forget that the user put it there.
    await ctx.move({ c: new Vec2(5000, 40) })
    expect(ctx.drawn('n')).toEqual(new Vec2(20, 160))
    await ctx.undoStep()
    await ctx.undoStep()
    expect(ctx.drawn('n')).toEqual(new Vec2(3000, 400))
  })

  test('a moved node is released when the tall one is moved away, and undo covers it again', async () => {
    const ctx = await setup(COLUMN)
    await grow(ctx, TALL)
    await ctx.move({ b: new Vec2(1000, 100) })
    expect(ctx.drawn('n').y).toBe(170)
    await ctx.undoStep()
    expect(ctx.drawn('n').y).toBe(CLEARED)
    await ctx.redoStep()
    expect(ctx.drawn('n').y).toBe(170)
    expect(ctx.strayWrites).toEqual([])
  })
})

describe('a project in which a tall node hides another', () => {
  test('opens with that one below it, and saves no place', async () => {
    const first = await setup(COLUMN)
    const again = setupHomes({}, { from: first.module.doc })
    onTestFinished(() => again.scope.stop())
    again.store.nodeBareSizes.set(again.nodeId('b'), TALL)
    await again.settle()
    expect(again.drawn('n').y).toBe(CLEARED)
    expect(homes(again)).toEqual(homes(first))
    expect(again.strayWrites).toEqual([])
  })

  test('also when it was saved with the places where nodes were drawn', async () => {
    const places = Object.fromEntries(
      Object.entries(COLUMN).map(([name, { x, y }]) => [name, { x, y }]),
    )
    const ctx = await setup(places)
    await grow(ctx, TALL)
    expect(ctx.drawn('n').y).toBe(CLEARED)
    expect(homes(ctx)).toEqual(places)
    // The first edit gives the nodes their homes: the places that were saved, not those drawn.
    await ctx.move({ c: new Vec2(5000, 40) })
    expect(ctx.metadata('n')?.get('position')).toMatchObject({ x: 0, y: 170, home: true })
    expect(ctx.drawn('n').y).toBe(CLEARED)
  })
})

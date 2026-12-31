/**
 * @file Nodes with their arguments in rows, with saved positions as homes: which of the two sizes counts
 * for what, what is written, and when. Undo and redo are in `argumentRowsUndo.test.ts` and, with
 * frames, in the random sessions of `homesUndo.test.ts`.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesCtx,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { nextTick } from 'vue'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const home = (x: number, y: number) => ({ x, y, home: true as const })
/** `b` is what opens into rows, with `n` below it. */
const COLUMN = { b: home(0, 0), n: home(0, 70) }

async function setup(...args: Parameters<typeof setupHomes>) {
  const ctx = setupHomes(...args)
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  return ctx
}
const position = (ctx: HomesCtx, name: 'b' | 'n' | 'm') => ctx.metadata(name)!.get('position')

test('rows push what is below; no push is written; on one line again, all is back at once', async () => {
  const ctx = await setup(COLUMN)
  await ctx.rows(true)
  expect(ctx.drawn('n')).toEqual(new Vec2(0, 120 + 32))
  expect(position(ctx, 'n')).toEqual(home(0, 70))
  // Before it is measured on one line, and with no pause.
  await ctx.rows(false, false)
  expect(ctx.drawn('n')).toEqual(new Vec2(0, 70))
  // Its size on one line is not known yet, so none is saved.
  expect(ctx.store.sizesToCache).toBeUndefined()
  expect(ctx.undo.undoStack).toHaveLength(2)
  expect(ctx.strayWrites).toEqual([])
})

test('the picture is there when an edit returns', async () => {
  const ctx = await setup(COLUMN)
  await ctx.rows(true)
  ctx.store.setArgumentRows([ctx.nodeId('b')], false)
  expect(ctx.drawn('n').y).toBe(70)
  ctx.store.setArgumentRows([ctx.nodeId('b')], true)
  expect(ctx.drawn('n').y).toBe(152)
})

test('a frame closes onto the rows of its node', async () => {
  const ctx = await setup({ a: home(0, 0), n: home(0, 70) })
  const { store } = ctx
  const a = ctx.nodeId('a')
  store.nodeShowsArguments.add(a)
  const draw = async (inRows: boolean) => {
    store.nodeMeasuredInRows.set(a, inRows)
    store.nodeBareSizes.set(a, inRows ? new Vec2(200, 120) : ROW)
    await ctx.settle()
  }
  await ctx.step(() => store.setArgumentRows([a], true))
  await draw(true)
  expect(ctx.drawn('n').y).toBe(152)
  await ctx.toggle('a', true)
  await draw(false)
  expect(ctx.drawn('n').y).toBeGreaterThan(152)
  await ctx.move({ m: new Vec2(30, 60) })
  await ctx.toggle('a', false)
  await draw(true)
  // `n` has only to clear the rows: `m`, where it was at home, is not in its way.
  expect(ctx.drawn('n').y).toBe(152)
  expect(position(ctx, 'n')).toEqual(home(0, 70))
})

test('the first line says where a node is pushed, not the rows', async () => {
  // Right of the line, with its top in the height of the rows.
  const ctx = await setup({ ...COLUMN, m: home(ROW.x + 30, 20) })
  ctx.rowsSize.b = new Vec2(400, 120)
  await ctx.rows(true)
  expect(ctx.drawn('m')).toEqual(new Vec2(400 + 30, 20))
  expect(ctx.drawn('n')).toEqual(new Vec2(0, 152))
  // Narrower than the line, the rows push it no more.
  ctx.rowsSize.b = new Vec2(100, 120)
  await ctx.settle()
  await vi.advanceTimersByTimeAsync(501)
  expect(ctx.drawn('m')).toEqual(new Vec2(ROW.x + 30, 20))
})

test('a visualization hangs under the rows', async () => {
  const ctx = await setup(COLUMN)
  await ctx.show('b', true)
  expect(ctx.drawn('n').y).toBe(32 + 200 + 32)
  await ctx.rows(true)
  expect(ctx.drawn('n').y).toBe(120 + 200 + 32)
  await ctx.show('b', false)
  expect(ctx.drawn('n').y).toBe(152)
})

test('rows that come back are as they were, before they are measured', async () => {
  const ctx = await setup(COLUMN)
  await ctx.rows(true)
  await ctx.rows(false)
  await ctx.undoStep(false)
  expect(ctx.drawn('n').y).toBe(152)
  ctx.rowsSize.b = new Vec2(200, 88)
  await ctx.settle()
  expect(ctx.drawn('n').y).toBe(88 + 32)
})

test('a nested call put on one line lets go at once, also by undo and redo', async () => {
  const ctx = await setup(COLUMN)
  await ctx.rows(true)
  const { id } = ctx.node('b')!.innerExpr
  const nested = async (open: boolean, act: () => unknown) => {
    await act()
    ctx.rowsSize.b = new Vec2(200, open ? 176 : 120)
    await ctx.settle()
    expect(ctx.drawn('n').y).toBe((open ? 176 : 120) + 32)
    await vi.advanceTimersByTimeAsync(2000)
  }
  const set = (open: boolean) => () =>
    ctx.step(() => ctx.store.setCallRows(ctx.nodeId('b'), id, open), false)
  await nested(true, set(true))
  await nested(false, set(false))
  await nested(true, () => ctx.undoStep(false))
  await nested(false, () => ctx.undoStep(false))
  await nested(true, () => ctx.redoStep(false))
})

test('a node that would come back onto another stays, when the rows close', async () => {
  const ctx = await setup(COLUMN)
  await ctx.rows(true)
  await ctx.move({ m: new Vec2(30, 60) })
  await ctx.rows(false)
  expect(ctx.drawn('m')).toEqual(new Vec2(30, 60))
  expect(Math.abs(ctx.drawn('n').y - 60)).toBeGreaterThanOrEqual(32)
  expect(position(ctx, 'n')!.earlier).toEqual({ x: 0, y: 70 })
})

test('opening rows is the first edit of a method saved with places', async () => {
  const today = await setup({ b: { x: 0, y: 0 }, n: { x: 0, y: 70 } }, { savesHomes: false })
  await today.rows(true)
  await vi.advanceTimersByTimeAsync(700)
  expect(position(today, 'n')!.y).toBe(152)
  const ctx = setupHomes({}, { from: today.module.doc })
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  await vi.advanceTimersByTimeAsync(700)
  expect(ctx.picture()).toEqual(today.picture())
  await ctx.rows(false)
  for (const name of HOMES_NODES) expect(ctx.metadata(name)!.get('position')!.home, name).toBe(true)
  expect(ctx.undo.undoStack).toHaveLength(1)
  expect(ctx.drawn('n').y).toBe(70)
  await ctx.undoStep()
  expect(ctx.picture()).toEqual(today.picture())
})

test('rows of an old method that fill in as the engine answers move nothing; later growth does', async () => {
  const today = await setup({ b: { x: 0, y: 0 }, n: { x: 0, y: 70 } }, { savesHomes: false })
  await today.rows(true)
  await vi.advanceTimersByTimeAsync(700)
  // Nearer than what is open keeps by itself: the rows are 120 px high.
  await today.move({ n: new Vec2(0, 130) })
  const ctx = setupHomes({}, { from: today.module.doc })
  onTestFinished(() => ctx.scope.stop())
  const grow = async (height: number) => {
    ctx.rowsSize.b = new Vec2(200, height)
    await ctx.settle()
    await vi.advanceTimersByTimeAsync(700)
  }
  // While the method has not run, however long that takes.
  await grow(64)
  await vi.advanceTimersByTimeAsync(60_000)
  await grow(108)
  expect(ctx.drawn('n').y).toBe(130)
  ctx.endRun()
  await grow(120)
  expect(ctx.drawn('n').y).toBe(130)
  await vi.advanceTimersByTimeAsync(5000)
  // A later run changes nothing about that.
  ctx.endRun()
  await grow(148)
  expect(ctx.drawn('n').y).toBe(158)
  expect(ctx.saved()).toEqual(today.saved())
})

test('nor do they when the method has run before they are filled in', async () => {
  const today = await setup({ b: { x: 0, y: 0 }, n: { x: 0, y: 70 } }, { savesHomes: false })
  await today.rows(true)
  await vi.advanceTimersByTimeAsync(700)
  // Nearer than what is open keeps by itself: the rows are 120 px high.
  await today.move({ n: new Vec2(0, 130) })
  const ctx = setupHomes({}, { from: today.module.doc })
  onTestFinished(() => ctx.scope.stop())
  ctx.endRun()
  // The project is in a tab that is not shown: its nodes are drawn later.
  await vi.advanceTimersByTimeAsync(10_000)
  for (const height of [64, 92, 120]) {
    ctx.rowsSize.b = new Vec2(200, height)
    await ctx.settle()
    await vi.advanceTimersByTimeAsync(1000)
    expect(ctx.drawn('n').y).toBe(130)
  }
})

test('what the user writes into a node of an old method makes room at once', async () => {
  const today = await setup({ b: { x: 0, y: 0 }, n: { x: 0, y: 70 } }, { savesHomes: false })
  await today.rows(true)
  await vi.advanceTimersByTimeAsync(700)
  const ctx = setupHomes({}, { from: today.module.doc })
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  expect(ctx.drawn('n').y).toBe(152)
  ctx.module.edit((edit) => {
    edit.syncToCode(ctx.module.source.text.replace('take 5', 'take 55'))
    return Ok()
  })
  ctx.rowsSize.b = new Vec2(200, 148)
  await ctx.settle()
  expect(ctx.drawn('n').y).toBe(180)
})

test('the rows are in the first picture, with the line as wide as it was', async () => {
  const before = await setup({ ...COLUMN, m: home(ROW.x + 30, 20) })
  await before.rows(true)
  const sizes = before.store.sizesToCache!.get(before.nodeId('b'))!
  expect(sizes).toEqual({
    bareSize: { width: ROW.x, height: 32 },
    openSize: { width: 200, height: 120 },
  })
  before.store.setNodeCachedAppearances(new Map(), before.store.sizesToCache!)
  const ctx = setupHomes({}, { from: before.module.doc })
  onTestFinished(() => ctx.scope.stop())
  for (const name of HOMES_NODES) ctx.store.nodeBareSizes.delete(ctx.nodeId(name))
  await ctx.settle(false)
  expect(ctx.store.areSizesKnown).toBe(false)
  expect(ctx.picture()).toEqual(before.picture())
  // `b` is only ever measured in rows here.
  for (const name of HOMES_NODES)
    if (name !== 'b') ctx.store.nodeBareSizes.set(ctx.nodeId(name), ROW)
  await ctx.settle()
  expect(ctx.store.sizesToCache).toBeDefined()
  expect(ctx.picture()).toEqual(before.picture())
})

test('a node in rows that is selected, and shows more, moves nothing', async () => {
  const ctx = await setup({ ...COLUMN, m: home(ROW.x + 60, 20) })
  await ctx.rows(true)
  const picture = ctx.picture()
  for (const selected of [true, false]) {
    ctx.store.nodeDetailedView.set(ctx.nodeId('b'), selected)
    await nextTick()
    ctx.rowsSize.b = new Vec2(selected ? 260 : 200, 120)
    await ctx.settle()
    await vi.advanceTimersByTimeAsync(700)
    expect(ctx.picture()).toEqual(picture)
  }
})

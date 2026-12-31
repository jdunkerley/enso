/**
 * @file The sizes saved with the option `savesHomes`, for the picture before nodes are measured: when
 * they are written, by whom, and what the first picture makes of them.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesCtx,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { SIZES_SETTLE_MS, useNodeAppearanceCache } from '@/composables/nodeAppearanceCache'
import { Vec2 } from '@/util/data/vec2'
import type { Identifier } from '@/util/qualifiedName'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { nextTick } from 'vue'
import type { Transaction } from 'yjs'
import * as Y from 'yjs'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const home = (x: number, y: number) => ({ x, y, home: true as const })
/** `a` (a host) with `b` below it and `n` below that; `c` (a host) and `m` are far away. */
const COLUMN = {
  a: home(0, 0),
  b: home(0, 100),
  n: home(0, 170),
  c: home(3000, 0),
  m: home(5000, 0),
}
const BARE = { bareSize: { width: ROW.x, height: ROW.y } }

/** With the cache as the graph editor makes it. Nothing has a value: every node is pending. */
function withCache(ctx: HomesCtx) {
  /** The transactions that changed a cached appearance. */
  const writes: unknown[] = []
  ctx.module.doc.on('afterTransaction', ({ origin, changed }: Transaction) => {
    if ([...changed.values()].some((keys) => keys.has('cachedAppearance'))) writes.push(origin)
  })
  ctx.scope.run(() =>
    useNodeAppearanceCache(
      ctx.store as never,
      () => '#123456',
      () => true,
    ),
  )
  onTestFinished(() => ctx.scope.stop())
  const cached = () =>
    Object.fromEntries(
      HOMES_NODES.map((name) => [name, ctx.metadata(name)?.get('cachedAppearance')]).filter(
        ([, cached]) => cached != null,
      ),
    )
  /** The action, and then nothing for long enough that the sizes are saved. */
  const resting =
    <A extends unknown[]>(action: (...args: A) => Promise<unknown>) =>
    async (...args: A) => {
      await action(...args)
      await vi.advanceTimersByTimeAsync(SIZES_SETTLE_MS)
    }
  return {
    ...ctx,
    writes,
    cached,
    rest: resting(ctx.settle),
    step: resting(ctx.step),
    toggle: resting(ctx.toggle),
    show: resting(ctx.show),
    move: resting(ctx.move),
    undoStep: resting(ctx.undoStep),
    redoStep: resting(ctx.redoStep),
    remotely: resting(ctx.remotely),
  }
}
async function setup(...args: Parameters<typeof setupHomes>) {
  const ctx = withCache(setupHomes(...args))
  await ctx.settle()
  return ctx
}
const extentOf = (ctx: HomesCtx, host: 'a' | 'c') => {
  const { x, y } = ctx.store.frameExtent(ctx.nodeId(host))!
  return { width: Math.round(x), height: Math.round(y) }
}

describe('what is written', () => {
  test('the sizes of what is open and what is pushed, while it is', async () => {
    const ctx = await setup(COLUMN)
    expect(ctx.cached()).toEqual({})
    await ctx.toggle('a', true)
    expect(ctx.cached()).toEqual({ a: { ...BARE, openSize: extentOf(ctx, 'a') }, b: BARE, n: BARE })
    await ctx.move({ n: new Vec2(900, 0) })
    expect(Object.keys(ctx.cached())).toEqual(['a', 'b'])
    await ctx.toggle('a', false)
    expect(ctx.cached()).toEqual({})
    expect(ctx.writes.every((origin) => origin === 'local:derivedMetadata')).toBe(true)
  })

  test('colours and icons stay when a size comes and goes', async () => {
    const ctx = await setup(COLUMN)
    const look = { color: '#4a7fb0', icon: 'table' }
    await ctx.remotely('b', (metadata) => metadata.set('cachedAppearance', look))
    await ctx.toggle('a', true)
    expect(ctx.cached().b).toEqual({ ...look, ...BARE })
    await ctx.toggle('a', false)
    expect(ctx.cached()).toEqual({ b: look })
  })

  test('a session of opening and closing: one write for each', async () => {
    const ctx = await setup(COLUMN)
    for (let i = 0; i < 5; i++) {
      await ctx.toggle('a', true)
      await ctx.toggle('a', false)
    }
    expect(ctx.writes).toHaveLength(10)
    await ctx.show('b', true)
    await ctx.show('b', false)
    expect(ctx.writes).toHaveLength(12)
    // Moving nodes that are not pushed, and an undo and redo of nothing open, write none.
    await ctx.move({ m: new Vec2(5000, 300) })
    await ctx.undoStep()
    await ctx.redoStep()
    expect(ctx.writes).toHaveLength(12)
  })

  test('a frame that grows is written once for each size, and one that shrinks when that counts', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    // It grows on the way: only where it ends is saved.
    for (const height of [80, 150, 232]) {
      ctx.bodySize.a = new Vec2(160, height)
      await ctx.settle()
      await vi.advanceTimersByTimeAsync(SIZES_SETTLE_MS / 2)
    }
    expect(ctx.writes).toHaveLength(1)
    await ctx.rest()
    expect(ctx.writes).toHaveLength(2)
    const grown = ctx.cached()
    ctx.bodySize.a = ROW
    await ctx.settle()
    expect(ctx.cached()).toEqual(grown)
    await vi.advanceTimersByTimeAsync(501)
    await ctx.rest()
    expect(ctx.writes).toHaveLength(3)
    expect(ctx.cached().a?.openSize).toEqual(extentOf(ctx, 'a'))
    expect(ctx.cached().a?.openSize?.height).toBe(grown.a!.openSize!.height - 200)
  })

  test('nothing while the user drags the edge of a frame, and once after', async () => {
    // `c` is pushed only while the frame is dragged larger, and then not by its new size.
    const ctx = await setup({ ...COLUMN, c: home(700, 0) })
    await ctx.toggle('a', true)
    const [{ width, height }, id] = [extentOf(ctx, 'a'), ctx.nodeId('a')]
    const size = (by: number) => ({ width: width + by, height: height + by })
    const before = ctx.writes.length
    for (const by of [100, 200, 700, 100]) {
      ctx.store.setFrameDraftSize(id, size(by))
      await ctx.rest()
      expect(ctx.drawn('c').x > 700).toBe(by === 700)
    }
    expect(ctx.writes).toHaveLength(before)
    await ctx.step(() => {
      ctx.store.setFrameDraftSize(id, undefined)
      ctx.store.setNodeFrameSize(id, size(100))
    })
    expect(ctx.writes).toHaveLength(before + 1)
  })

  test('nothing until all is measured, and nothing in a method saved with places', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true, false)
    expect(ctx.writes).toEqual([])
    await ctx.rest()
    expect(ctx.writes).toHaveLength(1)
    const old = await setup({ a: { x: 0, y: 0 }, b: { x: 0, y: 100 } })
    await old.remotely('a', (metadata) => metadata.set('frame', { open: true }))
    expect(old.writes).toEqual([])
    // Its first edit makes them homes.
    await old.move({ m: new Vec2(3000, 900) })
    expect(Object.keys(old.cached())).toContain('a')
  })

  test('no step of the undo stack, and an undo or redo takes the sizes along', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const opened = ctx.cached()
    expect(ctx.undo.undoStack).toHaveLength(1)
    for (let i = 0; i < 2; i++) {
      await ctx.undoStep()
      expect(ctx.cached()).toEqual({})
      expect(ctx.isOpen('a')).toBe(false)
      await ctx.redoStep()
      expect(ctx.cached()).toEqual(opened)
    }
  })

  test('nothing after the graph is closed', async () => {
    const ctx = setupHomes(COLUMN)
    const { writes } = withCache(ctx)
    await ctx.toggle('a', true)
    ctx.scope.stop()
    await vi.advanceTimersByTimeAsync(5 * SIZES_SETTLE_MS)
    expect(writes).toEqual([])
  })

  test('with the option off, nothing', async () => {
    const ctx = await setup({ a: { x: 0, y: 0 }, b: { x: 0, y: 100 } }, { savesHomes: false })
    await ctx.toggle('a', true)
    await ctx.show('b', true)
    await ctx.toggle('a', false)
    expect(ctx.writes).toEqual([])
    expect(ctx.cached()).toEqual({})
  })
})

test('two clients whose sizes differ by 5 px do not write in turn', async () => {
  const one = await setup(COLUMN)
  const two = withCache(setupHomes({}, { from: one.module.doc }))
  await two.settle()
  two.bodySize.a = ROW.add(new Vec2(5, 5))
  const sync = async () => {
    const [a, b] = [one.module.doc, two.module.doc]
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote')
    await one.rest()
    await two.rest()
  }
  const own = () =>
    [one, two].map(({ writes }) => writes.filter((origin) => origin !== 'remote').length)
  await one.toggle('a', true)
  for (let i = 0; i < 6; i++) await sync()
  expect(own()).toEqual([1, 1])
  expect(two.cached()).toEqual(one.cached())
  // Laid out again for something else, each finds the size of the other saved, and leaves it.
  for (const ctx of [one, two]) {
    await ctx.move({ m: new Vec2(5000, 700) })
    await ctx.move({ m: new Vec2(5000, 0) })
    await sync()
  }
  expect(own()).toEqual([1, 1])
  // The one whose own size changes writes again, and only that one.
  one.bodySize.a = ROW.add(new Vec2(0, 100))
  await one.rest()
  for (let i = 0; i < 6; i++) await sync()
  expect(own()).toEqual([2, 1])
  await two.toggle('a', false)
  for (let i = 0; i < 6; i++) await sync()
  expect(one.cached()).toEqual({})
  expect(two.cached()).toEqual({})
})

describe('the first picture', () => {
  /** Saved with the frame of `a` open, its line 200 px high; then opened, with nothing measured. */
  async function reopened(prepare = async (_: HomesCtx) => {}) {
    const before = await setup(COLUMN)
    before.bodySize.a = new Vec2(160, 200)
    await before.toggle('a', true)
    await prepare(before)
    const ctx = withCache(setupHomes({}, { from: before.module.doc }))
    ctx.bodySize.a = new Vec2(160, 200)
    for (const name of HOMES_NODES) ctx.store.nodeBareSizes.delete(ctx.nodeId(name))
    const measureAll = async () => {
      for (const name of HOMES_NODES) ctx.store.nodeBareSizes.set(ctx.nodeId(name), ROW)
      await ctx.rest()
    }
    return { before, ctx, measureAll }
  }
  const without = (name: 'a' | 'b') => (ctx: HomesCtx) =>
    ctx.remotely(name, (metadata) => metadata.set('cachedAppearance', undefined))

  test('is the last one, before anything is measured, and stays', async () => {
    const { before, ctx, measureAll } = await reopened()
    expect(ctx.writes).toEqual([])
    await ctx.settle(false)
    expect(ctx.picture()).toEqual(before.picture())
    // Measured one by one.
    for (const name of HOMES_NODES) {
      ctx.store.nodeBareSizes.set(ctx.nodeId(name), ROW)
      await ctx.settle(false)
      expect(ctx.picture(), name).toEqual(before.picture())
    }
    await measureAll()
    expect(ctx.picture()).toEqual(before.picture())
    expect(ctx.writes).toEqual([])
  })

  test('with a cache that is out of date, takes the measured size at once', async () => {
    const { ctx, before, measureAll } = await reopened()
    ctx.bodySize.a = ROW
    await ctx.settle(false)
    expect(ctx.drawn('b')).toEqual(before.drawn('b'))
    await measureAll()
    expect(ctx.drawn('b').y).toBe(before.drawn('b').y - 168)
    expect(ctx.writes).toHaveLength(1)
  })

  test('something opened or closed since does not take the old size', async () => {
    const { ctx } = await reopened((ctx) =>
      ctx.remotely('a', (metadata) => metadata.set('frame', { open: false })),
    )
    await ctx.settle(false)
    expect(ctx.drawn('b')).toEqual(new Vec2(0, 100))
  })

  test.each<[string, (ctx: HomesCtx) => Promise<void>, boolean]>([
    ['with the size of the open node', async () => {}, true],
    ['without it', without('a'), false],
    [
      'with its size when it was closed',
      (ctx) => ctx.remotely('a', (metadata) => metadata.set('cachedAppearance', BARE)),
      false,
    ],
  ])('%s: whether every size is known', async (_, prepare, isFull) => {
    const { ctx, measureAll } = await reopened(prepare)
    await ctx.settle(false)
    // `c` and `m` are closed and not pushed: nothing is saved of them, so they are measured first.
    expect(ctx.store.areSizesKnown).toBe(false)
    for (const name of ['c', 'm'] as const) ctx.store.nodeBareSizes.set(ctx.nodeId(name), ROW)
    await nextTick()
    expect(ctx.store.areSizesKnown).toBe(isFull)
    await measureAll()
    expect(ctx.store.areSizesKnown).toBe(true)
  })

  test('after a change of the method, not before its own nodes are there', async () => {
    const ctx = await setup(COLUMN)
    ctx.module.edit((edit) => {
      edit.syncToCode(`${ctx.module.source.text}
other =
    q = 1
    q
`)
      return Ok()
    })
    await ctx.settle()
    expect(ctx.store.areSizesKnown).toBe(true)
    const top = ctx.executionContext.getStackTop()
    const methodPointer = { ...top.methodPointer, name: 'other' as Identifier }
    ctx.executionContext.getStackTop = () => ({ ...top, methodPointer })
    expect(ctx.store.areSizesKnown).toBe(false)
    await ctx.settle()
    expect(ctx.store.db.getIdentDefiningNode('q')).toBeDefined()
    expect(ctx.store.areSizesKnown).toBe(true)
  })

  test('with the option off every size counts as known', async () => {
    const ctx = setupHomes({}, { savesHomes: false })
    onTestFinished(() => ctx.scope.stop())
    ctx.store.nodeBareSizes.delete(ctx.nodeId('a'))
    expect(ctx.store.areSizesKnown).toBe(true)
  })
})

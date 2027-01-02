/**
 * @file The sizes saved for the picture before nodes are measured: when
 * they are written, by whom, and what the first picture makes of them.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesCtx,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { ARRIVAL_MS } from '$/providers/openedProjects/graph/nodePlaces'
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

  test('nothing of a project that is only opened, however late its nodes grow', async () => {
    const before = await setup(COLUMN)
    await before.toggle('a', true)
    const ctx = withCache(setupHomes({}, { from: before.module.doc }))
    await ctx.rest()
    // Types arrive one after the other, and the last a while after the run.
    for (const width of [200, 500]) {
      ctx.bodySize.a = new Vec2(width, 32)
      await ctx.rest()
    }
    ctx.bodySize.a = ROW
    await ctx.rest()
    expect(ctx.writes).toEqual([])
    ctx.endRun()
    await ctx.rest()
    expect(ctx.writes).toEqual([])
    ctx.bodySize.a = new Vec2(500, 32)
    await ctx.rest()
    expect(ctx.writes).toHaveLength(1)
  })

  test('closed before the run has ended, a node loses its saved size', async () => {
    const before = await setup(COLUMN)
    await before.toggle('a', true)
    const ctx = withCache(setupHomes({}, { from: before.module.doc }))
    await ctx.rest()
    await ctx.toggle('a', false)
    expect(ctx.cached()).toEqual({})
  })

  test('nothing in another method before its own run has ended', async () => {
    const ctx = await setup({ ...COLUMN, b: { ...home(0, 100) } })
    ctx.endRun()
    await ctx.rest()
    expect(ctx.store.canSaveSizes).toBe(true)
    const top = ctx.executionContext.getStackTop()
    ctx.executionContext.getStackTop = () => ({ ...top })
    await ctx.rest()
    expect(ctx.store.canSaveSizes).toBe(false)
    ctx.endRun()
    expect(ctx.store.canSaveSizes).toBe(true)
  })

  test('nothing when only the run of the method that was left has ended', async () => {
    const ctx = await setup(COLUMN)
    ctx.executionContext.isStackSynced = () => false
    ctx.endRun()
    expect(ctx.store.canSaveSizes).toBe(false)
    ctx.executionContext.isStackSynced = () => true
    ctx.endRun()
    expect(ctx.store.canSaveSizes).toBe(true)
  })

  test('a height that the user gives a line of a frame', async () => {
    const before = await setup(COLUMN)
    await before.toggle('a', true)
    const ctx = withCache(setupHomes({}, { from: before.module.doc }))
    await ctx.rest()
    await ctx.step(() => {
      ctx.store.setNodeHeight(ctx.nodeId('aBody'), 120)
      ctx.bodySize.a = new Vec2(ROW.x, 120)
    })
    expect(ctx.store.canSaveSizes).toBe(true)
    expect(ctx.cached().a?.openSize).toEqual(extentOf(ctx, 'a'))
  })

  test.each(['b', 'a', 'aBody'] as const)(
    'nothing when %s is selected and shows more; nothing moves either',
    async (name) => {
      const ctx = await setup({ ...COLUMN, c: home(ROW.x + 340, 0) })
      await ctx.toggle('a', true)
      const [writes, picture, id] = [ctx.writes.length, ctx.picture(), ctx.nodeId(name)]
      const select = async (selected: boolean) => {
        ctx.store.nodeDetailedView.set(id, selected)
        await nextTick()
        const size = selected ? ROW.add(new Vec2(400, 0)) : ROW
        if (name === 'aBody') ctx.bodySize.a = size
        ctx.store.nodeBareSizes.set(id, size)
        await ctx.rest()
      }
      for (const selected of [true, false, true]) {
        await select(selected)
        expect(ctx.picture()).toEqual(picture)
      }
      expect(ctx.writes).toHaveLength(writes)
      // Text that is typed into it counts, selected or not.
      ctx.module.edit((edit) => {
        const text = ctx.module.source.text
        const [from, to] = name === 'b' ? ['take 5', 'take 555'] : ['item * 2', 'item * 222']
        edit.syncToCode(text.replace(from, to))
        return Ok()
      })
      const longer = ROW.add(new Vec2(840, 0))
      if (name === 'aBody') ctx.bodySize.a = longer
      if (name !== 'a') ctx.store.nodeBareSizes.set(id, longer)
      await ctx.rest()
      if (name !== 'a') expect(ctx.writes.length).toBeGreaterThan(writes)
    },
  )

  test('selected and edited at once, a node counts as it is then', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const b = ctx.nodeId('b')
    ctx.module.edit((edit) => {
      edit.syncToCode(ctx.module.source.text.replace('take 5', 'take 555555'))
      return Ok()
    })
    ctx.store.nodeDetailedView.set(b, true)
    await nextTick()
    ctx.store.nodeBareSizes.set(b, ROW.add(new Vec2(60, 0)))
    await ctx.rest()
    expect(ctx.cached().b?.bareSize?.width).toBe(ROW.x + 60)
  })

  test('a node measured while it is selected is saved as it is when it no longer is', async () => {
    const ctx = await setup(COLUMN)
    const b = ctx.nodeId('b')
    ctx.store.nodeBareSizes.delete(b)
    await nextTick()
    ctx.store.nodeDetailedView.set(b, true)
    ctx.store.nodeBareSizes.set(b, ROW.add(new Vec2(90, 0)))
    await ctx.toggle('a', true)
    ctx.store.nodeDetailedView.set(b, false)
    await nextTick()
    ctx.store.nodeBareSizes.set(b, ROW)
    await ctx.rest()
    await ctx.rest()
    expect(ctx.cached().b).toEqual(BARE)
  })

  test('a visualization needs no size of its own', async () => {
    const ctx = await setup(COLUMN)
    await ctx.show('a', true)
    expect(ctx.cached()).toEqual({ a: BARE, b: BARE, n: BARE })
  })

  test('a size that is written lays nothing out again', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const sizes = ctx.store.sizesToCache
    await ctx.remotely('b', (metadata) => metadata.set('cachedAppearance', { color: '#4a7fb0' }))
    expect(ctx.store.sizesToCache).toBe(sizes)
  })

  test('nothing after the graph is closed', async () => {
    const ctx = setupHomes(COLUMN)
    const { writes } = withCache(ctx)
    await ctx.toggle('a', true)
    ctx.scope.stop()
    await vi.advanceTimersByTimeAsync(5 * SIZES_SETTLE_MS)
    expect(writes).toEqual([])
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
  two.endRun()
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

  test('with a cache that is out of date, takes the measured size once the nodes have arrived', async () => {
    const { ctx, before, measureAll } = await reopened()
    ctx.bodySize.a = ROW
    ctx.endRun()
    await ctx.settle(false)
    expect(ctx.drawn('b')).toEqual(before.drawn('b'))
    // It may grow again as the engine answers. When that is over, its size counts.
    await measureAll()
    await vi.advanceTimersByTimeAsync(ARRIVAL_MS)
    await ctx.rest()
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

  test('nothing open: known before anything is measured', async () => {
    const before = await setup(COLUMN)
    const ctx = withCache(setupHomes({}, { from: before.module.doc }))
    for (const name of HOMES_NODES) ctx.store.nodeBareSizes.delete(ctx.nodeId(name))
    await ctx.settle(false)
    expect(ctx.store.areSizesKnown).toBe(true)
    await ctx.remotely('b', (metadata) =>
      metadata.set('visualization', {
        identifier: null,
        visible: true,
        width: null,
        height: 200,
      } as never),
    )
    expect(ctx.store.areSizesKnown).toBe(false)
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
})

describe('a node that is given a height', () => {
  /** What the handle does, and what `GraphNode` measures then. */
  const setHeight = (ctx: HomesCtx, height: number) =>
    ctx.step(() => {
      ctx.store.setNodeHeight(ctx.nodeId('b'), height)
      ctx.store.nodeBareSizes.set(ctx.nodeId('b'), new Vec2(ROW.x, height))
    })

  test('pushes what it would cover, until it is made low again, and that undoes', async () => {
    const ctx = setupHomes(COLUMN)
    onTestFinished(() => ctx.scope.stop())
    await ctx.settle()
    await setHeight(ctx, 150.4)
    expect(ctx.metadata('b')?.get('position')).toMatchObject({ h: 150 })
    expect(ctx.drawn('n').y).toBe(100 + 150 + 32)
    // Where the user put it is not changed.
    expect(ctx.metadata('n')?.get('position')).toMatchObject({ x: 0, y: 170 })
    await setHeight(ctx, ROW.y)
    expect(ctx.drawn('n').y).toBe(170)
    await setHeight(ctx, 150)
    expect(ctx.drawn('n').y).toBe(282)
    await ctx.undoStep()
    expect(ctx.drawn('n').y).toBe(170)
    await ctx.redoStep()
    expect(ctx.drawn('n').y).toBe(282)
    expect(ctx.strayWrites).toEqual([])
  })

  test('makes the same room when the project is opened again', async () => {
    const ctx = setupHomes(COLUMN)
    onTestFinished(() => ctx.scope.stop())
    await ctx.settle()
    await setHeight(ctx, 150)
    const again = setupHomes({}, { from: ctx.module.doc })
    onTestFinished(() => again.scope.stop())
    again.store.nodeBareSizes.set(again.nodeId('b'), new Vec2(ROW.x, 150))
    await again.settle()
    expect(again.drawn('n').y).toBe(282)
  })

  test('has the room of its rows, not of its height, while its arguments are in rows', async () => {
    const ctx = setupHomes(COLUMN)
    onTestFinished(() => ctx.scope.stop())
    await ctx.settle()
    await setHeight(ctx, 250)
    await ctx.rows(true)
    expect(ctx.drawn('n').y).toBe(100 + ctx.rowsSize.b.y + 32)
    await ctx.rows(false)
    // (Measured by the harness as a node of one line: the height that is saved counts.)
    expect(ctx.drawn('n').y).toBe(100 + 250 + 32)
  })
})

describe('a node that is given a width', () => {
  /** `n` is beside `b`, and `m` is below it, further right than `b` reaches by itself. */
  const BESIDE = { ...COLUMN, n: home(ROW.x + 50, 100), m: home(ROW.x + 50, 170) }
  const setup = async (places: Parameters<typeof setupHomes>[0] = BESIDE) => {
    const ctx = setupHomes(places)
    onTestFinished(() => ctx.scope.stop())
    await ctx.settle()
    return ctx
  }
  /** What `GraphNode` reports once the items are drawn that there is room for. */
  const measured = (ctx: HomesCtx, width: number | undefined, content = width ?? 0) => {
    const id = ctx.nodeId('b')
    if (width == null) ctx.store.nodeFittedWidths.delete(id)
    else ctx.store.nodeFittedWidths.set(id, { given: width, content, line: ROW.x })
    ctx.store.nodeBareSizes.set(id, new Vec2(Math.max(content, width ?? ROW.x), ROW.y))
  }
  const setWidth = (ctx: HomesCtx, width: number | undefined, content?: number) =>
    ctx.step(async () => {
      ctx.store.setNodeWidth(ctx.nodeId('b'), width)
      await nextTick()
      measured(ctx, width, content)
    })
  const places = (ctx: HomesCtx) => [ctx.drawn('n').xy(), ctx.drawn('m').xy()]
  const AT_HOME = [
    { x: ROW.x + 50, y: 100 },
    { x: ROW.x + 50, y: 170 },
  ]
  /** To the right, though `b` lies over the home of `n` now. */
  const pushed = (width: number) => [{ x: width + 32, y: 100 }, AT_HOME[1]]

  test('pushes what is beside it, until it is narrow again, and that undoes', async () => {
    const ctx = await setup()
    await setWidth(ctx, 500.4)
    expect(ctx.metadata('b')?.get('position')).toMatchObject({ w: 500 })
    expect(places(ctx)).toEqual(pushed(500))
    await setWidth(ctx, 400)
    expect(places(ctx)).toEqual(pushed(400))
    await setWidth(ctx, undefined)
    expect(ctx.metadata('b')?.get('position')).not.toHaveProperty('w')
    expect(places(ctx)).toEqual(AT_HOME)
    await ctx.undoStep()
    expect(ctx.node('b')?.width).toBe(400)
    measured(ctx, 400)
    await ctx.settle()
    expect(places(ctx)).toEqual(pushed(400))
    await ctx.redoStep()
    expect(ctx.node('b')?.width).toBeUndefined()
    expect(ctx.strayWrites).toEqual([])
  })

  test('has the room it needs, where that is more than it was given', async () => {
    const ctx = await setup()
    await setWidth(ctx, 400, 430)
    expect(places(ctx)).toEqual(pushed(430))
  })

  test('makes the same room when the project is opened again, before and after it is measured', async () => {
    const ctx = await setup()
    await setWidth(ctx, 400)
    const again = setupHomes({}, { from: ctx.module.doc })
    onTestFinished(() => again.scope.stop())
    await again.settle()
    expect(places(again)).toEqual(pushed(400))
    measured(again, 400)
    await again.settle()
    expect(places(again)).toEqual(pushed(400))
  })

  test('has the room of its rows while its arguments are in rows, and then that of its width', async () => {
    const ctx = await setup()
    await setWidth(ctx, 400)
    await ctx.rows(true)
    expect(ctx.drawn('n').x).toBe(Math.max(ctx.rowsSize.b.x + 32, ROW.x + 50))
    await ctx.rows(false)
    expect(places(ctx)).toEqual(pushed(400))
  })

  test('has its height too', async () => {
    const ctx = await setup()
    await setWidth(ctx, 400)
    await ctx.step(() => ctx.store.setNodeHeight(ctx.nodeId('b'), 90))
    expect(ctx.metadata('b')?.get('position')).toMatchObject({ h: 90, w: 400 })
    // `m` is below it, now that it is wide, and is in its way.
    expect(ctx.drawn('m').y).toBe(100 + 90 + 32)
    await ctx.move({ b: new Vec2(0, 90) })
    expect(ctx.metadata('b')?.get('position')).toMatchObject({ h: 90, w: 400 })
  })
})

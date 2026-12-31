/** @file `useNodePlaces` on plain nodes: which sizes it uses and when, old methods, and edits. */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  SHRINK_SETTLE_MS,
  useNodePlaces,
  type PlacesNode,
} from '$/providers/openedProjects/graph/nodePlaces'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { effectScope, nextTick, shallowReactive } from 'vue'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const ROW = new Vec2(100, 32)
const VIS = { identifier: null, visible: true, width: 200, height: 150 }
const id = (name: string) => name as NodeId

let arriving = false
afterEach(() => void (arriving = false))

function setup(...given: (Partial<PlacesNode> & { id: NodeId })[]) {
  const nodes = shallowReactive(
    new Map(
      given.map((node): [NodeId, PlacesNode] => [
        node.id,
        {
          home: undefined,
          displaced: undefined,
          bare: ROW,
          vis: undefined,
          frame: undefined,
          isMeasured: true,
          fixed: false,
          savedSize: '',
          ...node,
        },
      ]),
    ),
  )
  const places = new Map<NodeId, Vec2>()
  const draw = vi.fn((drawn: ReadonlyMap<NodeId, Vec2>) => {
    for (const [id, place] of drawn) places.set(id, place)
  })
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  const layout = scope.run(() =>
    useNodePlaces(() => nodes.values(), draw, {
      arrivalEnd: () => (arriving ? Infinity : -Infinity),
    }),
  )!
  const update = async (name: string, change: Partial<PlacesNode>) => {
    nodes.set(id(name), { ...nodes.get(id(name))!, ...change })
    await nextTick()
  }
  const at = {
    x: (name: string) => places.get(id(name))?.x,
    y: (name: string) => places.get(id(name))?.y,
  }
  return { ...layout, nodes, draw, update, ...at }
}
const home = (x: number, y: number) => ({ x, y, home: true as const })
const COLUMN = [
  { id: id('a'), home: home(0, 0) },
  { id: id('b'), home: home(0, 70) },
]

test('a change of one size works the picture out once', async () => {
  const { draw, update, y } = setup(...COLUMN)
  expect(draw).toHaveBeenCalledOnce()
  await update('a', { frame: new Vec2(200, 182), savedSize: 'open' })
  expect(draw).toHaveBeenCalledTimes(2)
  expect(y('b')).toBe(214)
})

test('a node measured larger pushes at once; measured smaller, it lets go after a while', async () => {
  const { update, y } = setup({ ...COLUMN[0]!, frame: new Vec2(200, 182) }, COLUMN[1]!)
  await update('a', { frame: new Vec2(200, 282) })
  expect(y('b')).toBe(314)
  await update('a', { frame: new Vec2(300, 132) })
  expect(y('b')).toBe(314)
  await vi.advanceTimersByTimeAsync(SHRINK_SETTLE_MS - 1)
  expect(y('b')).toBe(314)
  await vi.advanceTimersByTimeAsync(1)
  expect(y('b')).toBe(164)
})

test('a smaller size counts after its time, whatever else is measured meanwhile', async () => {
  const { update, y } = setup({ ...COLUMN[0]!, frame: new Vec2(200, 282) }, COLUMN[1]!, {
    id: id('c'),
    home: home(900, 0),
  })
  await update('a', { frame: new Vec2(200, 182) })
  for (let i = 1; i <= 4; i++) {
    expect(y('b')).toBe(314)
    await vi.advanceTimersByTimeAsync(SHRINK_SETTLE_MS / 4)
    await update('c', { bare: new Vec2(100 + i, 32) })
  }
  expect(y('b')).toBe(214)
})

test('a draft size is drawn, and forgotten when the drag ends', async () => {
  const { update, y } = setup({ ...COLUMN[0]!, frame: new Vec2(200, 182) }, COLUMN[1]!)
  await update('a', { draftFrame: new Vec2(200, 382) })
  expect(y('b')).toBe(414)
  await update('a', { draftFrame: new Vec2(200, 132) })
  expect(y('b')).toBe(164)
  await update('a', { draftFrame: undefined })
  expect(y('b')).toBe(214)
})

test('an input node is never pushed', () => {
  const { y } = setup({ ...COLUMN[0]!, vis: VIS }, { ...COLUMN[1]!, fixed: true })
  expect(y('b')).toBe(70)
})

test('what the user made smaller lets go at once', async () => {
  const { update, y } = setup(
    { ...COLUMN[0]!, frame: new Vec2(200, 282), savedSize: '1' },
    COLUMN[1]!,
  )
  await update('a', { frame: new Vec2(200, 182), savedSize: '2' })
  expect(y('b')).toBe(214)
  await update('a', { frame: undefined, savedSize: '3' })
  expect(y('b')).toBe(70)
})

test('a node that is not measured keeps its last size, also when it was away', async () => {
  const { nodes, update, y } = setup({ ...COLUMN[0]!, frame: new Vec2(200, 182) }, COLUMN[1]!)
  await update('a', { bare: undefined, frame: new Vec2(100, 60), isMeasured: false })
  await vi.advanceTimersByTimeAsync(SHRINK_SETTLE_MS)
  expect(y('b')).toBe(214)
  const node = nodes.get(id('a'))!
  nodes.delete(id('a'))
  await nextTick()
  expect(y('b')).toBe(70)
  nodes.set(id('a'), node)
  await nextTick()
  expect(y('b')).toBe(214)
})

test('a node that was never measured is at home and pushes nothing', async () => {
  const { update, y } = setup(
    { ...COLUMN[0]!, vis: VIS, bare: undefined, isMeasured: false },
    COLUMN[1]!,
  )
  expect(y('b')).toBe(70)
  await update('a', { bare: ROW, isMeasured: true })
  expect(y('b')).toBe(214)
})

/** `b` was pushed from 70 by the visualization of `a`. */
const OLD = [
  { id: id('a'), home: { x: 0, y: 0 }, vis: VIS },
  {
    id: id('b'),
    home: { x: 0, y: 214 },
    displaced: { home: { x: 0, y: 70 }, at: { x: 0, y: 214 }, by: [] },
  },
]

test('a method saved with places looks as it was saved, and then follows the sizes', async () => {
  const { update, y, isReady } = setup({ ...OLD[0]!, bare: undefined, isMeasured: false }, OLD[1]!)
  expect(isReady.value).toBe(false)
  expect(y('b')).toBe(214)
  await update('a', { bare: ROW, isMeasured: true })
  expect(isReady.value).toBe(true)
  expect(y('b')).toBe(214)
  // It grows by a measurement: that pushes, and is not taken for the saved picture.
  await update('a', { bare: new Vec2(100, 64) })
  expect(y('b')).toBe(220)
  await update('b', { bare: new Vec2(120, 32) })
  expect(y('b')).toBe(220)
})

test('the first edit of such a method gives every node its home; one without effect gives none', () => {
  const { edit } = setup(...OLD, { id: id('c'), home: { x: 600, y: 0 } })
  expect(edit({ moved: new Map([[id('b'), new Vec2(0, 214)]]) }).size).toBe(0)
  const homes = edit({ moved: new Map([[id('c'), new Vec2(610, 0)]]) })
  expect(Object.fromEntries(homes)).toEqual({
    a: { home: { x: 0, y: 0 }, contacts: [], earlier: undefined },
    b: { home: { x: 0, y: 70 }, contacts: [], earlier: undefined },
    c: { home: { x: 610, y: 0 }, contacts: [], earlier: undefined },
  })
})

test('found while something was measured too large, homes fit the size it is left with', async () => {
  const { update, y } = setup({ ...OLD[0]!, vis: undefined, frame: new Vec2(200, 300) }, OLD[1]!)
  expect(y('b')).toBe(214)
  await update('a', { frame: new Vec2(200, 182) })
  await vi.advanceTimersByTimeAsync(SHRINK_SETTLE_MS)
  expect(y('b')).toBe(214)
  // It grows: `b` is pushed, as from its home at 70.
  await update('a', { frame: new Vec2(200, 232) })
  expect(y('b')).toBe(264)
})

test('a line added, or an old node deleted, while something has grown: nothing jumps back', async () => {
  const { nodes, update, y, edit } = setup(...OLD, {
    id: id('c'),
    home: { x: 600, y: 0 },
  })
  await update('a', { bare: new Vec2(100, 64) })
  expect(y('b')).toBe(220)
  nodes.set(id('typed'), { ...nodes.get(id('c'))!, id: id('typed'), home: undefined })
  await nextTick()
  await update('typed', { home: home(900, 0) })
  expect(y('b')).toBe(220)
  nodes.delete(id('c'))
  await nextTick()
  expect(y('b')).toBe(220)
  const homes = edit({ moved: new Map([[id('typed'), new Vec2(910, 0)]]) })
  expect(homes.get(id('b'))).toMatchObject({ home: { x: 0, y: 70 } })
})

test('a graph that grows into the sizes it was saved with, as the engine answers, stays as it was', async () => {
  arriving = true
  const { update, y } = setup({ ...OLD[0]!, vis: undefined, frame: new Vec2(200, 60) }, OLD[1]!)
  for (const height of [90, 120, 182, 200]) {
    await update('a', { frame: new Vec2(200, height) })
    expect(y('b')).toBe(214)
  }
  // What grows after that pushes, and keeps the gap that was saved.
  arriving = false
  await update('a', { frame: new Vec2(200, 300) })
  expect(y('b')).toBe(314)
})

test('a node with something open that is added while something has grown: nothing jumps back', async () => {
  const { nodes, update, y } = setup(...OLD)
  await update('a', { bare: new Vec2(100, 64) })
  expect(y('b')).toBe(220)
  // Pasted, or from another client.
  nodes.set(id('new'), { ...nodes.get(id('a'))!, id: id('new'), home: home(900, 0), vis: VIS })
  await nextTick()
  expect(y('b')).toBe(220)
  // Nor when it is closed again.
  await update('new', { vis: undefined, savedSize: 'closed' })
  expect(y('b')).toBe(220)
})

test('two clients that measured in another order write homes that draw what each shows', async () => {
  const sizes = [new Vec2(200, 300), new Vec2(200, 120), new Vec2(200, 182), new Vec2(200, 240)]
  for (const order of [
    [0, 1, 2, 3],
    [2, 0, 1, 3],
    [1, 3, 0, 2],
    [3, 2, 1, 0],
  ]) {
    const { update, y, edit } = setup(
      { ...OLD[0]!, vis: undefined, frame: sizes[order[0]!]! },
      OLD[1]!,
      { id: id('c'), home: { x: 20, y: 284 } },
    )
    for (const i of order.slice(1)) {
      await update('a', { frame: sizes[i]! })
      await vi.advanceTimersByTimeAsync(SHRINK_SETTLE_MS)
    }
    const shown = [y('b'), y('c')]
    const homes = edit({
      moved: new Map([[id('a'), new Vec2(0, 0)]]),
      changed: new Map([[id('a'), { vis: VIS }]]),
    })
    // What it saves, opened with the same sizes.
    for (const name of ['a', 'b', 'c'])
      await update(name, {
        home: {
          ...home(0, 0),
          ...homes.get(id(name))!.home,
          contacts: homes.get(id(name))!.contacts as never,
        },
      })
    expect([y('b'), y('c')], `${order}`).toEqual(shown)
  }
})

test('homes found before all was measured are found again after', async () => {
  // `b` was put just below the frame of `a`, which is as high as its line is measured.
  const frame = { frame: new Vec2(200, 100), isMeasured: false }
  const { edit, update, y } = setup(
    { ...COLUMN[0]!, home: { x: 0, y: 0 }, ...frame },
    { id: id('b'), home: { x: 0, y: 190 } },
  )
  // An edit that was undone.
  edit({ moved: new Map([[id('b'), new Vec2(600, 0)]]) })
  await update('a', { frame: new Vec2(200, 182), isMeasured: true })
  expect(y('b')).toBe(190)
})

test('something opened on a node that is not measured is a first edit too', () => {
  const { edit } = setup(
    { ...OLD[0]!, vis: undefined, bare: undefined, isMeasured: false },
    OLD[1]!,
  )
  const homes = edit({ changed: new Map([[id('a'), { vis: VIS }]]) })
  expect([...homes.keys()].sort()).toEqual(['a', 'b'])
  expect(edit({ changed: new Map([[id('a'), { vis: { ...VIS, visible: false } }]]) }).size).toBe(0)
})

test('the left handle moves a pushed node by as much, and keeps its push', () => {
  const { edit } = setup(
    COLUMN[0]!,
    { ...COLUMN[1]!, vis: VIS },
    { id: id('p'), home: home(-300, 60), vis: { ...VIS, width: 350 } },
  )
  // `b` is pushed to the right by `p`, to 82.
  const homes = edit({ changed: new Map([[id('b'), { vis: { ...VIS, width: 220 }, left: 62 }]]) })
  expect(Object.fromEntries(homes)).toEqual({
    b: { home: { x: -20, y: 70 }, contacts: [], earlier: undefined },
  })
})

describe('saved sizes', () => {
  const FRAME = new Vec2(200, 182)
  const saved = (height: number) => ({
    bareSize: { width: 100, height: 32 },
    openSize: { width: 200, height },
  })
  const UNMEASURED = { isMeasured: false, bare: undefined, frame: new Vec2(10, 10) }

  test('a node that was measured keeps that size, not the saved one', async () => {
    const { update, y } = setup(
      { ...COLUMN[0]!, bare: new Vec2(100, 52), frame: FRAME },
      COLUMN[1]!,
    )
    // Another visualization is opened before it is measured again.
    const cached = { bareSize: { width: 100, height: 32 } }
    await update('a', { ...UNMEASURED, frame: undefined, vis: VIS, savedSize: 'vis', cached })
    // Its home is 18 px under the row that was measured.
    expect(y('b')).toBe(52 + 150 + 18)
  })

  test('changed before it is measured, it still takes the measured size at once', async () => {
    const { update, y } = setup({ ...COLUMN[0]!, ...UNMEASURED, cached: saved(400) }, COLUMN[1]!)
    expect(y('b')).toBe(432)
    await update('a', { frame: new Vec2(200, 300), savedSize: 'resized' })
    expect(y('b')).toBe(332)
    await update('a', { bare: ROW, frame: FRAME, isMeasured: true })
    expect(y('b')).toBe(214)
  })

  test('its row is measured first: that counts, with the saved size of the frame', () => {
    const c = { id: id('c'), home: home(130, 0) }
    // `c` is right of the saved row, and overlaps the measured one: nothing pushes it.
    const node = { ...COLUMN[0]!, ...UNMEASURED, cached: saved(182) }
    expect(setup({ ...node }, c).x('c')).toBe(230)
    expect(setup({ ...node, bare: new Vec2(140, 32) }, c).x('c')).toBe(130)
  })

  test('the same when its row is measured after the first picture, and the frame later', async () => {
    const c = { id: id('c'), home: home(130, 0) }
    const { update, x, y } = setup(
      { ...COLUMN[0]!, ...UNMEASURED, cached: saved(182) },
      COLUMN[1]!,
      c,
    )
    expect(x('c')).toBe(230)
    await update('a', { bare: new Vec2(140, 32) })
    expect(x('c')).toBe(130)
    expect(y('b')).toBe(214)
    await update('a', { frame: new Vec2(200, 90), isMeasured: true })
    expect(y('b')).toBe(122)
  })

  test('the metadata of a visualization counts, not a size saved with it', () => {
    const cached = saved(900)
    const { y } = setup(
      { ...COLUMN[0]!, ...UNMEASURED, frame: undefined, vis: VIS, cached },
      COLUMN[1]!,
    )
    expect(y('b')).toBe(32 + 150 + 32)
  })

  test('are whole pixels, and one that the file does not accept is left out', () => {
    const sizes = (bare: Vec2, frame: Vec2) =>
      setup({ ...COLUMN[0]!, bare, frame }).sizes.value!.get(id('a'))
    expect(sizes(new Vec2(100.4, 32.6), new Vec2(200.5, 182.2))).toEqual({
      bareSize: { width: 100, height: 33 },
      openSize: { width: 201, height: 182 },
    })
    expect(sizes(ROW, new Vec2(200, 30000))).toEqual({ bareSize: { width: 100, height: 32 } })
  })
})

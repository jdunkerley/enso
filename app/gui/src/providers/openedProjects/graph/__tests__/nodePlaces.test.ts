/** @file `useNodePlaces` on plain nodes: which sizes it uses and when, old methods, and edits. */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  SHRINK_SETTLE_MS,
  useNodePlaces,
  type PlacesNode,
} from '$/providers/openedProjects/graph/nodePlaces'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { effectScope, nextTick, shallowReactive } from 'vue'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const ROW = new Vec2(100, 32)
const VIS = { identifier: null, visible: true, width: 200, height: 150 }
const id = (name: string) => name as NodeId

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
  const layout = scope.run(() => useNodePlaces(() => nodes.values(), draw))!
  const update = async (name: string, change: Partial<PlacesNode>) => {
    nodes.set(id(name), { ...nodes.get(id(name))!, ...change })
    await nextTick()
  }
  return { ...layout, nodes, draw, update, y: (name: string) => places.get(id(name))?.y }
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

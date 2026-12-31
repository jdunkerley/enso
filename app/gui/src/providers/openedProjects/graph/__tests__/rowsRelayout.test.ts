/** @file When an open node is laid out for its size, and in which undo step (see `rowsRelayout.ts`). */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  ACTION_TIMEOUT_MS,
  ARRIVAL_MS,
  SELECTION_SETTLE_MS,
  useRowsRelayout,
} from '$/providers/openedProjects/graph/rowsRelayout'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { effectScope, nextTick, reactive, type EffectScope } from 'vue'

const A = 'a' as NodeId
const B = 'b' as NodeId
const LINE = new Vec2(300, 32)
const ROWS = new Vec2(200, 120)

let scope: EffectScope
beforeEach(() => {
  vi.useFakeTimers()
  scope = effectScope()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

interface FakeNode {
  open: boolean
  /** What was measured, and whether the node was in rows then. */
  size: Vec2 | undefined
  measuredOpen: boolean
  settled: boolean
  selected: boolean
}

function setup(ids: NodeId[] = [A], initial: Partial<FakeNode> = {}) {
  const nodes = reactive(
    new Map<NodeId, FakeNode>(
      ids.map((id) => [
        id,
        {
          open: false,
          size: LINE,
          measuredOpen: false,
          settled: true,
          selected: false,
          ...initial,
        },
      ]),
    ),
  )
  let held = 0
  /** Whether a layout finds a node to move. */
  let moves = true
  const layouts: { sizes: Record<string, Vec2 | undefined>; old: unknown; how: string }[] = []
  const relayout = scope.run(() =>
    useRowsRelayout({
      openNodes: () => [...nodes].flatMap(([id, { open }]) => (open ? [id] : [])),
      isOpen: (id) => nodes.get(id)?.open,
      measuredSize: (id) => {
        const node = nodes.get(id)
        return node && node.open === node.measuredOpen ? node.size : undefined
      },
      isSettled: (id) => nodes.get(id)?.settled ?? false,
      isSoleSelected: (id) => nodes.get(id)?.selected ?? false,
      layOut: (sizes, how) => {
        layouts.push({
          sizes: Object.fromEntries(sizes),
          old: Object.fromEntries([...sizes.keys()].map((id) => [id, relayout.laidOutSize(id)])),
          how: held > 0 && how === 'action' ? 'action, in the step' : how,
        })
        for (const [id, size] of sizes) relayout.record(id, nodes.get(id)?.open ? size : undefined)
        return moves
      },
      holdStep: () => {
        held++
        return () => held--
      },
    }),
  )!
  /** The user opens or closes the nodes: their metadata is written at once. */
  const toggle = async (open: boolean, ...ids: NodeId[]) => {
    relayout.begin(ids, open)
    for (const id of ids) nodes.get(id)!.open = open
    await nextTick()
  }
  const measure = async (id: NodeId, size: Vec2) => {
    const node = nodes.get(id)!
    node.measuredOpen = node.open
    node.size = size
    await nextTick()
  }
  /** An undo or redo opens or closes the node. */
  const restore = async (id: NodeId, open: boolean) => {
    relayout.restored()
    nodes.get(id)!.open = open
    await nextTick()
  }
  return {
    nodes,
    relayout,
    layouts,
    toggle,
    measure,
    restore,
    held: () => held,
    setMoves: (value: boolean) => void (moves = value),
  }
}

test('opening is laid out from the old size to the new, inside the held step', async () => {
  const { layouts, toggle, measure, held } = setup()
  await toggle(true, A)
  expect(held()).toBe(1)
  // The size on one line is not that of the open node.
  expect(layouts).toEqual([])
  await measure(A, ROWS)
  expect(layouts).toEqual([{ sizes: { a: ROWS }, old: { a: LINE }, how: 'action, in the step' }])
  expect(held()).toBe(0)
})

test('closing is laid out from the open size to the closed one, inside the step', async () => {
  const { relayout, layouts, toggle, measure, held } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  await toggle(false, A)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
  await measure(A, LINE)
  expect(layouts).toEqual([{ sizes: { a: LINE }, old: { a: ROWS }, how: 'action, in the step' }])
  expect(held()).toBe(0)
  // On one line the node is as any other: nothing is remembered of it.
  expect(relayout.laidOutSize(A)).toBeUndefined()
})

test('nodes opened together are laid out in one go, once all are measured', async () => {
  const { layouts, toggle, measure, held } = setup([A, B])
  await toggle(true, A, B)
  await measure(A, ROWS)
  expect(layouts).toEqual([])
  await measure(B, ROWS)
  expect(layouts.map(({ sizes }) => sizes)).toEqual([{ a: ROWS, b: ROWS }])
  expect(held()).toBe(0)
})

test('a nested call opened or closed is laid out in its step, at once', async () => {
  const { layouts, toggle, measure } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  // The node is open before and after.
  await toggle(true, A)
  await measure(A, new Vec2(200, 200))
  await toggle(true, A)
  await measure(A, ROWS)
  expect(layouts.map(({ sizes, how }) => [sizes['a']!.y, how])).toEqual([
    [200, 'action, in the step'],
    [120, 'action, in the step'],
  ])
})

test('a size that changes with no action is laid out as derived; less than half a pixel is none', async () => {
  const { layouts, toggle, measure } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  await measure(A, new Vec2(200.4, 120.4))
  expect(layouts).toEqual([])
  await measure(A, new Vec2(200, 148))
  expect(layouts).toEqual([{ sizes: { a: new Vec2(200, 148) }, old: { a: ROWS }, how: 'derived' }])
  // Growing smaller waits: a widget may be settling.
  await measure(A, ROWS)
  expect(layouts).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(600)
  expect(layouts).toHaveLength(2)
})

test('a node first seen open (a load, another client) is where the graph stands', async () => {
  const { nodes, relayout, layouts, measure } = setup([A], { open: true, size: undefined })
  await measure(A, ROWS)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
  // Opened by another client, it is not laid out for growing from one line either.
  nodes.set(B, { open: false, size: LINE, measuredOpen: false, settled: true, selected: false })
  await nextTick()
  nodes.get(B)!.open = true
  await nextTick()
  await measure(B, ROWS)
  expect(layouts).toEqual([])
})

test('a loaded node is taken as it is only once its call is known: its rows may still come', async () => {
  const { nodes, relayout, layouts, measure } = setup([A], {
    open: true,
    measuredOpen: true,
    size: undefined,
    settled: false,
  })
  await measure(A, new Vec2(150, 60))
  expect(relayout.laidOutSize(A)).toBeUndefined()
  nodes.get(A)!.settled = true
  await measure(A, ROWS)
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
  expect(layouts).toEqual([])
})

test('what still comes to a loaded node moves nothing; later, or once the user edits it, it does', async () => {
  const { relayout, layouts, measure } = setup([A, B], { open: true, size: undefined })
  await measure(A, new Vec2(200, 92))
  await measure(B, new Vec2(200, 92))
  // The rest of what the engine says of the call: one more row.
  await vi.advanceTimersByTimeAsync(1000)
  await measure(A, ROWS)
  await measure(A, new Vec2(180, 120))
  await vi.advanceTimersByTimeAsync(1000)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(new Vec2(180, 120))
  relayout.edited([B])
  await measure(B, ROWS)
  expect(layouts.map(({ sizes }) => sizes)).toEqual([{ b: ROWS }])
})

test('a while after it was loaded, a node that grows makes room', async () => {
  const { layouts, measure } = setup([A], { open: true, size: undefined })
  await measure(A, new Vec2(200, 92))
  await vi.advanceTimersByTimeAsync(ARRIVAL_MS + 1)
  await measure(A, ROWS)
  expect(layouts.map(({ sizes }) => sizes)).toEqual([{ a: ROWS }])
})

test('opened again by a redo, a node that had made room off the undo stack makes it again', async () => {
  const { layouts, toggle, measure, restore } = setup()
  await toggle(true, A)
  await measure(A, new Vec2(200, 92))
  await measure(A, ROWS)
  await restore(A, false)
  await measure(A, LINE)
  layouts.length = 0
  await restore(A, true)
  await measure(A, ROWS)
  expect(layouts).toEqual([{ sizes: { a: ROWS }, old: { a: undefined }, how: 'derived' }])
  layouts.length = 0
  // It is not one being loaded, whose further rows would be where the graph stands.
  await measure(A, new Vec2(200, 148))
  expect(layouts.map(({ sizes }) => sizes)).toEqual([{ a: new Vec2(200, 148) }])
})

test('opened again by undoing its closing, it is where the graph stands', async () => {
  const { relayout, layouts, toggle, measure, restore } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  await toggle(false, A)
  await measure(A, LINE)
  layouts.length = 0
  await restore(A, true)
  await measure(A, ROWS)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
})

test('a node that leaves the graph and comes back at its size moves nothing', async () => {
  const { nodes, relayout, layouts, toggle, measure, setMoves } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  // The user enters a function, and comes back: the nodes around it left with it.
  setMoves(false)
  const node = nodes.get(A)!
  nodes.delete(A)
  await nextTick()
  await vi.advanceTimersByTimeAsync(5000)
  layouts.length = 0
  nodes.set(A, { ...node, size: undefined })
  await nextTick()
  await measure(A, ROWS)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
  // At another size it is laid out for the difference.
  nodes.delete(A)
  await nextTick()
  layouts.length = 0
  nodes.set(A, { ...node, size: undefined })
  await nextTick()
  await measure(A, new Vec2(200, 148))
  expect(layouts).toEqual([{ sizes: { a: new Vec2(200, 148) }, old: { a: ROWS }, how: 'derived' }])
})

test('closed by an undo, what it still pushes is released', async () => {
  const { relayout, layouts, toggle, measure, restore } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  await restore(A, false)
  // How wide it is on one line is not known yet.
  expect(layouts).toEqual([])
  await measure(A, LINE)
  expect(layouts.map(({ sizes, how }) => [sizes, how])).toEqual([[{ a: undefined }, 'derived']])
  expect(relayout.laidOutSize(A)).toBeUndefined()
})

test.each([
  ['the node disappears', (nodes: Map<NodeId, FakeNode>) => void nodes.delete(A)],
  ['an undo closes it again', (nodes: Map<NodeId, FakeNode>) => void (nodes.get(A)!.open = false)],
])('the step is released when %s before it is measured', async (_name, happens) => {
  const { nodes, layouts, toggle, held } = setup()
  await toggle(true, A)
  happens(nodes)
  await nextTick()
  expect(held()).toBe(0)
  // At most what it pushed is released.
  expect(layouts.filter(({ sizes }) => sizes['a'] != null)).toEqual([])
})

test('the step is released after a while whatever happens; a size measured later is laid out', async () => {
  const { layouts, toggle, measure, held } = setup()
  await toggle(true, A)
  await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS)
  expect(held()).toBe(0)
  expect(layouts).toEqual([])
  await measure(A, ROWS)
  expect(layouts).toEqual([{ sizes: { a: ROWS }, old: { a: undefined }, how: 'derived' }])
})

test('a step is released when the graph is left', async () => {
  const { toggle, held } = setup()
  await toggle(true, A)
  scope.stop()
  expect(held()).toBe(0)
})

test('opened and closed again before it is drawn: one step, and nothing is laid out', async () => {
  const { nodes, relayout, layouts, toggle, held } = setup()
  await toggle(true, A)
  expect(held()).toBe(1)
  await toggle(false, A)
  expect(held()).toBe(1)
  expect(nodes.get(A)!.open).toBe(false)
  await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS)
  expect(held()).toBe(0)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toBeUndefined()
})

test('a width that only selecting changes pushes nothing, wider or narrower', async () => {
  const { nodes, relayout, layouts, toggle, measure } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  nodes.get(A)!.selected = true
  await nextTick()
  await measure(A, new Vec2(240, 120))
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
  await vi.advanceTimersByTimeAsync(2 * SELECTION_SETTLE_MS)
  nodes.get(A)!.selected = false
  await nextTick()
  await measure(A, ROWS)
  await vi.advanceTimersByTimeAsync(2 * SELECTION_SETTLE_MS)
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
  // A change of height is no matter of selection, nor is a width that changes later: they are laid
  // out without what the selection adds.
  nodes.get(A)!.selected = true
  await nextTick()
  await measure(A, new Vec2(240, 120))
  await measure(A, new Vec2(240, 148))
  await vi.advanceTimersByTimeAsync(2 * SELECTION_SETTLE_MS)
  await measure(A, new Vec2(300, 148))
  expect(layouts.map(({ sizes }) => sizes['a'])).toEqual([new Vec2(200, 148), new Vec2(260, 148)])
})

test('a width that an edit makes right after a selection is the node’s own', async () => {
  const { nodes, relayout, layouts, toggle, measure } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  nodes.get(A)!.selected = true
  await nextTick()
  await measure(A, new Vec2(240, 120))
  relayout.edited([A])
  await measure(A, new Vec2(400, 120))
  expect(layouts.map(({ sizes }) => sizes['a'])).toEqual([new Vec2(360, 120)])
})

test('an edit and the selection in one update: the growth is not the selection’s', async () => {
  const { nodes, relayout, layouts, toggle, measure } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  layouts.length = 0
  relayout.edited([A])
  nodes.get(A)!.selected = true
  await nextTick()
  await measure(A, new Vec2(400, 120))
  expect(layouts.map(({ sizes }) => sizes['a'])).toEqual([new Vec2(400, 120)])
})

test('an edit of another node leaves the width of a selection out', async () => {
  const { nodes, relayout, layouts, toggle, measure } = setup([A, B])
  await toggle(true, A, B)
  await measure(A, ROWS)
  await measure(B, ROWS)
  layouts.length = 0
  nodes.get(A)!.selected = true
  await nextTick()
  relayout.edited([B])
  await measure(A, new Vec2(240, 120))
  expect(layouts).toEqual([])
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
})

test('a node edited right after an undo makes room; another one is as the undo left it', async () => {
  const { relayout, layouts, toggle, measure } = setup([A, B])
  await toggle(true, A, B)
  await measure(A, ROWS)
  await measure(B, ROWS)
  layouts.length = 0
  relayout.restored()
  relayout.edited([A])
  await measure(A, new Vec2(300, 120))
  await measure(B, new Vec2(300, 120))
  expect(layouts.map(({ sizes }) => sizes)).toEqual([{ a: new Vec2(300, 120) }])
})

test('edited, then no longer selected: the node is not taken for narrower than it is', async () => {
  const { nodes, relayout, toggle, measure } = setup()
  await toggle(true, A)
  await measure(A, ROWS)
  nodes.get(A)!.selected = true
  await nextTick()
  await measure(A, new Vec2(240, 120))
  await vi.advanceTimersByTimeAsync(2 * SELECTION_SETTLE_MS)
  relayout.edited([A])
  nodes.get(A)!.selected = false
  await nextTick()
  await measure(A, ROWS)
  await vi.advanceTimersByTimeAsync(2 * SELECTION_SETTLE_MS)
  expect(relayout.laidOutSize(A)).toEqual(ROWS)
})

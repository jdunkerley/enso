/** @file What a node measures, without what only selecting it adds to its width. */
import { asNodeId, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  SELECTION_SETTLE_MS,
  useSizesWithoutSelection,
} from '$/providers/openedProjects/graph/sizesWithoutSelection'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const A = asNodeId('a' as ExternalId)
const B = asNodeId('b' as ExternalId)
const ROWS = new Vec2(200, 120)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function setup() {
  const nodes = new Map([A, B].map((id) => [id, { size: ROWS, selected: false }]))
  const sizes = useSizesWithoutSelection({
    isOpen: () => true,
    measuredSize: (id) => nodes.get(id)?.size,
    isSoleSelected: (id) => nodes.get(id)?.selected ?? false,
  })
  const select = (id: NodeId, selected: boolean) => {
    nodes.get(id)!.selected = selected
    return sizes.get(id)
  }
  const measure = (id: NodeId, width: number, height: number) => {
    nodes.get(id)!.size = new Vec2(width, height)
    return sizes.get(id)
  }
  const wait = () => vi.advanceTimersByTime(2 * SELECTION_SETTLE_MS)
  for (const id of [A, B]) sizes.get(id)
  return { sizes, select, measure, wait }
}

test('a width that only selecting changes is left out, wider or narrower', () => {
  const { select, measure, wait } = setup()
  select(A, true)
  expect(measure(A, 240, 120)).toEqual(ROWS)
  wait()
  select(A, false)
  expect(measure(A, 200, 120)).toEqual(ROWS)
  wait()
  // A change of height is no matter of selection, nor is a width that changes later: they count,
  // without what the selection adds.
  select(A, true)
  measure(A, 240, 120)
  expect(measure(A, 240, 148)).toEqual(new Vec2(200, 148))
  wait()
  expect(measure(A, 300, 148)).toEqual(new Vec2(260, 148))
})

test('a width that an edit makes right after a selection is the node’s own', () => {
  const { sizes, select, measure } = setup()
  select(A, true)
  measure(A, 240, 120)
  sizes.edited(A)
  expect(measure(A, 400, 120)).toEqual(new Vec2(360, 120))
})

test('an edit and the selection in one update: the growth is not the selection’s', () => {
  const { sizes, select, measure } = setup()
  sizes.edited(A)
  select(A, true)
  expect(measure(A, 400, 120)).toEqual(new Vec2(400, 120))
})

test('an edit of another node leaves the width of a selection out', () => {
  const { sizes, select, measure } = setup()
  select(A, true)
  sizes.edited(B)
  expect(measure(A, 240, 120)).toEqual(ROWS)
})

test('edited, then no longer selected: the node is not taken for narrower than it is', () => {
  const { sizes, select, measure, wait } = setup()
  select(A, true)
  measure(A, 240, 120)
  wait()
  sizes.edited(A)
  select(A, false)
  measure(A, 200, 120)
  wait()
  expect(sizes.get(A)).toEqual(ROWS)
})

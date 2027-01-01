import {
  fittingLabels,
  tickCount,
} from '@/components/visualizations/ScatterplotVisualization/axisTicks'
import { describe, expect, test } from 'vitest'

/** The indices of the labels shown, of labels 40 wide at `positions` on an axis from 0 to 400. */
const shown = (positions: number[]) =>
  [...fittingLabels(positions, () => 40, [0, 400])].sort((a, b) => a - b)

describe('fittingLabels', () => {
  test('keeps labels with room between them', () => {
    expect(shown([50, 150, 250])).toEqual([0, 1, 2])
  })

  test('of two crowding labels keeps the later: a month starting after its eve', () => {
    expect(shown([50, 150, 170, 270])).toEqual([0, 2, 3])
  })

  test('drops a label that would be cut at either end', () => {
    expect(shown([10, 100, 390])).toEqual([1])
  })

  test('a tick with no text takes no room', () => {
    const widths = [40, 0, 40]
    expect([...fittingLabels([50, 95, 100], (i) => widths[i]!, [0, 400])]).toEqual([2, 0])
  })
})

describe('tickCount', () => {
  const evenly = (count: number) => Array.from({ length: count }, (_, i) => (i * 400) / count)

  test('is the count asked for when the labels fit', () => {
    expect(tickCount(5, evenly, () => () => 40)).toBe(5)
  })

  test('falls until most labels have room', () => {
    expect(tickCount(10, evenly, () => () => 60)).toBe(5)
  })
})

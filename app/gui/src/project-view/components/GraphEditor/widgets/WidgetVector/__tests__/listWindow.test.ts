/** @file Which rows of a long list its pop-up draws. */
import {
  MAX_WHOLE,
  rowAt,
  rowOffsets,
  rowsToDraw,
} from '@/components/GraphEditor/widgets/WidgetVector/listWindow'
import { expect, test } from 'vitest'

const PITCH = 28
const ids = (count: number) => Array.from({ length: count }, (_, i) => `${i}`)
const even = (count: number) => rowOffsets(ids(count), new Map())

test('a row starts after those before it, each as high as it was measured', () => {
  expect([...rowOffsets(ids(4), new Map([['1', 50]]))]).toEqual([0, 28, 82, 110, 138])
  expect([...even(0)]).toEqual([0])
})

test('the row at a place, also in a gap and outside the list', () => {
  const offsets = rowOffsets(ids(4), new Map([['1', 50]]))
  const at = [-5, 0, 27, 28, 81, 82, 137, 500].map((y) => rowAt(offsets, y))
  expect(at).toEqual([0, 0, 0, 1, 1, 2, 3, 3])
  expect(rowAt(even(0), 0)).toBe(0)
})

test('a list that is not long is drawn whole', () => {
  expect(rowsToDraw(even(MAX_WHOLE), 0, 200)).toHaveLength(MAX_WHOLE)
  expect(rowsToDraw(even(MAX_WHOLE + 1), 0, 200).length).toBeLessThan(MAX_WHOLE)
  expect(rowsToDraw(even(0), 0, 200)).toEqual([])
})

test('of a long one, what is in sight and some rows around it', () => {
  const offsets = even(10_000)
  for (let top = 0; top <= offsets.at(-1)! - 224; top += 997) {
    const rows = rowsToDraw(offsets, top, top + 224)
    const [first, last] = [Math.floor(top / PITCH), Math.floor((top + 224) / PITCH)]
    expect(rows[0]).toBeLessThanOrEqual(Math.max(0, first - 8))
    expect(rows.at(-1)).toBeGreaterThanOrEqual(Math.min(9999, last + 8))
    expect(rows.length).toBeLessThan(35)
    expect(rows).toEqual(rows.map((_, i) => rows[0]! + i))
  }
})

test('scrolled by a row, mostly the same are drawn', () => {
  const offsets = even(1000)
  const drawn = [...Array(8).keys()].map((i) =>
    rowsToDraw(offsets, (400 + i) * PITCH, (408 + i) * PITCH).join(),
  )
  expect(new Set(drawn).size).toBeLessThanOrEqual(5)
})

test.each`
  kept         | before            | after
  ${0}         | ${[0, 1]}         | ${[]}
  ${100}       | ${[99, 100, 101]} | ${[]}
  ${900}       | ${[]}             | ${[899, 900, 901]}
  ${999}       | ${[]}             | ${[998, 999]}
  ${505}       | ${[]}             | ${[]}
  ${1000}      | ${[]}             | ${[]}
  ${undefined} | ${[]}             | ${[]}
`('the row in use, $kept, stays with those beside it', ({ kept, before, after }) => {
  const offsets = even(1000)
  const [top, bottom] = [500 * PITCH, 508 * PITCH]
  const rows = rowsToDraw(offsets, top, bottom, kept)
  expect(rows).toEqual([...before, ...rowsToDraw(offsets, top, bottom), ...after])
})

test('the row in use at the edge of those around the ones in sight is drawn once', () => {
  const offsets = even(1000)
  const around = rowsToDraw(offsets, 500 * PITCH, 508 * PITCH)
  for (const kept of [around[0]!, around[0]! - 1, around.at(-1)!, around.at(-1)! + 1]) {
    const rows = rowsToDraw(offsets, 500 * PITCH, 508 * PITCH, kept)
    expect(rows).toEqual([...new Set(rows)].sort((a, b) => a - b))
    expect(rows).toContain(kept)
  }
})

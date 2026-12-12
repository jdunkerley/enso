import { visibleAreasAreReady } from '@/stores/persisted'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'

const area = (x: number) => new Rect(new Vec2(x, 0), new Vec2(10, 10))

test('the areas are ready when every node and every open frame has a placed one', () => {
  expect(visibleAreasAreReady(2, 0, [area(0), area(20)])).toBe(true)
  expect(visibleAreasAreReady(2, 1, [area(0), area(20), area(40)])).toBe(true)
})

test('the areas are not ready while a node has none, or is not placed', () => {
  expect(visibleAreasAreReady(0, 0, [])).toBe(false)
  expect(visibleAreasAreReady(2, 0, [area(0)])).toBe(false)
  expect(visibleAreasAreReady(2, 1, [area(0), area(20)])).toBe(false)
  expect(visibleAreasAreReady(1, 0, [new Rect(Vec2.Infinity, Vec2.Zero)])).toBe(false)
})

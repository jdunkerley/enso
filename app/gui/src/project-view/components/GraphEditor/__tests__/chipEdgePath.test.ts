import { CHIP_EDGE_MIN_BEND, chipEdgePath } from '@/components/GraphEditor/GraphEdge/layout'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'

const START = new Vec2(100, 50)

/** The point of the cubic at `t`, and its derivative there. */
function at(points: readonly Vec2[], t: number) {
  const [p0, p1, p2, p3] = points as [Vec2, Vec2, Vec2, Vec2]
  const u = 1 - t
  const point = p0
    .scale(u * u * u)
    .add(p1.scale(3 * u * u * t))
    .add(p2.scale(3 * u * t * t))
    .add(p3.scale(t * t * t))
  const tangent = p1
    .sub(p0)
    .scale(3 * u * u)
    .add(p2.sub(p1).scale(6 * u * t))
    .add(p3.sub(p2).scale(3 * t * t))
  return { point, tangent }
}

test('the edge is one cubic curve from the chip to the port, with no line segment', () => {
  const curve = chipEdgePath(START, new Vec2(260, 200))!
  expect(curve.path).toMatch(/^M [-\d.]+ [-\d.]+ C( [-\d.]+){6}$/)
  expect(curve.path).not.toMatch(/[LlHhVvAa]/)
  expect(curve.points[0]).toEqual(START)
  expect(curve.points[3]).toEqual(new Vec2(260, 200))
})

test('it leaves the chip and arrives at the port vertically, downwards', () => {
  for (const end of [new Vec2(260, 200), new Vec2(-40, 120), new Vec2(100, 300)]) {
    const { points } = chipEdgePath(START, end)!
    const leaving = at(points, 0).tangent
    const arriving = at(points, 1).tangent
    expect(leaving.x).toBe(0)
    expect(leaving.y).toBeGreaterThan(0)
    expect(arriving.x).toBe(0)
    expect(arriving.y).toBeGreaterThan(0)
  }
})

test('a target directly below is reached by a straight vertical line', () => {
  const { points } = chipEdgePath(START, new Vec2(START.x, 180))!
  for (const point of points) expect(point.x).toBe(START.x)
})

test('several parameters feeding ports fan out: their curves never share a point', () => {
  const first = chipEdgePath(new Vec2(100, 50), new Vec2(140, 160))!
  const second = chipEdgePath(new Vec2(170, 50), new Vec2(210, 160))!
  for (let i = 0; i <= 20; i++) {
    const a = at(first.points, i / 20).point
    const b = at(second.points, i / 20).point
    expect(b.x - a.x).toBeCloseTo(70)
  }
})

test('a target level with the chip, or above it far to the side, is still one smooth curve', () => {
  const level = chipEdgePath(START, new Vec2(400, 55))!
  expect(level).toBeDefined()
  // It still runs down out of the chip and down into the port.
  expect(level.points[1].y - START.y).toBe(CHIP_EDGE_MIN_BEND)
  const above = chipEdgePath(START, new Vec2(500, 10))!
  expect(above).toBeDefined()
  expect(at(above.points, 1).tangent.y).toBeGreaterThan(0)
})

test('a target above and close to the chip is left to the ordinary routing', () => {
  expect(chipEdgePath(START, new Vec2(120, 0))).toBeUndefined()
  expect(chipEdgePath(START, new Vec2(START.x, 20))).toBeUndefined()
})

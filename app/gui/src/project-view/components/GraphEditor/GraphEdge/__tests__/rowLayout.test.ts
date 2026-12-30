import { pathElements } from '@/components/GraphEditor/GraphEdge/layout'
import { rowJunctionPoints } from '@/components/GraphEditor/GraphEdge/rowLayout'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'

const sourceSize = new Vec2(200, 32)
const points = (targetOffset: Vec2, railX: number) =>
  rowJunctionPoints({ sourceSize, targetOffset, railX }).points

test('from the right: sideways to the rail, down it, then into the row', () => {
  expect(points(new Vec2(-300, 200), -320)).toEqual([
    new Vec2(0, 0),
    new Vec2(-320, 100),
    new Vec2(-300, 200),
  ])
})

test('from directly above the rail: straight down it', () => {
  expect(points(new Vec2(-30, 200), -50)).toEqual([
    new Vec2(-50, 0),
    new Vec2(-50, 100),
    new Vec2(-30, 200),
  ])
})

test('from left of the rail: down from the source, then one turn', () => {
  expect(points(new Vec2(400, 200), 380)).toEqual([
    new Vec2(84, 0),
    new Vec2(84, 100),
    new Vec2(400, 200),
  ])
})

test('from below: up the rail', () => {
  expect(points(new Vec2(-300, -200), -320)[1]).toEqual(new Vec2(-320, -100))
})

test('from a point on a bottom edge (a parameter chip): down before it goes sideways', () => {
  const [start, down, across, rail, end] = rowJunctionPoints({
    sourceSize: Vec2.Zero,
    targetOffset: new Vec2(-100, 90),
    railX: -120,
  }).points
  expect(start).toEqual(Vec2.Zero)
  // Down to one height, sideways at that height, down the rail, and in.
  expect(down!.x).toBe(0)
  expect(down!.y).toBeGreaterThan(0)
  expect(across!.x).toBeGreaterThan(-120)
  expect(across!.x).toBeLessThan(0)
  expect(across!.y).toBeGreaterThan(down!.y)
  expect(rail!.x).toBe(-120)
  expect(rail!.y).toBeGreaterThan(across!.y)
  expect(end).toEqual(new Vec2(-100, 90))
})

test.each([
  ['right', 380],
  ['left', -120],
  ['right, the rail under its bottom edge', 40],
])(
  'from an output on a frame’s bottom edge to a row above and to the %s: down first',
  (_name, railX) => {
    const { start, elements } = pathElements(
      rowJunctionPoints({
        sourceSize: new Vec2(300, 0),
        targetOffset: new Vec2(railX + 20, -200),
        railX,
      }),
    )
    expect(start).toEqual(Vec2.Zero)
    const first = elements.find((e) => 'axis' in e)
    expect(first).toMatchObject({ axis: 'v' })
    expect(first!.length).toBeGreaterThan(0)
  },
)

test('from a point left of the rail: one turn', () => {
  const { points } = rowJunctionPoints({
    sourceSize: Vec2.Zero,
    targetOffset: new Vec2(100, 90),
    railX: 80,
  })
  expect(points).toEqual([Vec2.Zero, new Vec2(0, 45), new Vec2(100, 90)])
})

test.each([
  ['the right', sourceSize, new Vec2(-300, 200), -320],
  ['above', sourceSize, new Vec2(-30, 200), -50],
  ['the left', sourceSize, new Vec2(400, 200), 380],
  ['below', sourceSize, new Vec2(-300, -200), -320],
  ['a chip', Vec2.Zero, new Vec2(-100, 90), -120],
  ['a chip just above', Vec2.Zero, new Vec2(-100, 20), -120],
  ['a frame below, left of it', new Vec2(300, 0), new Vec2(400, -200), 380],
])('drawn from %s, the edge ends at the row, going right', (_name, size, targetOffset, railX) => {
  const { start, elements } = pathElements(
    rowJunctionPoints({ sourceSize: size, targetOffset, railX }),
  )
  let { x, y } = start
  let left = x
  for (const e of elements) {
    if ('axis' in e) {
      if (e.axis === 'h') x += e.length
      else y += e.length
    } else {
      x += e.radius * e.signX
      y += e.radius * e.signY
    }
    left = Math.min(left, x)
  }
  expect(x).toBeCloseTo(targetOffset.x)
  expect(y).toBeCloseTo(targetOffset.y)
  // It never comes nearer the node than the rail, but to go in.
  expect(left).toBeCloseTo(Math.min(start.x, railX))
  const last = elements.at(-1)!
  expect('axis' in last && last.axis === 'h' && last.length > 0).toBe(true)
})

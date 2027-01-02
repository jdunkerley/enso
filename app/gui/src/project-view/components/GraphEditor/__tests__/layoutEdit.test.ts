import {
  opened,
  randomColumns,
  randomContent,
  randomCrowd,
  seededRandom,
  type SeededRandom,
} from '@/components/GraphEditor/__tests__/randomColumns'
import { layoutEdit, type PlacedNode } from '@/components/GraphEditor/layoutEdit'
import { derivePushes, type Point } from '@/components/GraphEditor/nodePushes'
import { describe, expect, test } from 'vitest'

type Places = ReadonlyMap<string, Point>
const at = (x: number, y: number) => ({ x, y })

function node(id: string, x: number, y: number, width = 100): PlacedNode {
  const bare = at(width, 32)
  return { id, home: at(x, y), bare, size: bare, open: false }
}
/** Closed nodes `a`, `b`, `c`, … at these heights, one below the other. */
const column = (...tops: number[]) => tops.map((top, i) => node('abcdefghij'[i]!, 0, top))

const CONTENT = at(200, 150)
const closed = (node: PlacedNode): PlacedNode => ({ ...node, size: node.bare, open: false })

/** A graph to which edits are made, one after the other. */
class Graph {
  constructor(public nodes: PlacedNode[]) {}

  /** Make one edit. Returns the ids of the nodes whose places it changed. */
  edit(after: PlacedNode[], placed: Places = new Map()): string[] {
    const changes = layoutEdit(this.nodes, after, placed)
    this.nodes = after.map((node) => ({ ...node, ...changes.get(node.id) }))
    return [...changes.keys()]
  }
  open(id: string, content = CONTENT) {
    return this.edit(this.nodes.map((n) => (n.id === id ? opened(n, content) : n)))
  }
  close(id: string) {
    return this.edit(this.nodes.map((n) => (n.id === id ? closed(n) : n)))
  }
  remove(id: string) {
    return this.edit(this.nodes.filter((n) => n.id !== id))
  }
  move(moves: Record<string, Point>) {
    return this.edit(this.nodes, new Map(Object.entries(moves)))
  }
  get drawn(): Places {
    return derivePushes(this.nodes).places
  }
  /** The heights at which the nodes are drawn. */
  get tops() {
    return Object.fromEntries([...this.drawn].map(([id, { y }]) => [id, y]))
  }
  /** Where the nodes are drawn, as `[x, y]`. */
  get spots() {
    return Object.fromEntries([...this.drawn].map(([id, { x, y }]) => [id, [x, y]]))
  }
  node(id: string) {
    return this.nodes.find((n) => n.id === id)!
  }
}

describe('a node that is put somewhere', () => {
  test('settles no node that is back in its place once others are settled', () => {
    const sized = (id: string, home: Point, bare: Point, size: Point): PlacedNode => ({
      id,
      home,
      bare,
      size,
      open: size !== bare,
      covers: size === bare,
    })
    const tall = at(150, 158)
    const graph = new Graph([
      sized('1', at(0, 0), at(300, 32), at(550, 336)),
      sized('4', at(400, 28), tall, tall),
      sized('5', at(375, 98), at(200, 32), at(550, 400)),
      sized('8', at(750, 49), tall, tall),
      sized('9', at(725, 119), at(150, 32), at(350, 300)),
    ])
    const before = graph.drawn.get('9')
    expect(graph.move({ '4': at(725, 17) })).not.toContain('9')
    expect(graph.drawn.get('9')).toEqual(before)
  })

  test('is drawn there, under, on and beside something open', () => {
    for (const place of [at(0, 100), at(20, 182), at(0, 190), at(205, 10), at(150, 170)]) {
      const graph = new Graph([...column(0), node('n', 600, 0)])
      graph.open('a')
      expect(graph.move({ n: place })).toEqual(['n'])
      expect(graph.drawn.get('n')).toEqual(place)
      graph.close('a')
      expect(graph.drawn.get('n')).toEqual(place)
    }
  })

  test('keeps its distance when the open node grows, and comes back when it shrinks', () => {
    const graph = new Graph([...column(0), node('n', 600, 0)])
    graph.open('a')
    graph.move({ n: at(0, 192) })
    expect(graph.node('n').contacts).toEqual([{ id: 'a', gap: 10 }])
    graph.open('a', at(200, 190))
    expect(graph.tops).toEqual({ a: 0, n: 232 })
    graph.open('a')
    expect(graph.tops).toEqual({ a: 0, n: 192 })
  })

  test('is pushed again by one that is closed and opened again', () => {
    const graph = new Graph([...column(0), node('n', 600, 0)])
    graph.open('a')
    graph.move({ n: at(0, 100) })
    graph.close('a')
    expect(graph.node('n').contacts).toEqual([])
    graph.open('a')
    expect(graph.tops).toEqual({ a: 0, n: 214 })
  })

  test('put where it is, changes nothing; nor does an edit without any change', () => {
    const graph = new Graph(column(0, 70))
    graph.open('a')
    expect(graph.move({ b: at(0, 214) })).toEqual([])
    expect(graph.node('b').home).toEqual(at(0, 70))
    expect(graph.edit(graph.nodes)).toEqual([])
  })

  test('is saved in whole pixels', () => {
    const graph = new Graph(column(0))
    graph.move({ a: at(10.4, 20.6) })
    expect(graph.node('a').home).toEqual(at(10, 21))
  })
})

describe('the nodes around it', () => {
  test('stay where they are seen when they would land on it, and go back once it is out of the way', () => {
    const graph = new Graph(column(0, 70, 140, 210, 280))
    graph.open('a')
    expect(graph.tops).toEqual({ a: 0, b: 214, c: 278, d: 342, e: 406 })
    graph.move({ b: at(6, 214) })
    expect(graph.tops).toEqual({ a: 0, b: 214, c: 278, d: 342, e: 406 })
    expect(graph.node('c').earlier).toEqual(at(0, 140))
    graph.close('a')
    expect(graph.tops).toEqual({ a: 0, b: 214, c: 278, d: 342, e: 406 })
    graph.move({ b: at(0, 70) })
    expect(graph.tops).toEqual({ a: 0, b: 70, c: 140, d: 210, e: 280 })
    expect(graph.nodes.some((n) => n.earlier ?? n.contacts?.length)).toBe(false)
  })

  test('do not jump past it', () => {
    const graph = new Graph(column(0, 74, 150, 226))
    graph.open('a')
    graph.move({ b: at(0, 194) })
    expect(graph.tops).toEqual({ a: 0, b: 194, c: 278, d: 342 })
  })

  test('go home when what pushes them is moved past them (#1000)', () => {
    const graph = new Graph(column(0, 70, 140))
    graph.open('a')
    graph.move({ a: at(0, 400) })
    expect(graph.tops).toEqual({ a: 400, b: 70, c: 140 })
  })

  test('stay pushed when it is moved a little', () => {
    const graph = new Graph(column(0, 70, 140))
    graph.open('a')
    graph.move({ a: at(0, 40) })
    expect(graph.tops).toEqual({ a: 40, b: 254, c: 318 })
  })

  test('are not pushed by an open node that is put on them', () => {
    const graph = new Graph([...column(0, 70), node('p', 600, 0)])
    graph.open('p')
    graph.move({ p: at(20, -50) })
    expect(graph.tops).toEqual({ a: 0, b: 70, p: -50 })
  })

  test('on the right stay on the right', () => {
    for (const [by, expected] of [
      [49, 350],
      [51, 383],
    ] as const) {
      const graph = new Graph([node('a', 0, 0, 150), node('n', 200, 0, 150)])
      graph.open('a', at(300, 150))
      expect(graph.drawn.get('n')).toEqual(at(332, 0))
      graph.move({ a: at(by, 0) })
      expect(graph.drawn.get('n')).toEqual(at(expected, 0))
    }
  })

  test('a contact goes with its reason', () => {
    const graph = new Graph([...column(0, 100), node('x', 600, 0)])
    graph.open('b')
    graph.move({ x: at(0, 150) })
    graph.close('b')
    expect(graph.node('x').contacts).toEqual([])
    graph.open('a')
    expect(graph.tops).toEqual({ a: 0, b: 214, x: 264 })
  })

  test('two nodes never push each other away for ever', () => {
    const graph = new Graph([...column(0), node('n', 600, 0)])
    graph.open('a')
    graph.move({ n: at(0, 192) })
    graph.open('a', at(200, 190))
    graph.move({ a: at(0, 300) })
    expect(graph.tops).toEqual({ a: 300, n: 192 })
  })
})

const WIDE = at(300, 100)
const LOW = at(200, 60)

describe('settling', () => {
  test('draws the graph again after an open node has settled: it goes on pushing', () => {
    const graph = new Graph([node('a', 300, 50), node('b', 250, 200), node('c', 250, 300)])
    graph.open('a')
    graph.open('b')
    expect(graph.tops).toEqual({ a: 50, b: 264, c: 478 })
    graph.move({ a: at(200, 350) })
    expect(graph.tops).toEqual({ a: 350, b: 564, c: 300 })
  })

  test('draws the graph again before a node settles beside one that is pushed further meanwhile', () => {
    const put = (id: string, x: number, y: number, size: Point): PlacedNode => ({
      ...node(id, x, y),
      size,
      open: true,
    })
    const graph = new Graph([
      node('a', 200, 100),
      put('b', 200, 50, at(250, 210)),
      put('c', 300, 0, at(230, 80)),
      put('d', 200, 400, at(260, 120)),
    ])
    const before = graph.tops
    expect(before.a!).toBeLessThan(before.d!)
    graph.move({ c: at(260, 70) })
    expect(graph.tops).toEqual({ a: 424, b: 182, c: 70, d: 488 })
  })

  test('keeps a node on its side of a placed one, left and right as well as up and down', () => {
    const graph = new Graph([node('a', 0, 0), node('n', 200, 0)])
    graph.open('a', at(600, 150))
    expect(graph.spots).toEqual({ a: [0, 0], n: [632, 0] })
    graph.move({ a: at(400, 0) })
    expect(graph.spots).toEqual({ a: [400, 0], n: [1032, 0] })
  })

  test('keeps a node that would be pushed another way', () => {
    const graph = new Graph([node('a', 0, 280), node('b', 200, 280)])
    graph.open('a', WIDE)
    expect(graph.spots).toEqual({ a: [0, 280], b: [332, 280] })
    graph.move({ a: at(100, 170) })
    expect(graph.spots).toEqual({ a: [100, 170], b: [432, 280] })
  })

  test('is for a node that lands on another when an open one gets smaller', () => {
    const graph = new Graph([...column(0, 70), node('x', 600, 0)])
    graph.open('a', at(200, 300))
    expect(graph.tops).toEqual({ a: 0, b: 364, x: 0 })
    graph.move({ x: at(10, 170) })
    graph.open('a', at(200, 100))
    expect(graph.tops).toEqual({ a: 0, b: 364, x: 170 })
  })

  test('is for a node that lands on another when its pusher is removed', () => {
    const graph = new Graph([node('p', 0, 0), node('n', 0, 70), node('x', 600, 0)])
    graph.open('p')
    graph.move({ x: at(10, 80) })
    graph.remove('p')
    expect(graph.tops).toEqual({ n: 214, x: 80 })
  })

  test('is not for a node that lay on the other before', () => {
    const graph = new Graph([node('a', 150, 120), node('b', 200, 0), node('c', 100, 120)])
    graph.open('b', LOW)
    expect(graph.tops).toEqual({ a: 124, b: 0, c: 120 })
    graph.move({ b: at(150, 170) })
    expect(graph.tops).toEqual({ a: 120, b: 170, c: 120 })
  })

  test('a second time keeps the first home to go back to', () => {
    const graph = new Graph([node('a', 50, 200), node('b', 100, 40), node('c', 200, 120)])
    graph.open('c', WIDE)
    graph.open('b', LOW)
    graph.move({ b: at(50, 170) })
    graph.open('a', WIDE)
    expect(graph.node('c')).toMatchObject({ home: at(200, 294), earlier: at(200, 120) })
    graph.move({ a: at(100, 330) })
    expect(graph.node('c')).toMatchObject({ home: at(200, 494), earlier: at(200, 120) })
  })
})

describe('a settled node stays where it is', () => {
  test('when it would be pushed away from its earlier home', () => {
    const graph = new Graph([node('a', 200, 80), node('b', 150, 280)])
    graph.open('b')
    graph.open('a')
    graph.move({ a: at(50, 250) })
    expect(graph.node('b')).toMatchObject({ home: at(150, 464), earlier: at(150, 280) })
    graph.open('b', LOW)
    expect(graph.spots).toEqual({ a: [50, 250], b: [150, 464] })
  })

  test('when that would move a node that is put somewhere in the same edit', () => {
    const graph = new Graph([node('a', 100, 280), node('b', 50, 80)])
    graph.open('b')
    graph.open('a', WIDE)
    graph.move({ b: at(150, 250) })
    expect(graph.node('a').earlier).toEqual(at(100, 280))
    graph.move({ b: at(200, 290) })
    expect(graph.spots).toEqual({ a: [100, 464], b: [200, 290] })
  })

  test('when it would pass another one', () => {
    const graph = new Graph([node('a', 200, 160), node('b', 100, 120)])
    graph.open('b')
    graph.move({ b: at(250, 200) })
    graph.close('b')
    expect(graph.node('a').earlier).toEqual(at(200, 160))
    expect(graph.spots).toEqual({ a: [200, 414], b: [250, 200] })
  })

  test('when another node would then come to lie on one', () => {
    const graph = new Graph([
      node('a', 100, 240),
      node('b', 100, 120),
      node('c', 0, 280),
      node('d', 100, 240),
    ])
    graph.open('b', LOW)
    graph.open('c', WIDE)
    graph.move({ b: at(100, 250) })
    expect(graph.node('c').earlier).toEqual(at(0, 280))
    graph.move({ a: at(300, 320) })
    expect(graph.spots).toEqual({ a: [300, 320], b: [100, 250], c: [0, 438], d: [100, 374] })
  })
})

describe('a settled node goes back', () => {
  test('though two others have lain on each other all along', () => {
    const graph = new Graph([node('a', 150, 200), node('b', 100, 80), node('c', 0, 240)])
    graph.open('a', LOW)
    graph.open('c', LOW)
    graph.move({ a: at(150, 240) })
    graph.open('b', LOW)
    expect(graph.node('c')).toMatchObject({ home: at(0, 364), earlier: at(0, 240) })
    graph.move({ b: at(250, 170) })
    expect(graph.spots).toEqual({ a: [232, 240], b: [250, 170], c: [0, 240] })
  })

  test('before one whose earlier home is lower', () => {
    const graph = new Graph([node('a', 150, 240), node('b', 200, 120), node('c', 150, 200)])
    graph.open('a', LOW)
    graph.open('b', LOW)
    graph.move({ b: at(0, 200) })
    graph.close('b')
    expect(graph.spots).toEqual({ a: [150, 240], b: [0, 200], c: [150, 200] })
  })
})

describe('contacts are forgotten', () => {
  test('with a node that is moved', () => {
    const graph = new Graph([node('a', 100, 120), node('b', 100, 160)])
    graph.open('a', WIDE)
    graph.move({ b: at(100, 270) })
    expect(graph.node('b').contacts).toEqual([{ id: 'a', gap: 18 }])
    graph.open('a')
    expect(graph.tops).toEqual({ a: 120, b: 320 })
    graph.move({ a: at(120, 120) })
    expect(graph.tops).toEqual({ a: 120, b: 334 })
  })

  test('with a node that is opened, though it was pushed and so kept them while it was closed', () => {
    const graph = new Graph([node('a', 0, 200), node('b', 50, 240), node('c', 150, 280)])
    graph.open('a', LOW)
    graph.move({ c: at(50, 330) })
    expect(graph.node('c').contacts).toContainEqual({ id: 'b', gap: null })
    graph.open('b', LOW)
    expect(graph.tops).toEqual({ a: 200, b: 300, c: 424 })
  })

  test('with a node that is removed', () => {
    const graph = new Graph([...column(0), node('n', 600, 0)])
    graph.open('a')
    graph.move({ n: at(0, 100) })
    expect(graph.node('n').contacts).toEqual([{ id: 'a', gap: null }])
    graph.remove('a')
    expect(graph.node('n').contacts).toEqual([])
  })
})

test('an earlier home that is no place, and a contact with itself, go with the next edit', () => {
  const nonsense = [Infinity, NaN].map((x, i) => ({
    ...node(`n${i}`, 0, 100 * i),
    contacts: [
      { id: `n${i}`, gap: null },
      { id: 'a', gap: 5 },
    ],
    earlier: at(x, 0),
  }))
  const graph = new Graph([{ ...node('a', 300, 0) }, ...nonsense])
  graph.open('a')
  graph.move({ a: at(400, 0) })
  for (const { id, home } of nonsense)
    expect(graph.node(id)).toMatchObject({ home, contacts: [], earlier: undefined })
})

describe('an edit that does several things', () => {
  test('a collapse: what the removed node pushed goes as far back as the one that stays allows', () => {
    const graph = new Graph([
      node('a', 0, 0),
      node('b', 50, 70),
      node('n', 0, 140),
      node('m', 600, 0),
    ])
    graph.open('a')
    graph.open('b')
    expect(graph.tops).toEqual({ a: 0, b: 214, n: 428, m: 0 })
    // `a` and `m` become the call `f`.
    const after = [graph.node('b'), graph.node('n'), node('f', Infinity, Infinity)]
    graph.edit(after, new Map([['f', at(300, 0)]]))
    expect(graph.tops).toEqual({ b: 70, n: 284, f: 0 })
    expect(graph.node('n').home).toEqual(at(0, 140))
  })

  test('a new node with something open makes room, and stands where it was put', () => {
    const graph = new Graph(column(0, 70, 140))
    const pasted = opened(node('p', Infinity, Infinity), CONTENT)
    expect(graph.edit([...graph.nodes, pasted], new Map([['p', at(20, 30)]]))).toEqual(['p'])
    expect(graph.tops).toEqual({ a: 0, p: 30, b: 220, c: 284 })
  })

  test('opening one node and placing another', () => {
    const graph = new Graph([...column(0, 70), node('n', 600, 0)])
    const after = graph.nodes.map((n) => (n.id === 'a' ? opened(n, CONTENT) : n))
    graph.edit(after, new Map([['n', at(0, 190)]]))
    // The place that `b` is pushed to is taken by `n` in the same edit: it goes below that.
    expect(graph.tops).toEqual({ a: 0, b: 254, n: 190 })
  })

  test('something put on a vacant home meanwhile keeps the node away from it', () => {
    const graph = new Graph([...column(0, 70), node('n', 600, 0)])
    graph.open('a')
    graph.move({ n: at(10, 60) })
    graph.close('a')
    expect(graph.tops).toEqual({ a: 0, b: 214, n: 60 })
    graph.move({ n: at(600, 0) })
    expect(graph.tops).toEqual({ a: 0, b: 70, n: 0 })
  })
})

test('nodes without a place or a size take no part', () => {
  const graph = new Graph([
    ...column(0, 70),
    node('unplaced', Infinity, Infinity),
    { ...node('unmeasured', 0, 90), size: at(0, 0) },
  ])
  graph.open('a')
  expect(graph.move({ b: at(5, 214) })).toEqual(['b'])
  graph.close('a')
  expect(graph.drawn.get('unmeasured')).toEqual(at(0, 90))
  expect(graph.drawn.get('unplaced')).toEqual(at(Infinity, Infinity))
})

// === Random graphs, compared with the layout of before homes ===

/** `RUNS=4000` for the full run, which prints its numbers (with a `--testTimeout` of minutes). */
const LONG_RUN = Number(process.env['RUNS'] ?? 0)
const RUNS = LONG_RUN || 400
/** A short run is less exact, so it gets some slack. */
const SLACK = LONG_RUN >= 4000 ? { points: 0, jump: 1 } : { points: 1.5, jump: 1.25 }

/** Whether two nodes lie on each other, by more than rounding. */
function overlap(a: PlacedNode, atA: Point, b: PlacedNode, atB: Point): boolean {
  return (
    atA.x < atB.x + b.size.x - 1 &&
    atB.x < atA.x + a.size.x - 1 &&
    atA.y < atB.y + b.size.y - 1 &&
    atB.y < atA.y + a.size.y - 1
  )
}
function passes(n: PlacedNode, from: Point, to: Point, other: PlacedNode, there: Point): boolean {
  const along = (axis: 'x' | 'y', across: 'x' | 'y') => {
    const inLine = (p: Point) =>
      p[across] < there[across] + other.size[across] && there[across] < p[across] + n.size[across]
    const before = (p: Point) => p[axis] + n.bare[axis] <= there[axis]
    const after = (p: Point) => p[axis] >= there[axis] + other.bare[axis]
    return (
      inLine(from) && inLine(to) && ((before(from) && after(to)) || (after(from) && before(to)))
    )
  }
  return along('y', 'x') || along('x', 'y')
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** What a drop did to the picture. */
function judge(nodes: PlacedNode[], from: Places, to: Places, moves: Places) {
  const untouched = nodes.filter((n) => !moves.has(n.id))
  const wentFar = untouched.map((n) => distance(from.get(n.id)!, to.get(n.id)!))
  const carried = untouched.filter((_, i) => wentFar[i]! > 0.5)
  const landed = (some: PlacedNode[]) =>
    some.some((n) =>
      nodes.some(
        (other) =>
          other !== n &&
          overlap(n, to.get(n.id)!, other, to.get(other.id)!) &&
          !overlap(n, from.get(n.id)!, other, from.get(other.id)!),
      ),
    )
  return {
    elsewhere: [...moves].some(([id, place]) => distance(to.get(id)!, place) > 0.5),
    lands: landed(carried),
    overlaps: landed(nodes),
    moves: carried.length > 0,
    passes: carried.some((n) =>
      nodes.some(
        (other) =>
          other !== n && passes(n, from.get(n.id)!, to.get(n.id)!, other, to.get(other.id)!),
      ),
    ),
    jump: Math.max(0, ...wentFar),
  }
}
type Verdict = ReturnType<typeof judge>

/**
 * Columns of 5 to 20 nodes; of up to 40 in the long run. The larger ones find no more in a short run, and
 * cost three times as much. Fewer graphs than `RUNS` would make the limits a matter of luck.
 */
const columns = (random: SeededRandom) =>
  randomColumns(random, LONG_RUN ? undefined : random.int(5, 21))

/** A random graph with one to four nodes open. */
function openGraph(random: SeededRandom, makeNodes = columns) {
  const graph = new Graph(makeNodes(random))
  const ids = new Set<string>()
  const count = random.int(1, 5)
  while (ids.size < count) ids.add(`${random.int(0, graph.nodes.length)}`)
  for (const id of ids) graph.open(id, randomContent(random))
  return graph
}

type Choice = (nodes: PlacedNode[], pushed: Set<string>, random: SeededRandom) => PlacedNode[]
const one = (nodes: PlacedNode[], { int }: SeededRandom) =>
  nodes.length > 0 ? [nodes[int(0, nodes.length)]!] : []
const three: Choice = (nodes, _, { int }) => {
  const chosen = new Set<PlacedNode>()
  while (chosen.size < 3) chosen.add(nodes[int(0, nodes.length)]!)
  return [...chosen]
}
const DROPS: Record<string, { choose: Choice; far: number; jump?: number }> = {
  'a closed pushed node, a little': {
    choose: (nodes, pushed, r) =>
      one(
        nodes.filter((n) => !n.open && pushed.has(n.id)),
        r,
      ),
    far: 60,
    jump: 70,
  },
  'an open pushed node, a little': {
    choose: (nodes, pushed, r) =>
      one(
        nodes.filter((n) => n.open && pushed.has(n.id)),
        r,
      ),
    far: 60,
    jump: 210,
  },
  'any open node, a little': {
    choose: (nodes, _, r) =>
      one(
        nodes.filter((n) => n.open),
        r,
      ),
    far: 60,
    jump: 170,
  },
  'three nodes, a little': { choose: three, far: 60, jump: 130 },
  'a closed node, far': {
    choose: (nodes, _, r) =>
      one(
        nodes.filter((n) => !n.open),
        r,
      ),
    far: 800,
  },
  'an open node, far': {
    choose: (nodes, _, r) =>
      one(
        nodes.filter((n) => n.open),
        r,
      ),
    far: 800,
  },
  'three nodes, far': { choose: three, far: 800 },
}

interface Harm {
  lands: number
  moves: number
  passes: number
  overlaps: number
}
const harm = (lands: number, moves: number, passes: number, overlaps: number): Harm => ({
  ...{ lands, moves, passes, overlaps },
})
/**
 * In how many of the drops, in percent, the layout of before homes did harm: the limits for this one.
 * Measured when that layout was removed (step 10 of
 * `docs/superpowers/plans/2026-12-30-pushed-nodes-are-derived.md`), with the same random graphs: in the
 * 400 of a short run, and in 4,000.
 */
const BEFORE_HOMES: Record<'columns' | 'crowds', Record<string, { short: Harm; long: Harm }>> = {
  columns: {
    'a closed pushed node, a little': {
      short: harm(0, 56.5, 0.5, 21),
      long: harm(0.125, 68.225, 0.65, 24.2),
    },
    'an open pushed node, a little': {
      short: harm(0, 75.5, 1.25, 24),
      long: harm(0.225, 84.4, 2.225, 24.875),
    },
    'any open node, a little': {
      short: harm(0, 84, 1.25, 18),
      long: harm(0.425, 89.475, 3.075, 20.775),
    },
    'three nodes, a little': {
      short: harm(1, 73.75, 3, 31.25),
      long: harm(1.15, 73.2, 2.15, 34.675),
    },
    'a closed node, far': {
      short: harm(0.25, 35.75, 7.25, 20.25),
      long: harm(0.15, 39.825, 7.625, 22.575),
    },
    'an open node, far': {
      short: harm(0.25, 84, 58.75, 24.25),
      long: harm(0.45, 90.025, 71.325, 28.1),
    },
    'three nodes, far': {
      short: harm(4.25, 74, 38.5, 35),
      long: harm(4.125, 73.9, 40.6, 40.625),
    },
  },
  crowds: {
    'a closed pushed node, a little': {
      short: harm(0.25, 24.5, 0.75, 32.5),
      long: harm(0.15, 25.225, 0.3, 30.95),
    },
    'an open pushed node, a little': {
      short: harm(0.75, 64.75, 1, 29.5),
      long: harm(0.575, 61.65, 1.925, 27.625),
    },
    'any open node, a little': {
      short: harm(1, 67.5, 2.75, 23),
      long: harm(0.675, 70.775, 3.2, 23.4),
    },
    'three nodes, a little': {
      short: harm(4.5, 57.25, 3, 35.25),
      long: harm(4.525, 57.175, 3.375, 35.325),
    },
    'a closed node, far': {
      short: harm(0.5, 13.25, 1.75, 13),
      long: harm(0.375, 13.075, 2.4, 13.175),
    },
    'an open node, far': {
      short: harm(1, 68.5, 25.75, 20.75),
      long: harm(2.475, 71.725, 29.075, 21.575),
    },
    'three nodes, far': {
      short: harm(5.5, 57.5, 18.75, 27.75),
      long: harm(5.4, 57.55, 19.4, 26.05),
    },
  },
}

/**
 * Percentage points that the derived layout may be above that. In crowds it passes a node a little
 * more often in small drops, and leaves a few more overlaps with the dropped node itself.
 */
const ALLOWED = {
  columns: { passes: 0, overlaps: 1 },
  crowds: { passes: 0.5, overlaps: 2.5 },
}

describe.each([
  ['columns', columns],
  ['crowds', randomCrowd],
] as const)(
  'random drops in %s do no more harm than in the layout of before homes',
  (kind, makeNodes) => {
    test.each(Object.entries(DROPS))('%s', (name, { choose, far, jump }) => {
      const random = seededRandom(11)
      const verdicts: Verdict[] = []
      while (verdicts.length < RUNS) {
        const graph = openGraph(random, makeNodes)
        const { places: from, pushes } = derivePushes(graph.nodes)
        const chosen = choose(graph.nodes, new Set(pushes.map((push) => push.of)), random)
        if (chosen.length === 0) continue
        const by = at(random.int(-far, far + 1), random.int(-far, far + 1))
        const moves = new Map(
          chosen.map(({ id }) => {
            const { x, y } = from.get(id)!
            return [id, at(x + by.x, y + by.y)]
          }),
        )
        const homes = new Map(graph.nodes.map((n) => [n.id, n.home]))
        graph.edit(graph.nodes, moves)
        verdicts.push(judge(graph.nodes, from, graph.drawn, moves))
        // No other home changes than those of moved and settled nodes.
        for (const n of graph.nodes)
          if (distance(n.home, homes.get(n.id)!) > 0 && !moves.has(n.id))
            expect(n.earlier, `${name}, run ${verdicts.length}`).toBeDefined()
      }
      const percent = (what: Exclude<keyof Verdict, 'jump'>) =>
        (100 * verdicts.filter((verdict) => verdict[what]).length) / verdicts.length
      const largest = verdicts.map((v) => v.jump).sort((a, b) => a - b)[Math.floor(RUNS * 0.95)]!
      const before = BEFORE_HOMES[kind][name]![LONG_RUN ? 'long' : 'short']
      if (LONG_RUN) {
        const both = (what: keyof Harm) => `${what} ${percent(what).toFixed(1)} / ${before[what]}`
        console.log(
          `${kind}, ${name}: ${both('lands')}, ${both('overlaps')}, ${both('moves')}, ${both('passes')}, jump ${largest.toFixed(0)}`,
        )
      }
      expect(percent('elsewhere')).toBe(0)
      for (const what of ['lands', 'moves', 'passes'] as const)
        expect(percent(what), what).toBeLessThanOrEqual(
          before[what] + (what === 'passes' ? ALLOWED[kind].passes : 0) + SLACK.points,
        )
      expect(percent('overlaps')).toBeLessThanOrEqual(
        before.overlaps + ALLOWED[kind].overlaps + SLACK.points,
      )
      if (jump && kind === 'columns') expect(largest).toBeLessThanOrEqual(jump * SLACK.jump)
    })
  },
)

test('the result does not depend on the order in which the nodes are given', () => {
  const named = [node('a', 200, 350), node('b', 100, 350), node('c', 250, 210), node('d', 0, 350)]
  const graphs = [{ nodes: named, moves: new Map([['d', at(40, 290)]]), open: 'd' }]
  const random = seededRandom(31)
  while (graphs.length < 2 * RUNS) {
    const graph = openGraph(random, graphs.length % 2 ? randomCrowd : columns)
    const { id } = one(graph.nodes, random)[0]!
    const { x, y } = graph.drawn.get(id)!
    const place = at(x + random.int(-100, 101), y + random.int(-100, 101))
    graphs.push({ nodes: graph.nodes, moves: new Map([[id, place]]), open: '' })
  }
  for (const [run, { nodes, moves, open }] of graphs.entries()) {
    const given = nodes.map((n) => (n.id === open ? opened(n, CONTENT) : n))
    const shuffled = given
      .map((n) => ({ n, key: random.random() }))
      .sort((a, b) => a.key - b.key)
      .map(({ n }) => n)
    const places = (order: PlacedNode[]) =>
      [...layoutEdit(order, order, moves)].sort(([a], [b]) => (a < b ? -1 : 1))
    for (const order of [shuffled, [...given].reverse()])
      expect(places(order), `run ${run}`).toEqual(places(given))
  }
})

test('a column comes back when the nudged node is put back', () => {
  const random = seededRandom(5)
  const { int } = random
  for (let run = 0; run < RUNS; run++) {
    const tops = [0]
    while (tops.length < 10) tops.push(tops.at(-1)! + int(60, 80))
    const graph = new Graph(column(...tops))
    const index = int(0, 8)
    const [pusher, nudged] = [graph.nodes[index]!, graph.nodes[index + 1]!]
    graph.open(pusher.id, at(200, int(100, 400)))
    const { x, y } = graph.drawn.get(nudged.id)!
    graph.move({ [nudged.id]: at(x + int(-30, 31), y + int(-30, 31)) })
    graph.close(pusher.id)
    graph.move({ [nudged.id]: at(0, nudged.home.y) })
    expect(Object.values(graph.tops), `run ${run}`).toEqual(tops)
  }
})

test('after a whole session, no fewer of the untouched nodes are at their first places than in the layout of before homes', () => {
  const random = seededRandom(21)
  const { int } = random
  // What that layout did with the same sessions, measured when it was removed.
  const before = LONG_RUN ? 416 : 83
  let back = 0
  let untouched = 0
  for (let run = 0; run < (LONG_RUN ? 300 : 60); run++) {
    const graph = new Graph(randomColumns(random, int(5, 21)))
    const first = new Map(graph.nodes.map((n) => [n.id, n.home]))
    const touched = new Set<string>()
    const toggle = (id: string) => {
      if (graph.node(id).open) graph.close(id)
      else graph.open(id, randomContent(random))
    }
    for (let step = 0; step < 40; step++) {
      const { id } = graph.nodes[int(0, graph.nodes.length)]!
      if (random.random() < 0.4) {
        // At most two are open at a time.
        const open = graph.nodes.filter((n) => n.open)
        toggle(open.length === 2 ? open[int(0, 2)]!.id : id)
        continue
      }
      touched.add(id)
      const by = at(int(-60, 61), int(-60, 61))
      const { x, y } = graph.drawn.get(id)!
      const place = at(x + by.x, y + by.y)
      graph.move({ [id]: place })
      expect(distance(graph.drawn.get(id)!, place)).toBe(0)
    }
    for (const { id, open } of graph.nodes) if (open) toggle(id)
    for (const [id, home] of first) {
      if (touched.has(id)) continue
      untouched++
      if (distance(graph.drawn.get(id)!, home) < 0.5) back++
    }
  }
  if (LONG_RUN) console.log('back at their first places', back, 'of', untouched)
  expect(untouched).toBeGreaterThan(50)
  expect(back).toBeGreaterThanOrEqual(before)
})

test('a small move of one of 500 nodes, 10 open, takes no more than five times the budget of 10 ms', () => {
  const random = seededRandom(10)
  const nodes = randomColumns(random, 500).map((n, i) =>
    i % 50 === 0 ? opened(n, randomContent(random)) : n,
  )
  const { places } = derivePushes(nodes)
  const times = Array.from({ length: 41 }, (_, i) => {
    const id = `${(i * 37) % nodes.length}`
    const { x, y } = places.get(id)!
    const start = performance.now()
    layoutEdit(nodes, nodes, new Map([[id, at(x + 20, y + 20)]]))
    return performance.now() - start
  })
  // The median: a busy machine can hold up any one of them.
  expect(times.sort((a, b) => a - b)[20]).toBeLessThan(50)
})

test('a settled node that is not measured does not go back: what it would lie on is not known', () => {
  const unmeasured = { bare: at(0, 0), size: at(0, 0) }
  const [a, n, m] = [
    opened(node('a', 0, 0), CONTENT),
    { ...node('n', 0, 256), earlier: at(0, 70) },
    node('m', 900, 0),
  ]
  const graph = new Graph([a, { ...n, ...unmeasured }, m])
  expect(graph.move({ m: at(900, 90) })).toEqual(['m'])
  expect(graph.node('n').home).toEqual(at(0, 256))
})

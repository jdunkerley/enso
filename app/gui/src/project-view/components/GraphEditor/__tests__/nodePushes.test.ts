import {
  opened,
  randomColumns,
  randomContent,
  seededRandom,
  type SeededRandom,
} from '@/components/GraphEditor/__tests__/randomColumns'
import { boxAt, relayout, type LayoutNode } from '@/components/GraphEditor/nodeDisplacement'
import {
  derivePushes,
  pushDirection,
  type Point,
  type PushNode,
} from '@/components/GraphEditor/nodePushes'
import { describe, expect, test } from 'vitest'

const ROW = { x: 100, y: 32 }

function node(id: string, x: number, y: number, extra: Partial<PushNode> = {}): PushNode {
  const bare = extra.bare ?? ROW
  return { id, home: { x, y }, bare, size: bare, open: false, ...extra }
}
/** A node of 200 x 182 with its visualization. */
function open(id: string, x: number, y: number, extra: Partial<PushNode> = {}): PushNode {
  return opened(node(id, x, y, extra), { x: 200, y: 150 })
}
const at = (x: number, y: number) => ({ x, y })
const placesOf = (...nodes: PushNode[]) => Object.fromEntries(derivePushes(nodes).places)

describe('the direction of a push', () => {
  const direction = (by: PushNode, x: number, y: number) => pushDirection(by, node('n', x, y))

  test('down from the bottom edge of the row, else right from its right edge, else none', () => {
    const by = node('p', 0, 0)
    expect(direction(by, 0, 31)).toBeUndefined()
    expect(direction(by, 0, 32)).toBe('down')
    expect(direction(by, 99, 0)).toBeUndefined()
    expect(direction(by, 100, 0)).toBe('right')
    // Below and to the right: down.
    expect(direction(by, 100, 31)).toBe('right')
    expect(direction(by, 100, 32)).toBe('down')
    // Above or left of it.
    expect(direction(by, 0, -1)).toBeUndefined()
    expect(direction(by, -50, 0)).toBeUndefined()
  })

  test('a node beside a tall row goes right; one that overlaps it, a row lower, goes down', () => {
    const by = node('p', 0, 0, { bare: at(100, 64) })
    expect(direction(by, 120, 40)).toBe('right')
    expect(direction(by, 99, 31)).toBeUndefined()
    expect(direction(by, 99, 32)).toBe('down')
    expect(direction(by, 120, 64)).toBe('down')
  })

  test('what is open does not count', () => {
    expect(direction(open('p', 0, 0), 150, 0)).toBe('right')
  })
})

describe('how far a node is pushed', () => {
  test('with nothing open, not at all, also when nodes overlap', () => {
    const nodes = [node('a', 0, 0), node('b', 50, 10), node('c', 0, 40)]
    expect(placesOf(...nodes)).toEqual({ a: at(0, 0), b: at(50, 10), c: at(0, 40) })
  })

  test('clear of the open node by 32 px, or by the gap there was', () => {
    expect(placesOf(open('p', 0, 0), node('n', 0, 132)).n).toEqual(at(0, 214))
    expect(placesOf(open('p', 0, 0), node('n', 0, 52)).n).toEqual(at(0, 202))
    expect(placesOf(open('p', 0, 0), node('n', 0, 32)).n).toEqual(at(0, 182))
    expect(placesOf(open('p', 0, 0), node('n', 120, 0)).n).toEqual(at(220, 0))
  })

  test('a node that is clear by the gap stays; one a pixel nearer moves by a pixel', () => {
    expect(placesOf(open('p', 0, 0), node('n', 0, 214)).n).toEqual(at(0, 214))
    expect(placesOf(open('p', 0, 0), node('n', 0, 213)).n).toEqual(at(0, 214))
  })

  test('only a node in line at home is pushed', () => {
    // Its column begins where that of the open node ends.
    expect(placesOf(open('p', 0, 0), node('n', 200, 60)).n).toEqual(at(200, 60))
    expect(placesOf(open('p', 0, 0), node('n', 199, 60)).n).toEqual(at(199, 210))
    // The same for its row.
    expect(placesOf(open('p', 0, 0), node('n', 120, -32)).n).toEqual(at(120, -32))
    expect(placesOf(open('p', 0, 0), node('n', 120, -31)).n).toEqual(at(220, -31))
  })

  test('a node that overlaps the row of the open one at home is not pushed', () => {
    expect(placesOf(open('p', 0, 0), node('n', 40, 10)).n).toEqual(at(40, 10))
  })

  test('of two pushes the larger counts, on each axis by itself', () => {
    const below = placesOf(open('p', 0, 0), open('q', 150, 60), node('n', 100, 250))
    expect(below.n).toEqual(at(100, 274 + 150))
    const { places, pushes } = derivePushes([
      opened(node('p', 0, 0), at(300, 150)),
      opened(node('q', 40, 100, { bare: at(60, 32) }), at(300, 60)),
      node('n', 120, 100),
    ])
    expect(places.get('n')).toEqual({ x: 40 + 300 + 20, y: 214 })
    expect(pushes).toContainEqual({ by: 'p', of: 'n', dir: 'down', need: 114 })
    expect(pushes).toContainEqual({ by: 'q', of: 'n', dir: 'right', need: 240 })
  })

  test('a pushed node pushes on with its own box', () => {
    const places = placesOf(open('a', 0, 0), node('b', 0, 70), node('c', 0, 140), node('d', 0, 210))
    expect(places).toEqual({ a: at(0, 0), b: at(0, 214), c: at(0, 278), d: at(0, 342) })
  })

  test('of two open nodes in each other’s way one moves', () => {
    const places = placesOf(
      opened(node('a', 200, 0), at(300, 150)),
      opened(node('b', 0, 72), at(400, 150)),
    )
    expect(places).toEqual({ a: at(200, 0), b: at(0, 214) })
  })
})

describe('nodes that take no part', () => {
  test('an input node is not pushed, but pushes when open', () => {
    expect(placesOf(open('p', 0, 0), node('n', 0, 60, { fixed: true })).n).toEqual(at(0, 60))
    expect(placesOf(open('p', 0, 0, { fixed: true }), node('n', 0, 60)).n).toEqual(at(0, 210))
  })

  test('a node with no place or no size neither pushes nor is pushed', () => {
    const below = node('n', 0, 60)
    const unplaced = placesOf(open('p', Infinity, Infinity), below)
    expect(unplaced).toEqual({ p: at(Infinity, Infinity), n: at(0, 60) })
    expect(placesOf({ ...open('p', 0, 0), bare: at(0, 0) }, below).n).toEqual(at(0, 60))
    expect(placesOf(open('p', 0, 0), { ...below, size: at(NaN, 32) }).n).toEqual(at(0, 60))
  })
})

describe('contacts', () => {
  const pushedTo = (gap: number | null, id = 'p') =>
    placesOf(open('p', 0, 0), node('n', 0, 132, { contacts: [{ id, gap }] })).n

  test('make the gap smaller, or take the push away', () => {
    expect(pushedTo(10)).toEqual(at(0, 192))
    expect(pushedTo(0)).toEqual(at(0, 182))
    expect(pushedTo(null)).toEqual(at(0, 132))
  })

  test('never make it larger, and count only for the node they name', () => {
    expect(pushedTo(500)).toEqual(at(0, 214))
    expect(pushedTo(-5)).toEqual(at(0, 214))
    expect(pushedTo(NaN)).toEqual(at(0, 214))
    expect(pushedTo(null, 'gone')).toEqual(at(0, 214))
  })

  test('do not hold off a push by another node', () => {
    const n = node('n', 0, 250, { contacts: [{ id: 'p', gap: null }] })
    expect(placesOf(open('p', 0, 0), open('q', 0, 100), n).n).toEqual(at(0, 214 + 182 + 32))
  })
})

/** Today's layout after the node `id` is opened. */
function relayoutOnOpen(before: PushNode[], after: PushNode[], id: string): Map<string, Point> {
  const toLayout = ({ id, home, size }: PushNode): LayoutNode => ({ id, pos: home, size })
  const old = before.find((n) => n.id === id)!
  const placed = relayout(after.map(toLayout), [{ id, old: boxAt(old.home, old.size), adds: true }])
  return new Map(after.map((n) => [n.id, placed.get(n.id)?.pos ?? n.home]))
}

function openSome(nodes: PushNode[], random: SeededRandom, count: number): PushNode[] {
  const chosen = new Set(Array.from({ length: count }, () => random.int(0, nodes.length)))
  return nodes.map((n, i) => (chosen.has(i) ? opened(n, randomContent(random)) : n))
}

describe('random graphs', () => {
  test('one open node gives the picture that today’s displacement gives', () => {
    const random = seededRandom(1)
    for (let run = 0; run < 5000; run++) {
      const before = randomColumns(random)
      const index = random.int(0, before.length)
      const after = before.map((n, i) => (i === index ? opened(n, randomContent(random)) : n))
      const { places } = derivePushes(after)
      expect(places, `run ${run}`).toEqual(relayoutOnOpen(before, after, before[index]!.id))
    }
  })

  test('the order of the nodes changes nothing', () => {
    const random = seededRandom(2)
    for (let run = 0; run < 1000; run++) {
      const nodes = openSome(randomColumns(random), random, 4)
      const shuffled = nodes
        .map((n) => ({ n, key: random.random() }))
        .sort((a, b) => a.key - b.key)
        .map(({ n }) => n)
      const ofShuffled = derivePushes(shuffled).places
      for (const [id, place] of derivePushes(nodes).places)
        expect(ofShuffled.get(id), `run ${run}`).toEqual(place)
    }
  })

  test('whatever the contacts say, every node has a place, not above or left of its home', () => {
    const random = seededRandom(3)
    const { int } = random
    const gaps = [null, null, 0, 10, 32, -50, 1000, NaN, Infinity]
    for (let run = 0; run < 20_000; run++) {
      // Anywhere, on each other too.
      const nodes = Array.from({ length: 12 }, (_, i): PushNode => {
        const bare = at(int(50, 300), random.random() < 0.8 ? 32 : 64)
        const contacts = Array.from({ length: int(0, 5) }, () => ({
          id: `${int(0, 13)}`,
          gap: gaps[int(0, gaps.length)]!,
        }))
        const closed = node(`${i}`, int(0, 400), int(0, 400), { bare, contacts })
        return random.random() < 0.5 ? opened(closed, at(int(1, 500), int(1, 400))) : closed
      })
      const { places } = derivePushes(nodes)
      const bad = nodes.filter(({ id, home }) => {
        const place = places.get(id)!
        // Written so that NaN is bad.
        return !(place.x >= home.x && place.y >= home.y && place.x + place.y < Infinity)
      })
      if (bad.length > 0) expect.fail(`run ${run}: ${JSON.stringify(nodes)}`)
    }
  })

  test('500 nodes with 10 open take no more than five times the budget of 5 ms', () => {
    const random = seededRandom(4)
    const nodes = openSome(randomColumns(random, 500), random, 10)
    const times = Array.from({ length: 21 }, () => {
      const start = performance.now()
      derivePushes(nodes)
      return performance.now() - start
    })
    // The median: a busy machine can hold up any one of them.
    expect(times.sort((a, b) => a - b)[10]).toBeLessThan(25)
  })
})

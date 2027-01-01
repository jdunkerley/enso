import {
  opened,
  randomColumns,
  randomContent,
  randomCrowd,
  seededRandom,
  type SeededRandom,
} from '@/components/GraphEditor/__tests__/randomColumns'
import {
  moveToday,
  resizeToday,
  todaysNodes,
  todaysPlaces,
} from '@/components/GraphEditor/__tests__/todaysLayout'
import { isSamePlace, layoutEdit, type PlacedNode } from '@/components/GraphEditor/layoutEdit'
import type { LayoutNode } from '@/components/GraphEditor/nodeDisplacement'
import { derivePushes, type PushNode } from '@/components/GraphEditor/nodePushes'
import { solveSavedPicture, type SavedNode } from '@/components/GraphEditor/savedPicture'
import { describe, expect, test, vi } from 'vitest'

/** How many times a graph was drawn. */
const counted = vi.hoisted(() => ({ drawings: 0 }))
vi.mock('@/components/GraphEditor/nodePushes', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/components/GraphEditor/nodePushes')>()
  const counting: typeof original.derivePushes = (...args) => {
    counted.drawings++
    return original.derivePushes(...args)
  }
  return { ...original, derivePushes: counting }
})

const at = (x: number, y: number) => ({ x, y })
const ROW = at(100, 32)
const OPEN = { size: at(200, 182), open: true }

function saved(id: string, x: number, y: number, extra: Partial<SavedNode> = {}): SavedNode {
  return { id, saved: at(x, y), marked: false, bare: ROW, size: ROW, open: false, ...extra }
}

/** The nodes as they are once the solution is written. */
function converted(nodes: readonly SavedNode[]): PlacedNode[] {
  const places = solveSavedPicture(nodes)
  return nodes.map(({ saved, marked: _, displaced: __, ...node }) => ({
    ...node,
    ...(places.get(node.id) ?? { home: saved }),
  }))
}
const drawn = (nodes: readonly PlacedNode[]) => derivePushes(nodes).places
const solve = (...nodes: SavedNode[]) => Object.fromEntries(solveSavedPicture(nodes))

describe('an old layout', () => {
  test('a pushed node gets the home it was pushed from', () => {
    const displaced = { home: at(0, 70), at: at(0, 214) }
    expect(solve(saved('p', 0, 0, OPEN), saved('n', 0, 214, { displaced })).n).toEqual({
      home: at(0, 70),
      contacts: [],
      earlier: undefined,
    })
  })

  test('one that was moved since, by something that knew nothing of the push, stays', () => {
    const displaced = { home: at(0, 70), at: at(0, 214) }
    const { n } = solve(saved('p', 0, 0, OPEN), saved('n', 0, 260, { displaced }))
    expect(n).toMatchObject({ home: at(0, 260), earlier: undefined })
  })

  test('an old home that is no place is not read', () => {
    const displaced = { home: at(Infinity, 70), at: at(0, 260) }
    const { n } = solve(saved('p', 0, 0, OPEN), saved('n', 0, 260, { displaced }))
    expect(n).toEqual({ home: at(0, 260), contacts: [], earlier: undefined })
  })

  test('a node that was put beside or on something open stays there', () => {
    expect(solve(saved('p', 0, 0, OPEN), saved('n', 0, 190)).n).toMatchObject({
      home: at(0, 190),
      contacts: [{ id: 'p', gap: 8 }],
    })
    expect(solve(saved('p', 0, 0, OPEN), saved('n', 20, 100)).n).toMatchObject({
      home: at(20, 100),
      contacts: [{ id: 'p', gap: null }],
    })
  })

  test('a node that would be pushed less than it was keeps its place, and its old home to go back to', () => {
    // Pushed to 300 by something that has become smaller since.
    const displaced = { home: at(0, 70), at: at(0, 300) }
    expect(solve(saved('p', 0, 0, OPEN), saved('n', 0, 300, { displaced })).n).toEqual({
      home: at(0, 300),
      contacts: [],
      earlier: at(0, 70),
    })
  })

  test('a node above its home is not pushed there', () => {
    const displaced = { home: at(0, 300), at: at(0, 100) }
    expect(solve(saved('p', 0, 0, OPEN), saved('n', 0, 100, { displaced })).n).toMatchObject({
      home: at(0, 100),
      contacts: [{ id: 'p', gap: null }],
    })
  })

  test('directions that were saved and would make a loop now are not read (nodeDisplacement.test.ts)', () => {
    // `a` pushed `b` down from 52, and was then moved below that home.
    const nodes = [
      saved('a', 0, 300, OPEN),
      saved('b', 0, 502, { displaced: { home: at(0, 52), at: at(0, 502) } }),
    ]
    expect(drawn(converted(nodes))).toEqual(
      new Map([
        ['a', at(0, 300)],
        ['b', at(0, 502)],
      ]),
    )
  })

  test('nodes without a size or a place are at home where they were saved', () => {
    const displaced = { home: at(0, 70), at: at(0, 214) }
    const nodes = [
      saved('p', 0, 0, OPEN),
      saved('unmeasured', 0, 214, { displaced, size: at(0, 0) }),
      saved('unplaced', Infinity, Infinity),
    ]
    const places = solve(...nodes)
    expect(places.unmeasured).toEqual({ home: at(0, 214), contacts: [], earlier: at(0, 70) })
    expect(places.unplaced).toMatchObject({ home: at(Infinity, Infinity), contacts: [] })
  })

  test('the topmost node is looked at first: the ones below it may then be right', () => {
    // `a` was moved off the place that its push gave it; `b` is where the push of `a` put it.
    const nodes = [
      saved('p', 100, 0),
      saved('a', 100, 120, { ...OPEN, displaced: { home: at(100, 80), at: at(100, 120) } }),
      saved('b', 150, 320, { ...OPEN, displaced: { home: at(150, 200), at: at(150, 320) } }),
    ]
    const { a, b } = solve(...nodes)
    expect(a).toMatchObject({ home: at(100, 120), earlier: at(100, 80) })
    expect(b).toEqual({ home: at(150, 200), contacts: [{ id: 'a', gap: 18 }], earlier: undefined })
  })

  test('a saved place that is no number is none', () => {
    const { a, n } = solve(saved('a', NaN, 0, OPEN), saved('n', 0, 70), saved('b', 0, -Infinity))
    expect(a).toEqual({ home: at(Infinity, Infinity), contacts: [], earlier: undefined })
    expect(n).toMatchObject({ home: at(0, 70), contacts: [] })
  })

  test('numbers so large that they are rounded still come to an end', () => {
    const wide = { open: true, size: at(1e16, 182), bare: at(1e16, 32) }
    const nodes = [saved('p', -1e16, 0, wide), saved('n', 31, 0)]
    expect(drawn(converted(nodes)).get('n')).toEqual(at(31, 0))
    const random = seededRandom(47)
    const { int } = random
    // Also where an end is rounded by more than a gap.
    const huge = () => (random.random() < 0.5 ? 1 : -1) * 2 ** int(45, 60) + int(-40, 41)
    for (let run = 0; run < RUNS; run++) {
      const some = Array.from({ length: 5 }, (_, i) => {
        const [x, y] = [int(0, 2) ? huge() : int(-99, 99), int(0, 2) ? huge() : int(-99, 99)]
        const size = at(int(0, 2) ? Math.abs(huge()) : 200, int(0, 2) ? Math.abs(huge()) : 182)
        const displaced = { home: at(x - int(0, 90), y - int(0, 90)), at: at(x, y) }
        return saved(`${i}`, x, y, { size, open: true, ...(int(0, 2) ? { displaced } : {}) })
      })
      const picture = drawn(converted(some))
      for (const { id, saved } of some)
        expect(isSamePlace(picture.get(id), saved), `run ${run}, node ${id}`).toBe(true)
    }
  })

  test('a gap is a whole number, and never keeps more distance than there was', () => {
    const contactBelow = (bottom: number, y: number) =>
      solve(saved('p', 0, 0, { open: true, size: at(200, bottom) }), saved('n', 0, y)).n!.contacts
    expect(contactBelow(181.6, 190)).toEqual([{ id: 'p', gap: 8 }])
    expect(contactBelow(182, 182)).toEqual([{ id: 'p', gap: 0 }])
    expect(contactBelow(182.4, 182)).toEqual([{ id: 'p', gap: null }])
  })

  test('marked nodes are not solved, but push the others', () => {
    const home = saved('m', 0, 70, { marked: true, contacts: [{ id: 'p', gap: 5 }] })
    const nodes = [saved('p', 0, 0, OPEN), home, saved('n', 0, 214)]
    const places = solveSavedPicture(nodes)
    expect([...places.keys()].sort()).toEqual(['n', 'p'])
    // `m` is drawn at 187, and reaches to 219: `n` was saved on it.
    expect(places.get('n')).toMatchObject({ home: at(0, 214) })
    expect(drawn(converted(nodes)).get('n')).toEqual(at(0, 214))
    expect(drawn(converted(nodes)).get('m')).toEqual(at(0, 187))
  })
})

/** `RUNS=2000` for the long run. */
const RUNS = Number(process.env['RUNS'] ?? 300)
const TIME_LIMIT = 5_000 + 20 * RUNS

/** A graph as today's layout leaves it, and as it is read from the file. */
function oldGraph(
  random: SeededRandom,
  steps: 'opened' | 'opened and moved',
  makeNodes: (random: SeededRandom) => PushNode[] = randomColumns,
) {
  const { int } = random
  const nodes: PushNode[] = makeNodes(random)
  let today = todaysNodes(nodes)
  let last = ''
  const open = new Map<string, PushNode>()
  for (let step = 0; step < (steps === 'opened' ? 3 : 6); step++) {
    const node = nodes[int(0, nodes.length)]!
    if (steps === 'opened' || random.random() < 0.5) {
      last = node.id
      open.set(last, opened(node, randomContent(random)))
      today = resizeToday(today, last, open.get(last)!.size)
    } else {
      const { x, y } = todaysPlaces(today).get(node.id)!
      today = moveToday(today, new Map([[node.id, at(x + int(-100, 100), y + int(-100, 100))]]))
    }
  }
  const read = nodes.map((closed, i): SavedNode => {
    const { home: _, ...node } = open.get(closed.id) ?? closed
    const { pos, displaced } = today[i]!
    return { ...node, saved: pos, marked: false, displaced }
  })
  return { read, today, last }
}

function closeAll(nodes: PlacedNode[]): PlacedNode[] {
  let now = nodes
  for (const { id } of nodes.filter((node) => node.open)) {
    const after = now.map((n) => (n.id === id ? { ...n, size: n.bare, open: false } : n))
    const changes = layoutEdit(now, after)
    now = after.map((n) => ({ ...n, ...changes.get(n.id) }))
  }
  return now
}
function closeAllToday(today: LayoutNode[], nodes: readonly PlacedNode[]): LayoutNode[] {
  return nodes
    .filter((node) => node.open)
    .reduce((now, { id, bare }) => resizeToday(now, id, bare), today)
}

describe.each(['opened', 'opened and moved'] as const)('random old graphs, %s', (steps) => {
  test(
    'look as they were saved, and nodes go home as often as today',
    () => {
      const random = seededRandom(44)
      let pushed = 0
      const home = { derived: 0, today: 0 }
      for (let run = 0; run < RUNS; run++) {
        const { read, today } = oldGraph(random, steps)
        const nodes = converted(read)
        const picture = drawn(nodes)
        for (const { id, saved } of read)
          expect(isSamePlace(picture.get(id), saved), `run ${run}, node ${id}`).toBe(true)
        const after = drawn(closeAll(nodes))
        const afterToday = todaysPlaces(closeAllToday(today, nodes))
        for (const { id, displaced } of read) {
          if (!displaced) continue
          pushed++
          if (isSamePlace(after.get(id), displaced.home)) home.derived++
          if (isSamePlace(afterToday.get(id), displaced.home)) home.today++
        }
      }
      if (process.env['RUNS']) console.log(steps, home, 'of', pushed)
      expect(pushed).toBeGreaterThan(RUNS)
      expect(home.derived / pushed).toBeGreaterThan(home.today / pushed - 0.01)
    },
    TIME_LIMIT,
  )

  test(
    'half converted, keep the homes of the marked nodes, and the places of the others',
    () => {
      const random = seededRandom(45)
      for (let run = 0; run < RUNS; run++) {
        const { read } = oldGraph(random, steps)
        const places = solveSavedPicture(read)
        const half = read.map((node) => {
          if (random.random() < 0.5) return node
          const { home, contacts, earlier } = places.get(node.id)!
          return { ...node, saved: home, contacts, earlier, marked: true }
        })
        const nodes = converted(half)
        const picture = drawn(nodes)
        for (const [i, { id, marked, saved }] of half.entries())
          if (marked) expect(nodes[i]!.home).toEqual(saved)
          else expect(isSamePlace(picture.get(id), saved), `run ${run}, node ${id}`).toBe(true)
      }
    },
    TIME_LIMIT,
  )
})

test(
  'a crowd looks as it was saved too, in whatever order its nodes are read',
  () => {
    const random = seededRandom(46)
    for (let run = 0; run < RUNS; run++) {
      const { read } = oldGraph(random, 'opened and moved', randomCrowd)
      const picture = drawn(converted(read))
      for (const { id, saved } of read)
        expect(isSamePlace(picture.get(id), saved), `run ${run}, node ${id}`).toBe(true)
      const reversed = Object.fromEntries(solveSavedPicture([...read].reverse()))
      expect(reversed, `run ${run}`).toEqual(Object.fromEntries(solveSavedPicture(read)))
    }
  },
  TIME_LIMIT,
)

test('500 nodes that all have to be changed are solved without a drawing for each', () => {
  // Each was pushed by something that is gone. A round for each node would draw the graph 500 times.
  const read = Array.from({ length: 500 }, (_, i) => {
    const place = at((i % 5) * 300, 70 * i)
    const displaced = { home: at(place.x, place.y - 10), at: place }
    return saved(`${i}`, place.x, place.y, { displaced, ...(i % 25 === 0 ? OPEN : {}) })
  })
  // Counted, not timed: a round is little more than its drawing, whose time has a test of its own.
  counted.drawings = 0
  const nodes = converted(read)
  const { drawings } = counted
  const picture = drawn(nodes)
  for (const { id, saved } of read) expect(isSamePlace(picture.get(id), saved), id).toBe(true)
  expect(drawings).toBeLessThan(100)
})

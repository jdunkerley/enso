/** @file Random graphs of the usual shape, columns of nodes, from a seed. */
import type { Point, PushNode } from '@/components/GraphEditor/nodePushes'

/** A small, fast generator (mulberry32) of numbers from 0 to 1, so that a failure can be repeated. */
export function seededRandom(seed: number) {
  let state = seed
  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    random,
    /** A whole number from `min` up to, but not including, `max`. */
    int: (min: number, max: number) => min + Math.floor(random() * (max - min)),
  }
}
export type SeededRandom = ReturnType<typeof seededRandom>

/**
 * One to four columns of `count` closed nodes in all. Most nodes are about 70 px apart, one in ten is
 * two rows high, and one in five is a little to the right of its column. No two overlap.
 */
export function randomColumns({ random, int }: SeededRandom, count = int(5, 41)): PushNode[] {
  const nodes: PushNode[] = []
  const columns = Math.min(count, 1 + int(0, Math.min(4, Math.floor(count / 4) + 1)))
  let left = 0
  for (let column = 0; column < columns; column++) {
    const last = column === columns - 1
    const end = last ? count : nodes.length + Math.floor(count / columns)
    let top = int(0, 120)
    let right = left
    while (nodes.length < end) {
      const bare = { x: int(100, 320), y: random() < 0.9 ? 32 : 64 }
      const x = left + (random() < 0.2 ? int(0, 60) : 0)
      nodes.push({ id: `${nodes.length}`, home: { x, y: top }, bare, size: bare, open: false })
      right = Math.max(right, x + bare.x)
      top += bare.y + (random() < 0.8 ? 38 : int(20, 120))
    }
    left = right + int(20, 100)
  }
  return nodes
}

/**
 * Four to eleven closed nodes on a grid of 50 px: in no columns, several at one height, and close enough
 * that open ones overlap sideways.
 */
export function randomCrowd({ int }: SeededRandom): PushNode[] {
  const bare = { x: 100, y: 32 }
  return Array.from({ length: int(4, 12) }, (_, i) => {
    const home = { x: int(0, 10) * 50, y: int(0, 10) * 50 }
    return { id: `${i}`, home, bare, size: bare, open: false }
  })
}

/** The node with something of this size open on it: as wide as the wider of the two, and below it. */
export function opened(node: PushNode, content: Point): PushNode {
  const size = { x: Math.max(node.bare.x, content.x), y: node.bare.y + content.y }
  return { ...node, size, open: true }
}

/** The node taller than its row with nothing open on it, as a table being typed in. */
export function tall(node: PushNode): PushNode {
  const bare = { x: node.bare.x, y: 158 }
  return { ...node, bare, size: bare, covers: true }
}

/** The size of a visualization or a small frame. */
export function randomContent({ int }: SeededRandom): Point {
  return { x: int(200, 600), y: int(120, 420) }
}

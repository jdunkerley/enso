/**
 * @file Where nodes are drawn: at their homes, plus the pushes of the open nodes around them.
 *
 * The rules are those of `docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md`
 * ("The function"). The result depends on the homes, sizes and contacts given and on nothing else, so
 * it is computed wherever it is needed and never saved.
 */

export interface Point {
  x: number
  y: number
}

/** The gap a push keeps, unless the two nodes were closer to each other. */
export const PUSH_GAP = 32
/** A node that starts this far below the top of another is below it, however tall the other is. */
const ROW = 32
/** Pushes smaller than this are rounding errors. */
const EPS = 1e-6

/** Where the user put a node relative to another one: it can only make that one push it less. */
export interface Contact {
  /** The node that would push. */
  id: string
  /** The gap that node keeps, if that is less than it would keep; `null`: it does not push. */
  gap: number | null
}

export interface PushNode {
  id: string
  /** The top-left corner of the place where the user put it. Not finite: it has no place yet. */
  home: Point
  /** The size of its row alone. */
  bare: Point
  /** The size with what is open on it (a visualization, a frame); `bare` when nothing is. */
  size: Point
  open: boolean
  /** Never pushed (an input node). */
  fixed?: boolean | undefined
  contacts?: readonly Contact[] | undefined
}

export type PushDirection = 'down' | 'right'

/** One node keeping another away: `by` needs `of` to be at least `need` from its home. */
export interface Push {
  by: string
  of: string
  dir: PushDirection
  need: number
}

/** What differs between the two directions of a push. */
const ALONG = { down: 'y', right: 'x' } as const
const ACROSS = { down: 'x', right: 'y' } as const

/**
 * Where each node is drawn (its top-left corner), and the pushes that are in force.
 *
 * A node is pushed down only by nodes with a strictly higher home, and right only by nodes strictly
 * further left (see {@link pushDirection}), and no contact can change that. So one pass over the
 * nodes in the order of their homes settles each direction: whatever pushes a node has its final
 * place before the node is reached, and there can be no loop.
 */
export function derivePushes(nodes: readonly PushNode[]): {
  places: Map<string, Point>
  pushes: Push[]
} {
  const usable = nodes.filter(isUsable)
  const down = pushAlong('down', usable, () => false)
  // One of two nodes in each other's way moves, not both.
  const downTo = pushesByTarget(down.pushes)
  const right = pushAlong('right', usable, (by, of) => downTo.get(by.id)?.has(of.id) ?? false)
  const places = new Map<string, Point>()
  for (const { id, home } of nodes)
    places.set(id, {
      x: home.x + (right.offsets.get(id) ?? 0),
      y: home.y + (down.offsets.get(id) ?? 0),
    })
  return { places, pushes: [...down.pushes, ...right.pushes] }
}

/**
 * The direction `by` can push `of` in, from their homes; `undefined` when `of` overlaps it at home, or
 * is above or left of it. A node below is pushed down, also when it is on the right too.
 */
export function pushDirection(by: PushNode, of: PushNode): PushDirection | undefined {
  if (of.home.y >= by.home.y + by.bare.y) return 'down'
  if (of.home.x >= by.home.x + by.bare.x) return 'right'
  if (of.home.y >= by.home.y + ROW) return 'down'
  return undefined
}

/** The offsets of all nodes in one direction, and the pushes that make them. */
function pushAlong(
  dir: PushDirection,
  nodes: readonly PushNode[],
  isExempt: (by: PushNode, of: PushNode) => boolean,
) {
  const axis = ALONG[dir]
  const offsets = new Map<string, number>()
  const pushes: Push[] = []
  /** The nodes reached so far that can push (open ones, and those pushed), while they reach on. */
  let pushers: { node: PushNode; end: number }[] = []
  for (const node of inOrder(nodes, axis)) {
    // The next nodes are no nearer: a pusher that does not reach this one reaches none of them.
    pushers = pushers.filter(({ end }) => end + PUSH_GAP - node.home[axis] > EPS)
    let offset = 0
    if (!node.fixed)
      for (const { node: by, end } of pushers) {
        const need = pushNeed(dir, by, end, node)
        if (need === 0 || isExempt(by, node)) continue
        pushes.push({ by: by.id, of: node.id, dir, need })
        offset = Math.max(offset, need)
      }
    if (offset > 0) offsets.set(node.id, offset)
    if (offset > 0 || node.open)
      pushers.push({ node, end: node.home[axis] + offset + node.size[axis] })
  }
  return { offsets, pushes }
}

/** How far `by`, which is drawn to end at `end`, pushes `of` from its home; 0: it does not. */
function pushNeed(dir: PushDirection, by: PushNode, end: number, of: PushNode): number {
  if (!isInLine(dir, by, of) || pushDirection(by, of) !== dir) return 0
  const gap = pushGap(dir, by, of)
  const need = gap == null ? 0 : end + gap - of.home[ALONG[dir]]
  return need > EPS ? need : 0
}

/** How far `by`, drawn at `place`, pushes `of` from its home in this direction. */
export function pushFrom(dir: PushDirection, by: PushNode, place: Point, of: PushNode): number {
  const axis = ALONG[dir]
  const isPusher = by.open || place[axis] > by.home[axis]
  if (!isPusher || of.fixed || !isUsable(by) || !isUsable(of)) return 0
  return pushNeed(dir, by, place[axis] + by.size[axis], of)
}

/** By their homes; of two at the same place the id decides, so that the pushes too come in one order. */
function inOrder(nodes: readonly PushNode[], axis: 'x' | 'y'): PushNode[] {
  return [...nodes].sort((a, b) => a.home[axis] - b.home[axis] || (a.id < b.id ? -1 : 1))
}

/**
 * Whether the two share a column (for a push down) or a row (for a push right) at home. Judged where
 * they are drawn, a node pushed right would fall out of line with what pushes it down.
 */
function isInLine(dir: PushDirection, a: PushNode, b: PushNode): boolean {
  const axis = ACROSS[dir]
  return (
    a.home[axis] < b.home[axis] + b.size[axis] - EPS &&
    b.home[axis] < a.home[axis] + a.size[axis] - EPS
  )
}

/** The gap `by` keeps from `of`; `null` when a contact says that it does not push it. */
function pushGap(dir: PushDirection, by: PushNode, of: PushNode): number | null {
  const axis = ALONG[dir]
  const atHome = Math.max(0, of.home[axis] - by.home[axis] - by.bare[axis])
  const contact = of.contacts?.find((contact) => contact.id === by.id)
  if (contact?.gap === null) return null
  return Math.min(PUSH_GAP, atHome, usableGap(contact?.gap))
}

/** A contact's gap, or no limit when it has none that makes sense. */
function usableGap(gap: number | undefined): number {
  return gap != null && gap >= 0 ? gap : Infinity
}

/** Whether the node has a place and a size. Without them it neither pushes nor is pushed. */
export function isUsable({ home, bare, size }: PushNode): boolean {
  return Number.isFinite(home.x) && Number.isFinite(home.y) && isSize(bare) && isSize(size)
}

function isSize({ x, y }: Point): boolean {
  return x > 0 && y > 0 && Number.isFinite(x) && Number.isFinite(y)
}

/** The directions of the pushes: first by the node that is pushed, then by the one that pushes it. */
export function pushesByTarget(
  pushes: readonly Push[],
): ReadonlyMap<string, ReadonlyMap<string, PushDirection>> {
  const byTarget = new Map<string, Map<string, PushDirection>>()
  for (const { by, of, dir } of pushes) {
    let toTarget = byTarget.get(of)
    if (!toTarget) byTarget.set(of, (toTarget = new Map()))
    toTarget.set(by, dir)
  }
  return byTarget
}

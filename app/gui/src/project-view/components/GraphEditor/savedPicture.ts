/**
 * @file Reading a layout that was saved with the places where nodes were drawn, not with their homes.
 *
 * See `docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md` ("Files").
 */
import { isSamePlace, type NodePlace, type PlacedNode } from '@/components/GraphEditor/layoutEdit'
import { derivePushes, type Point, type Push } from '@/components/GraphEditor/nodePushes'

/** A node as it is saved. */
export interface SavedNode extends Omit<PlacedNode, 'home'> {
  /** Its saved position: its home when it is `marked`, else the place where it was drawn. */
  saved: Point
  /** Whether the saved position is a home. */
  marked: boolean
  /** Where it was pushed from, and the place that the push gave it, if it was pushed. */
  displaced?: { readonly home: Point; readonly at: Point } | undefined
}

/**
 * Homes, contacts and earlier homes with which every node that is not marked is drawn where it was
 * saved, by the id of the node. Marked nodes are not in the result: they keep what they have.
 *
 * It begins with the homes that nodes were pushed from, and changes as little as it can. While a node is
 * not drawn at its saved place, the first such node from the top is changed: if it is pushed too far, what
 * pushes it gets a smaller gap or none; otherwise its saved place becomes its home. Each change makes a
 * gap smaller or ends a push, or replaces a home, once: so there is an end, with every node where it was
 * saved.
 */
export function solveSavedPicture(saved: readonly SavedNode[]): Map<string, NodePlace> {
  const nodes = saved.map((node) =>
    isFinitePoint(node.saved) ? node : { ...node, saved: UNPLACED },
  )
  const solved = new Map(nodes.map((node) => [node.id, { ...node, home: firstHome(node) }]))
  const unmarked = nodes
    .filter(({ marked }) => !marked)
    .sort((a, b) => a.saved.y - b.saved.y || a.saved.x - b.saved.x || (a.id < b.id ? -1 : 1))
  for (let round = 0; ; round++) {
    const { places, pushes } = derivePushes([...solved.values()])
    const wrong = unmarked.filter(({ id, saved }) => !isSamePlace(places.get(id), saved))
    if (wrong.length === 0) break
    const change = ({ id }: SavedNode) => {
      const node = solved.get(id)!
      const canBePushedThere = node.home.x <= node.saved.x && node.home.y <= node.saved.y
      const tooFar = pushes.filter((push) => push.of === id && isBeyond(push, node))
      const contacts =
        canBePushedThere && tooFar.length > 0 ? weakened(node, tooFar, places, solved) : undefined
      if (contacts) return { ...node, contacts }
      const { home, saved } = node
      return home.x === saved.x && home.y === saved.y ?
          { ...node, contacts: without(node, tooFar) }
        : { ...node, home: saved, earlier: home }
    }
    const changed = (round < SINGLE_ROUNDS ? wrong.slice(0, 1) : independent(wrong, pushes)).map(
      change,
    )
    for (const node of changed) solved.set(node.id, node)
  }
  return new Map(
    unmarked.map(({ id }) => {
      const { home, contacts = [], earlier } = solved.get(id)!
      return [id, { home, contacts, earlier }]
    }),
  )
}

type Solved = SavedNode & PlacedNode

/**
 * So many rounds change one node each, which keeps the most homes. A large graph with many moved nodes
 * can take hundreds of rounds, of a few milliseconds each: the later ones change all the nodes they can.
 */
const SINGLE_ROUNDS = 50
const UNPLACED: Point = { x: Infinity, y: Infinity }

/** The wrong nodes that no other wrong node pushes; the topmost one, if there is none. */
function independent(wrong: readonly SavedNode[], pushes: readonly Push[]): readonly SavedNode[] {
  const ids = new Set(wrong.map(({ id }) => id))
  const pushed = new Set(pushes.filter(({ by }) => ids.has(by)).map(({ of }) => of))
  const free = wrong.filter(({ id }) => !pushed.has(id))
  return free.length > 0 ? free : wrong.slice(0, 1)
}

function isFinitePoint({ x, y }: Point): boolean {
  return Number.isFinite(x) && Number.isFinite(y)
}

/** Where the solution begins. A node that is not where the push put it was moved by something else. */
function firstHome({ saved, marked, displaced }: SavedNode): Point {
  if (marked || !displaced || !isSamePlace(saved, displaced.at)) return saved
  return isFinitePoint(displaced.home) ? displaced.home : saved
}

/** Whether the push takes the node past its saved place, by a pixel or more. */
function isBeyond({ dir, need }: Push, { home, saved }: Solved): boolean {
  const axis = dir === 'down' ? 'y' : 'x'
  return home[axis] + need - saved[axis] >= 1
}

/**
 * The node's contacts, with gaps that let it be at its saved place in spite of `pushes`. `undefined`
 * when none of them gets smaller, which only rounding can bring about, with huge numbers.
 */
function weakened(
  node: Solved,
  pushes: readonly Push[],
  places: ReadonlyMap<string, Point>,
  nodes: ReadonlyMap<string, Solved>,
) {
  const contacts = new Map((node.contacts ?? []).map(({ id, gap }) => [id, gap]))
  let isWeaker = false
  for (const { by, dir } of pushes) {
    const axis = dir === 'down' ? 'y' : 'x'
    // The end as `derivePushes` has it: with huge numbers another order of these gives another result.
    const end = places.get(by)![axis] + nodes.get(by)!.size[axis]
    const distance = Math.floor(node.saved[axis] - end)
    const gap = distance >= 0 ? distance : null
    const old = contacts.get(by)
    if (gap != null && old != null && gap >= old) continue
    contacts.set(by, gap)
    isWeaker = true
  }
  return isWeaker ? toContacts(contacts) : undefined
}

/** The node's contacts, with none of `pushes` in force any more. */
function without(node: Solved, pushes: readonly Push[]) {
  const contacts = new Map((node.contacts ?? []).map(({ id, gap }) => [id, gap]))
  for (const { by } of pushes) contacts.set(by, null)
  return toContacts(contacts)
}

function toContacts(gaps: ReadonlyMap<string, number | null>) {
  return Array.from(gaps, ([id, gap]) => ({ id, gap }))
}

/**
 * @file What one edit of the layout changes: the homes of the nodes it places, and of those that
 * would otherwise land on one another.
 *
 * The rules are those of `docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md`
 * ("Drops, settling and going back"). The steps have the names they have there.
 */
import {
  derivePushes,
  isUsable,
  PUSH_GAP,
  pushesByTarget,
  type Contact,
  type Point,
  type Push,
  type PushDirection,
  type PushNode,
} from '@/components/GraphEditor/nodePushes'

export interface PlacedNode extends PushNode {
  /** The home it had before it was settled, to go back to. */
  earlier?: Point | undefined
}

/** What is saved of a node's place. */
export interface NodePlace {
  home: Point
  contacts: readonly Contact[]
  earlier: Point | undefined
}

/** Boxes that overlap by less than this do not: homes are whole pixels, sizes and pushes are not. */
const TOLERANCE = 1

/**
 * The places that an edit changes, by node; empty when it changes none.
 *
 * `before` and `after` are the nodes of the graph on each side of the edit: a removed node is only in
 * `before`, a new one only in `after`, and one that is opened, resized or closed differs in its size.
 * `placed` has the places where nodes were put, moved ones and new ones, as they are to be drawn. It is
 * one call for one edit: the result is worked out from the graph before all of it.
 */
export function layoutEdit(
  before: readonly PlacedNode[],
  after: readonly PlacedNode[],
  placed: ReadonlyMap<string, Point> = new Map(),
): Map<string, NodePlace> {
  const edit = new LayoutEdit(before, after)
  if (!edit.changesAnything(placed)) return new Map()
  edit.place(placed)
  edit.forgetOpened()
  if (placed.size > 0 || edit.closesAnything()) {
    do edit.answerPushes()
    while (edit.settle())
    edit.goBack()
  }
  edit.dropIdleContacts()
  return edit.changes()
}

/** The graph while an edit is worked out. */
class LayoutEdit {
  private readonly before: ReadonlyMap<string, PlacedNode>
  private readonly drawnBefore: ReadonlyMap<string, Point>
  /** The pushes that were in force before the edit. */
  private readonly pushesBefore: ReadonlyMap<string, ReadonlyMap<string, PushDirection>>
  private readonly original: readonly PlacedNode[]
  /** As the edit leaves them: only their places are changed here. */
  private readonly nodes: Map<string, PlacedNode>
  /** The nodes the user put somewhere, and those that are settled: nothing moves them any more. */
  private readonly fixedNow = new Set<string>()
  /** Of these, the nodes that the user moved, new ones not included. */
  private readonly moved = new Set<string>()
  private drawn: ReadonlyMap<string, Point>
  private pushes: readonly Push[]
  /** {@link pushes} by the pushed node, once it is asked for. */
  private directions: ReturnType<typeof pushesByTarget> | undefined

  constructor(before: readonly PlacedNode[], after: readonly PlacedNode[]) {
    this.before = byId(before)
    const picture = derivePushes(before)
    this.drawnBefore = picture.places
    this.pushesBefore = pushesByTarget(picture.pushes)
    this.original = after
    this.nodes = byId(after)
    ;({ places: this.drawn, pushes: this.pushes } = derivePushes(after))
  }

  /** Whether the edit moves, adds, removes, opens, closes or resizes a node. */
  changesAnything(placed: ReadonlyMap<string, Point>): boolean {
    if (this.before.size !== this.nodes.size) return true
    for (const [id, place] of placed) if (!isSamePlace(place, this.drawnBefore.get(id))) return true
    return this.original.some((node) => {
      const old = this.before.get(node.id)
      return old?.open !== node.open || old.size.x !== node.size.x || old.size.y !== node.size.y
    })
  }

  closesAnything(): boolean {
    return [...this.before.values()].some(({ id, open }) => {
      const now = this.nodes.get(id)
      return !now || (open && !now.open)
    })
  }

  /** The placed nodes are at home where they were put, whatever is around them. */
  place(placed: ReadonlyMap<string, Point>) {
    for (const [id, place] of placed) {
      if (!this.nodes.has(id)) continue
      this.fixedNow.add(id)
      if (this.before.has(id)) this.moved.add(id)
      this.change(id, { home: rounded(place), contacts: [], earlier: undefined })
    }
    this.forgetContactsWith((id) => placed.has(id))
    this.redraw()
  }

  /** A node that is opened makes room as one opened for the first time. */
  forgetOpened() {
    this.forgetContactsWith((id) => {
      const old = this.before.get(id)
      return old != null && !old.open && this.nodes.get(id)?.open === true
    })
    this.redraw()
  }

  /**
   * Contacts for the nodes that must stay where they are put, and for those that a moved node reaches
   * without having pushed them before: moved by hand, it pushes nothing new. Each round makes a gap
   * smaller or ends a push, so there is a last one.
   */
  answerPushes() {
    for (;;) {
      let answered = false
      for (const push of this.pushes) {
        if (this.fixedNow.has(push.of)) this.setContact(push, this.gapTo(push))
        else if (this.moved.has(push.by) && !this.directionBefore(push)) this.setContact(push, null)
        else continue
        answered = true
      }
      if (!answered) return
      this.redraw()
    }
  }

  /**
   * Settle nodes that the edit would draw where they do not belong, from the top: such a node stays
   * where it was drawn, and that is its home now. Returns whether there was one.
   *
   * Settling a node changes the picture for those below it. To draw the graph again after each would
   * take one round for every node of a long column, so a round goes on while each next node is out of
   * place as well, and ends at the first that is not: that one, and those after it, are looked at again
   * in the new picture.
   */
  settle(): boolean {
    const carried = [...this.nodes.values()]
      .filter((node) => this.isCarriedAlong(node.id))
      .sort((a, b) => this.drawnBefore.get(a.id)!.y - this.drawnBefore.get(b.id)!.y)
    const drawn = new Map(this.drawn)
    this.drawn = drawn
    let settled = false
    for (const node of carried) {
      if (!this.isOutOfPlace(node)) {
        if (settled) break
        continue
      }
      const home = rounded(this.freePlaceFor(node))
      this.fixedNow.add(node.id)
      this.change(node.id, { home, contacts: [], earlier: node.earlier ?? node.home })
      drawn.set(node.id, home)
      settled = true
    }
    if (settled) this.redraw()
    return settled
  }

  /** Whether the edit draws the node somewhere else, though the user did not move it. */
  private isCarriedAlong(id: string): boolean {
    const was = this.drawnBefore.get(id)
    return was != null && !this.fixedNow.has(id) && !isSamePlace(was, this.drawn.get(id))
  }

  private isOutOfPlace(node: PlacedNode): boolean {
    const was = this.drawnBefore.get(node.id)!
    const now = this.drawn.get(node.id)!
    // Whether it changes sides with a placed node that pushed it, or is pushed another way by it.
    for (const by of this.pushesBefore.get(node.id)?.keys() ?? [])
      if (
        this.fixedNow.has(by) &&
        (this.isTurned(by, node.id) ||
          passes(node, was, now, this.nodes.get(by)!, this.drawn.get(by)!))
      )
        return true
    return this.inTheWay(node, now) != null
  }

  private isTurned(by: string, of: string): boolean {
    const now = this.directionsNow().get(of)?.get(by)
    return now != null && now !== this.directionBefore({ by, of })
  }

  private directionsNow() {
    return (this.directions ??= pushesByTarget(this.pushes))
  }

  private directionBefore({ by, of }: Pick<Push, 'by' | 'of'>): PushDirection | undefined {
    return this.pushesBefore.get(of)?.get(by)
  }

  /**
   * What the node would lie on at `place`, though it was clear of it before the edit. Only a node that
   * stays there counts: one that is carried along itself may still go away.
   */
  private inTheWay(node: PlacedNode, place: Point): PlacedNode | undefined {
    if (!isUsable(node)) return undefined
    for (const other of this.nodes.values())
      if (
        other.id !== node.id &&
        overlap(node, place, other, this.drawn.get(other.id)!) &&
        !this.isCarriedAlong(other.id) &&
        !this.overlappedBefore(node.id, other.id)
      )
        return other
    return undefined
  }

  private overlappedBefore(a: string, b: string): boolean {
    const nodeA = this.before.get(a)
    const nodeB = this.before.get(b)
    if (!nodeA || !nodeB) return false
    return overlap(nodeA, this.drawnBefore.get(a)!, nodeB, this.drawnBefore.get(b)!)
  }

  /** Where the node was drawn before the edit; beside or below what is in the way there. */
  private freePlaceFor(node: PlacedNode): Point {
    let place = this.drawnBefore.get(node.id)!
    for (;;) {
      const other = this.inTheWay(node, place)
      if (!other) return place
      const { x, y } = this.drawn.get(other.id)!
      const right = x + other.size.x + PUSH_GAP
      const pushedRight = this.directionBefore({ by: other.id, of: node.id }) === 'right'
      // Never back to where it was: each step goes further right or down.
      place =
        pushedRight && right > place.x ?
          { x: right, y: place.y }
        : { x: place.x, y: y + other.size.y + PUSH_GAP }
    }
  }

  /** Nodes settled by an earlier edit return to the homes they had, where nothing speaks against it. */
  goBack() {
    const settled = [...this.nodes.values()]
      .filter(({ id, earlier }) => earlier && !this.fixedNow.has(id))
      .sort((a, b) => a.earlier!.y - b.earlier!.y)
      .map(({ id }) => id)
    // One that returns can make way for another.
    while (settled.length > 0) {
      const index = settled.findIndex((id) => this.tryGoBack(id))
      if (index < 0) return
      settled.splice(index, 1)
    }
  }

  private tryGoBack(id: string): boolean {
    const saved = new Map(this.nodes)
    const { drawn, pushes } = this
    const home = this.nodes.get(id)!.earlier!
    this.change(id, { home, contacts: [], earlier: undefined })
    this.forgetContactsWith((other) => other === id)
    this.redraw()
    if (isSamePlace(home, this.drawn.get(id)) && this.isGoodStep(id, drawn)) return true
    for (const [id, node] of saved) this.nodes.set(id, node)
    this.drawn = drawn
    this.pushes = pushes
    this.directions = undefined
    return false
  }

  /** Whether the graph may be drawn as it is now, instead of as `drawn`, for `returning` to go home. */
  private isGoodStep(returning: string, drawn: ReadonlyMap<string, Point>): boolean {
    for (const node of this.nodes.values()) {
      const was = drawn.get(node.id)!
      const now = this.drawn.get(node.id)!
      if (isSamePlace(was, now) || !isUsable(node)) continue
      if (this.fixedNow.has(node.id)) return false
      for (const other of this.nodes.values()) {
        if (other.id === node.id) continue
        const otherNow = this.drawn.get(other.id)!
        const isNew = () =>
          node.id === returning || !overlap(node, was, other, drawn.get(other.id)!)
        if (overlap(node, now, other, otherNow) && isNew()) return false
        if (passes(node, was, now, other, otherNow)) return false
      }
    }
    return true
  }

  /** A contact has no reason left when the node it names is gone, or closed and at home. */
  dropIdleContacts() {
    this.forgetContactsWith((id) => {
      const node = this.nodes.get(id)
      return !node || (!node.open && isSamePlace(node.home, this.drawn.get(id)))
    })
  }

  changes(): Map<string, NodePlace> {
    const changes = new Map<string, NodePlace>()
    for (const node of this.original) {
      const { home, contacts = [], earlier } = this.nodes.get(node.id)!
      const isChanged =
        !isSamePoint(home, node.home) ||
        !isSamePoint(earlier, node.earlier) ||
        !areSameContacts(contacts, node.contacts ?? [])
      if (isChanged) changes.set(node.id, { home, contacts, earlier })
    }
    return changes
  }

  private change(id: string, place: Partial<NodePlace>) {
    this.nodes.set(id, { ...this.nodes.get(id)!, ...place })
  }

  private redraw() {
    this.directions = undefined
    ;({ places: this.drawn, pushes: this.pushes } = derivePushes([...this.nodes.values()]))
  }

  /** The gap that lets a node stay at home: its distance from the pusher, as far as that is drawn. */
  private gapTo({ by, of, dir }: Push): number | null {
    const axis = dir === 'down' ? 'y' : 'x'
    const pusher = this.nodes.get(by)!
    const end = this.drawn.get(by)![axis] + pusher.size[axis]
    const distance = this.nodes.get(of)!.home[axis] - end
    return distance >= 0 ? Math.min(PUSH_GAP, Math.floor(distance)) : null
  }

  private setContact({ by, of }: Push, gap: number | null) {
    const others = (this.nodes.get(of)!.contacts ?? []).filter(({ id }) => id !== by)
    this.change(of, { contacts: [...others, { id: by, gap }] })
  }

  private forgetContactsWith(isForgotten: (id: string) => boolean) {
    for (const { id, contacts } of this.nodes.values())
      if (contacts?.some((contact) => isForgotten(contact.id)))
        this.change(id, { contacts: contacts.filter((contact) => !isForgotten(contact.id)) })
  }
}

function byId(nodes: readonly PlacedNode[]): Map<string, PlacedNode> {
  return new Map(nodes.map((node) => [node.id, node]))
}

function rounded({ x, y }: Point): Point {
  return { x: Math.round(x), y: Math.round(y) }
}

/** Whether two places are the same to the eye. */
export function isSamePlace(a: Point | undefined, b: Point | undefined): boolean {
  if (!a || !b) return a === b
  if (isSamePoint(a, b)) return true
  return Math.abs(a.x - b.x) < TOLERANCE && Math.abs(a.y - b.y) < TOLERANCE
}

function isSamePoint(a: Point | undefined, b: Point | undefined): boolean {
  return a?.x === b?.x && a?.y === b?.y
}

function areSameContacts(a: readonly Contact[], b: readonly Contact[]): boolean {
  return a.length === b.length && a.every(({ id, gap }, i) => id === b[i]!.id && gap === b[i]!.gap)
}

function overlap(a: PushNode, atA: Point, b: PushNode, atB: Point): boolean {
  return (
    atA.x < atB.x + b.size.x - TOLERANCE &&
    atB.x < atA.x + a.size.x - TOLERANCE &&
    atA.y < atB.y + b.size.y - TOLERANCE &&
    atB.y < atA.y + a.size.y - TOLERANCE &&
    isUsable(a) &&
    isUsable(b)
  )
}

/** Whether a node that goes from `from` to `to` changes sides with another one in its column. */
function passes(node: PushNode, from: Point, to: Point, other: PushNode, at: Point): boolean {
  const sharesColumn = ({ x }: Point) => x < at.x + other.size.x && at.x < x + node.size.x
  if (!sharesColumn(from) || !sharesColumn(to)) return false
  const isAbove = ({ y }: Point) => y + node.bare.y <= at.y
  const isBelow = ({ y }: Point) => y >= at.y + other.bare.y
  return (isAbove(from) && isBelow(to)) || (isBelow(from) && isAbove(to))
}

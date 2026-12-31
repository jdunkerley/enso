/**
 * @file Keeps the nodes around a node with its arguments in rows clear of it as it opens, closes and
 * changes size.
 */
import {
  FRAME_SHRINK_SETTLE_MS,
  useFrameRelayout,
} from '$/providers/openedProjects/graph/frameRelayout'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Vec2 } from '@/util/data/vec2'
import { onScopeDispose, shallowReactive, watch } from 'vue'

/** How long a step is held for the nodes to be measured. They are within a frame or two. */
export const ACTION_TIMEOUT_MS = 500
/** How long after a node is selected (or no longer is) its width may change for that alone. */
export const SELECTION_SETTLE_MS = 500
/**
 * How long after its first measurement a node that was not opened here may still get the rest of its
 * rows and widgets, as the engine answers for it: until then it is where the graph stands.
 */
export const ARRIVAL_MS = 5000
/** How long after an undo or redo a node's size may change for it: until it is drawn. */
export const RESTORED_MS = 500
/** Sizes closer than this are the same: measurements are fractional. */
const EPS = 0.5

export interface RowsRelayoutDeps {
  /** The nodes in rows that are laid out by themselves: not those in a frame. */
  openNodes(): Iterable<NodeId>
  /** Whether the node is in rows; `undefined` when there is no such node. */
  isOpen(id: NodeId): boolean | undefined
  /**
   * The node's measured size as it is now, in rows or on one line; `undefined` while it has not been
   * measured since that changed.
   */
  measuredSize(id: NodeId): Vec2 | undefined
  /** Whether the engine has answered for the node's call: until then, rows may still come. */
  isSettled(id: NodeId): boolean
  /** Whether the node is the only selected one, and so shows its details. */
  isSoleSelected(id: NodeId): boolean
  /**
   * Lay the graph out for these sizes (`undefined`: on one line, by something that brought its own
   * layout, or gone), from {@link useRowsRelayout}'s `laidOutSize`, and `record` them. An `action`
   * is the user's: its undo step is held open. A `derived` layout follows from measurements.
   * Returns whether anything moved.
   */
  layOut(sizes: ReadonlyMap<NodeId, Vec2 | undefined>, how: 'action' | 'derived'): boolean
  holdStep(): () => void
}

/** Something the user did to the rows of some nodes, until these are measured. */
interface Action {
  nodes: Set<NodeId>
  /** End the action's undo step. */
  release: () => void
  timer: ReturnType<typeof setTimeout>
}

function near(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS
}

/**
 * Lays the graph out around the open nodes. What the user does (`begin`) is laid out once the nodes
 * are measured, inside the undo step of the action, which is held open until then. Everything else is
 * as for a function frame, and is `useFrameRelayout`'s: a later change of size is laid out off the
 * undo stack, a shrinking one after a pause; and the first size of a node this client has not laid
 * out (loaded, opened by another client) is where the graph stands.
 *
 * So is the size after an undo or redo: these bring back the positions with the rows. Not for a node
 * that has made room off the undo stack, since they do not bring that back: it makes room again.
 *
 * Known limits, a frame's too: a node that grew after its opening pushed off the undo stack, so undo
 * can skip a move of a node it pushed, and a redo of the opening may push that node only once this
 * one is measured.
 */
export function useRowsRelayout(deps: RowsRelayoutDeps) {
  const pending = shallowReactive(
    new Map<NodeId, { old: Vec2 | undefined; open: boolean; action: Action }>(),
  )
  const sizes = useSizesWithoutSelection(deps)
  const arrival = useArrival(deps)
  /** The nodes that have made room off the undo stack. */
  const movedOffStack = new Set<NodeId>()
  let restoredAt = -Infinity
  /** The nodes the user edited since: their size is not the restored one. */
  const editedSince = new Set<NodeId>()
  /** Whether the graph is as an undo or redo brought it back, this size of the node included. */
  function isRestored(id: NodeId, old: Vec2 | undefined, size: Vec2): boolean {
    if (movedOffStack.has(id) || editedSince.has(id)) return false
    const waited = old ? pauseFor(old, size) : 0
    return Date.now() - restoredAt <= RESTORED_MS + waited
  }

  /** The size nodes were laid out with when they left the graph: the user entered a function. */
  const left = new Map<NodeId, Vec2>()

  const seenOpen = new Set<NodeId>()
  /**
   * The open nodes, and those that are no longer but not measured on one line yet: how wide they are
   * now decides what they still push.
   */
  function openNodes(): Set<NodeId> {
    const ids = new Set([...pending.keys(), ...deps.openNodes()])
    for (const id of ids) seenOpen.add(id)
    for (const id of seenOpen) {
      if (ids.has(id)) continue
      if (deps.isOpen(id) === false && deps.measuredSize(id) == null) ids.add(id)
      else seenOpen.delete(id)
    }
    return ids
  }

  const relayout = useFrameRelayout({
    openHosts: openNodes,
    isMeasured: (id) =>
      !pending.has(id) &&
      deps.measuredSize(id) != null &&
      (deps.isSettled(id) || arrival.hasEnded(id)),
    frameSize: sizes.get,
    layOut(changes) {
      const moving = new Map<NodeId, Vec2 | undefined>()
      for (const [id, size] of changes) {
        let old = relayout.laidOutSize(id)
        if (size == null && old && deps.isOpen(id) === undefined) left.set(id, old)
        else if (size && !old && left.has(id)) {
          // Back: the nodes around it are where they were.
          old = left.get(id)!
          relayout.record(id, old)
          left.delete(id)
        }
        const isWhereItStands =
          size != null &&
          ((old != null && near(old, size)) ||
            isRestored(id, old, size) ||
            (old != null && !arrival.hasEnded(id) && arrival.isArriving(id, old, size)))
        if (isWhereItStands) relayout.record(id, size)
        else moving.set(id, size)
      }
      layOut(moving, 'derived')
    },
  })

  function layOut(sizes: ReadonlyMap<NodeId, Vec2 | undefined>, how: 'action' | 'derived') {
    if (sizes.size === 0) return
    for (const id of sizes.keys()) arrival.end(id)
    if (deps.layOut(sizes, how) && how === 'derived')
      for (const id of sizes.keys()) {
        movedOffStack.add(id)
        // It did not leave with the nodes around it: they have moved since.
        left.delete(id)
      }
  }

  function laidOutSize(id: NodeId): Vec2 | undefined {
    return pending.get(id)?.old ?? relayout.laidOutSize(id)
  }

  /** Whether there is nothing more to wait for: the node is measured, or it is not as it was put. */
  function isReady(id: NodeId): boolean {
    const node = pending.get(id)
    if (node == null || deps.isOpen(id) !== node.open) return true
    const size = sizes.get(id)
    return size != null && !(node.old && near(node.old, size))
  }

  /** Lay out what the action changed, and end its undo step. */
  function finish(action: Action) {
    clearTimeout(action.timer)
    try {
      const measured = new Map<NodeId, Vec2 | undefined>()
      for (const id of action.nodes) {
        const { old, open } = pending.get(id)!
        // Undone meanwhile (or gone): what undid it brought the positions back.
        if (deps.isOpen(id) !== open) continue
        const size = sizes.get(id)
        if (size != null) {
          if (!old || !near(old, size)) measured.set(id, size)
        } else if (open && relayout.laidOutSize(id) == null) {
          arrival.end(id)
          relayout.expectLayout(id)
        }
      }
      layOut(measured, 'action')
    } finally {
      for (const id of action.nodes) pending.delete(id)
      action.nodes.clear()
      action.release()
    }
  }

  const actions = () => new Set(Array.from(pending.values(), ({ action }) => action))
  watch(
    () => [...actions()].filter(({ nodes }) => [...nodes].every(isReady)),
    (ready) => ready.forEach(finish),
  )
  onScopeDispose(() => {
    for (const action of actions()) {
      clearTimeout(action.timer)
      action.release()
    }
  })

  return {
    /** The size the graph was last laid out with, for a node in rows (and until its closing is). */
    laidOutSize,
    /** Record that the layout was given this size for the node (`undefined`: on one line). */
    record: relayout.record,
    /**
     * The user is about to open or close these nodes, or a call inside them (`open` is whether the
     * nodes are in rows afterwards). Call it before the change is written: the step is held from here.
     */
    begin(ids: Iterable<NodeId>, open: boolean) {
      const nodes = new Set(ids)
      if (nodes.size === 0) return
      const action: Action = {
        nodes,
        release: deps.holdStep(),
        timer: setTimeout(() => finish(action), ACTION_TIMEOUT_MS),
      }
      for (const id of nodes) {
        const old = laidOutSize(id) ?? deps.measuredSize(id)
        const earlier = pending.get(id)?.action
        pending.set(id, { old, open, action })
        left.delete(id)
        // Taken over from an action not drawn yet: the steps overlap, and are one.
        earlier?.nodes.delete(id)
        if (earlier?.nodes.size === 0) finish(earlier)
      }
    },
    /** To be called when an undo or redo has changed the graph. */
    restored() {
      restoredAt = Date.now()
      editedSince.clear()
    },
    /** The user changed the code of these nodes: what is measured of them from here on is theirs. */
    edited(ids: Iterable<NodeId>) {
      for (const id of ids) {
        arrival.end(id)
        editedSince.add(id)
        sizes.edited(id)
      }
    },
  }
}

/** How long a change from `old` to `size` waited: a smaller size is laid out after a pause. */
function pauseFor(old: Vec2, size: Vec2): number {
  return size.x > old.x + EPS || size.y > old.y + EPS ? 0 : FRAME_SHRINK_SETTLE_MS
}

/** Which open nodes are still being loaded, or drawn after another client opened them. */
function useArrival(deps: Pick<RowsRelayoutDeps, 'openNodes' | 'measuredSize' | 'isSettled'>) {
  /** When each open node was first measured, the engine having answered for it. */
  const arrived = new Map<NodeId, number>()
  /** The nodes laid out in this session: however they open again, their size is this client's. */
  const ended = new Set<NodeId>()
  watch(
    () =>
      Array.from(deps.openNodes(), (id) => ({
        id,
        measured: deps.measuredSize(id) != null && deps.isSettled(id),
      })),
    (nodes) => {
      for (const { id, measured } of nodes)
        if (measured && !arrived.has(id)) arrived.set(id, Date.now())
      const open = new Set(nodes.map(({ id }) => id))
      for (const id of [...arrived.keys()]) if (!open.has(id)) arrived.delete(id)
    },
    { immediate: true },
  )
  return {
    /** Whether the change of size is still part of the node's arrival. */
    isArriving(id: NodeId, old: Vec2, size: Vec2): boolean {
      const at = arrived.get(id)
      if (at == null) return false
      return Date.now() - at <= ARRIVAL_MS + pauseFor(old, size)
    },
    hasEnded: (id: NodeId) => ended.has(id),
    end: (id: NodeId) => void ended.add(id),
  }
}

/**
 * The measured sizes of nodes in rows, without what only selecting them changes: a width (a kind's
 * button, a nested call's ＋), right after the selection changes. Their height never does. So sizes
 * measured in different selection states can be compared.
 */
export function useSizesWithoutSelection(
  deps: Pick<RowsRelayoutDeps, 'isOpen' | 'measuredSize' | 'isSoleSelected'> & {
    /** A node that was selected when it was first measured takes its width once it no longer is. */
    unselectedCounts?: boolean
  },
) {
  const nodes = new Map<
    NodeId,
    { selected: boolean; wasSelected: boolean; changedAt: number; extraWidth: number; size: Vec2 }
  >()
  const editedAt = new Map<NodeId, number>()
  return {
    get(id: NodeId): Vec2 | undefined {
      const measured = deps.measuredSize(id)
      if (measured == null || !deps.isOpen(id)) {
        nodes.delete(id)
        return measured
      }
      const selected = deps.isSoleSelected(id)
      let node = nodes.get(id)
      if (node == null) {
        node = {
          ...{ selected, wasSelected: selected, changedAt: -Infinity },
          ...{ extraWidth: 0, size: measured },
        }
        nodes.set(id, node)
      }
      // Selected and edited at once, no telling which made the node wider: the edit, to be safe.
      const isEdited = Date.now() - (editedAt.get(id) ?? -Infinity) <= SELECTION_SETTLE_MS
      if (node.selected !== selected) {
        node.selected = selected
        node.changedAt = Date.now()
        if (selected) node.wasSelected = false
        if (isEdited) node.extraWidth = 0
      }
      const settling = Date.now() - node.changedAt <= SELECTION_SETTLE_MS && !isEdited
      if (deps.unselectedCounts && node.wasSelected && !selected) {
        node.size = measured
        if (!settling) node.wasSelected = false
        return measured
      }
      if (settling && Math.abs(measured.y - node.size.y) <= EPS)
        node.extraWidth = measured.x - node.size.x
      node.size = new Vec2(measured.x - node.extraWidth, measured.y)
      return node.size
    },
    /** The user edited the node: what changes from here on is not for the selection. */
    edited: (id: NodeId) => void editedAt.set(id, Date.now()),
  }
}

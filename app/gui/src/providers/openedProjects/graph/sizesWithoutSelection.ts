/** @file The measured sizes of nodes, without what only selecting them changes. */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Vec2 } from '@/util/data/vec2'

/** How long after a node is selected (or no longer is) its width may change for that alone. */
export const SELECTION_SETTLE_MS = 500
/** Sizes closer than this are the same: measurements are fractional. */
const EPS = 0.5

export interface SizesDeps {
  /** Whether the node has the form (in rows, on one line) whose sizes are asked for. */
  isOpen(id: NodeId): boolean
  measuredSize(id: NodeId): Vec2 | undefined
  /** Whether the node is the only selected one, and so shows its details. */
  isSoleSelected(id: NodeId): boolean
}

/**
 * The measured sizes of nodes, without what only selecting them changes: a width (a kind's
 * button, a nested call's ＋), right after the selection changes. Their height never does. So sizes
 * measured in different selection states can be compared. A node that was selected when it was first
 * measured takes its width once it no longer is.
 */
export function useSizesWithoutSelection(deps: SizesDeps) {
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
      if (node.wasSelected && !selected) {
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

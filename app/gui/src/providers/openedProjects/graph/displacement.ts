/** @file Lays the graph out around a node that changed size: the graph store's side of `nodeDisplacement`. */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { visualizationSize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import {
  boxAt,
  relayout,
  type Box,
  type Change,
  type Displaced,
  type LayoutNode,
} from '@/components/GraphEditor/nodeDisplacement'
import type { Opt } from '@/util/data/opt'
import { Vec2 } from '@/util/data/vec2'
import type { DeepReadonly, MutableModule, NodeDisplacementMetadata } from 'ydoc-shared/ast'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

/** A node as the layout sees it. */
export interface DisplacementNode {
  id: NodeId
  position: Vec2
  vis: Opt<VisualizationMetadata>
  /**
   * The extent of the node's open function frame, if any, from the node's top: the node, the frame
   * attached to it and the node's message under the frame (see {@link nodeBox}).
   */
  frame?: Vec2 | undefined
  /** Never moved: an input node. */
  fixed: boolean
}

/** What a change sets on a node. An absent key leaves that part as it is. */
export interface NodeChange {
  vis?: Opt<VisualizationMetadata>
  position?: Vec2
  /** The size of the node's function frame: opened (a size) or closed (`undefined`). */
  frame?: Vec2 | undefined
  /** The node's size without its visualization: its arguments put in rows or on one line. */
  bare?: Vec2
}

export interface DisplacementDeps {
  /** Every node of the current graph, as it is before the change being laid out. */
  nodes(): Iterable<DisplacementNode>
  /** The node's size without its visualization, as the graph is laid out for it. */
  bareSize(id: NodeId): Vec2 | undefined
  /** The node's `displaced` metadata, read from `edit` when given. */
  readDisplaced(
    id: NodeId,
    edit?: MutableModule,
  ): DeepReadonly<NodeDisplacementMetadata> | undefined
  write(
    id: NodeId,
    placement: {
      position: Vec2
      displaced: NodeDisplacementMetadata | undefined
    },
    edit?: MutableModule,
  ): void
}

/**
 * A node's rectangle, computed, not measured: the measured rectangles lag the metadata by a frame
 * and include a previewed visualization. The visualization sits below the node's widgets and is at
 * least as wide as them. With a function frame open, `frame` is the extent of the node, its frame
 * and the room of its message from the node's top (`frames.frameSize`), and the visualization is
 * attached under the frame, as wide as it (the frame widens to the visualization): the node, its
 * frame, its visualization and its message are one box.
 */
export function nodeBox(
  position: Vec2,
  bare: Vec2,
  vis: Opt<VisualizationMetadata>,
  frame?: Vec2,
): Box {
  const viz = vis?.visible ? visualizationSize(vis.width, vis.height, bare.x) : undefined
  if (!frame) {
    return boxAt(position, viz ? { x: Math.max(bare.x, viz.x), y: bare.y + viz.y } : bare)
  }
  const top = Math.max(bare.y, frame.y)
  return boxAt(position, {
    x: Math.max(bare.x, frame.x, viz?.x ?? 0),
    y: viz ? top + viz.y : top,
  })
}

const NO_BOX: Box = { left: 0, top: 0, right: 0, bottom: 0 }

/** What one edit does to the nodes of the graph. */
export interface GraphChange {
  /** Nodes that are opened, closed or resized. */
  changed?: ReadonlyMap<NodeId, NodeChange> | undefined
  /** Nodes that the user moved by hand, with their new places. */
  moved?: ReadonlyMap<NodeId, Vec2> | undefined
  removed?: ReadonlySet<NodeId> | undefined
  /** Whether `changed` nodes push what they now reach; otherwise they only let go. `true` if absent. */
  pushes?: boolean
}

/** The layout of the graph around nodes that change. */
export function createDisplacement(deps: DisplacementDeps) {
  /**
   * Lay out around the nodes that an edit changes, all of them in one call before anything of the
   * change is written: the nodes are read as they are before the edit.
   *
   * A node moved by hand, or removed, lets go of what it pushed and pushes nothing new. Every moved
   * node forgets its home, moved in fact or not: it is where the user put it. A changed node that is
   * gone already (removed by undo or another client while its frame was open) is a removal. Returns
   * whether other nodes were moved.
   */
  function layOut(
    { changed = new Map(), moved = new Map(), removed = new Set(), pushes = true }: GraphChange,
    edit?: MutableModule,
  ): boolean {
    const updates = new Map<NodeId, NodeChange>(changed)
    for (const [id, position] of moved) updates.set(id, { ...updates.get(id), position })
    const nodes: LayoutNode[] = []
    const changes: Change[] = []
    const gone = new Set([...updates.keys(), ...removed])
    for (const node of deps.nodes()) {
      gone.delete(node.id)
      const update = updates.get(node.id)
      const bare = deps.bareSize(node.id)
      const measured = bare != null && bare.x > 0 && bare.y > 0
      const old = measured ? nodeBox(node.position, bare, node.vis, node.frame) : undefined
      if (removed.has(node.id)) {
        changes.push({ id: node.id, old: old ?? NO_BOX, adds: false })
        continue
      }
      if (update && old) changes.push({ id: node.id, old, adds: pushes && !moved.has(node.id) })
      const position = update?.position ?? node.position
      const vis = update && 'vis' in update ? update.vis : node.vis
      const frame = update && 'frame' in update ? update.frame : node.frame
      const box = measured ? nodeBox(position, update?.bare ?? bare, vis, frame) : undefined
      const displaced = deps.readDisplaced(node.id, edit) as Displaced | undefined
      nodes.push({
        id: node.id,
        pos: { x: position.x, y: position.y },
        size: box ? { x: box.right - box.left, y: box.bottom - box.top } : { x: 0, y: 0 },
        // `relayout` copies what it changes and never mutates the field it is given. A moved node is
        // where the user put it: worked out again from its home, it could push others on its way
        // (#742).
        ...(moved.has(node.id) ? { forgotten: displaced } : { displaced }),
        fixed: node.fixed,
      })
    }
    for (const id of gone) changes.push({ id, old: NO_BOX, adds: false })
    // Top to bottom, so the result does not depend on the order of a selection.
    changes.sort((a, b) => a.old.top - b.old.top)
    const placements = relayout(nodes, changes)
    for (const [id, { pos, displaced }] of placements)
      deps.write(
        id as NodeId,
        {
          position: new Vec2(pos.x, pos.y),
          displaced: displaced as NodeDisplacementMetadata | undefined,
        },
        edit,
      )
    for (const [id, position] of moved)
      if (deps.readDisplaced(id, edit) != null)
        deps.write(id, { position, displaced: undefined }, edit)
    return placements.size > 0
  }

  return { layOut }
}

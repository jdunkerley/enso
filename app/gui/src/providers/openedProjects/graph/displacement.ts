/** @file Lays the graph out around a node that changed size: the graph store's side of `nodeDisplacement`. */
import { HOST_VISUALIZATION_GAP } from '$/providers/openedProjects/graph/frameLayout'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { visualizationSize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import {
  boxAt,
  clearOf,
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
}

export interface DisplacementDeps {
  /** Every node of the current graph, as it is before the change being laid out. */
  nodes(): Iterable<DisplacementNode>
  /** The node's measured size without its visualization. */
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
 * and its message from the node's top (`frames.frameSize`), and the visualization hangs below that:
 * the node, its frame, its message and its visualization are one box.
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
    y: viz ? top + HOST_VISUALIZATION_GAP + viz.y : top,
  })
}

const NO_BOX: Box = { left: 0, top: 0, right: 0, bottom: 0 }

/** The layout of the graph around nodes that change. */
export function createDisplacement(deps: DisplacementDeps) {
  function layoutNodes(
    updates: ReadonlyMap<NodeId, NodeChange>,
    without: ReadonlySet<NodeId>,
    edit?: MutableModule,
  ): {
    nodes: LayoutNode[]
    oldBoxes: Map<NodeId, Box>
    present: Set<NodeId>
    /** The nodes whose open frame `updates` closes. */
    closing: Set<NodeId>
  } {
    const nodes: LayoutNode[] = []
    const oldBoxes = new Map<NodeId, Box>()
    const present = new Set<NodeId>()
    const closing = new Set<NodeId>()
    for (const node of deps.nodes()) {
      present.add(node.id)
      const bare = deps.bareSize(node.id)
      const measured = bare != null && bare.x > 0 && bare.y > 0
      if (measured) oldBoxes.set(node.id, nodeBox(node.position, bare, node.vis, node.frame))
      if (without.has(node.id)) continue
      const update = updates.get(node.id)
      const position = update?.position ?? node.position
      const vis = update && 'vis' in update ? update.vis : node.vis
      const frame = update && 'frame' in update ? update.frame : node.frame
      if (node.frame != null && frame == null) closing.add(node.id)
      const box = measured ? nodeBox(position, bare, vis, frame) : undefined
      nodes.push({
        id: node.id,
        pos: { x: position.x, y: position.y },
        size: box ? { x: box.right - box.left, y: box.bottom - box.top } : { x: 0, y: 0 },
        // `relayout` copies what it changes and never mutates the field it is given.
        displaced: deps.readDisplaced(node.id, edit) as Displaced | undefined,
        fixed: node.fixed,
        keepsClear: frame != null,
      })
    }
    return { nodes, oldBoxes, present, closing }
  }

  /** Lay out and write the result. Returns the nodes written. */
  function apply(nodes: LayoutNode[], changes: Change[], edit?: MutableModule) {
    const placements = relayout(nodes, changes)
    for (const [id, placement] of placements) {
      deps.write(
        id as NodeId,
        {
          position: new Vec2(placement.pos.x, placement.pos.y),
          displaced: placement.displaced as NodeDisplacementMetadata | undefined,
        },
        edit,
      )
    }
    return placements
  }

  /**
   * Lay out around nodes that are about to change. Call this before writing the change. With
   * `adds` false the nodes were moved by hand: what they pushed is released and nothing new is
   * pushed. A node already gone from the graph (removed by undo or another client while its frame
   * was open) is a removal: what it pushed is released.
   */
  function afterChange(
    updates: ReadonlyMap<NodeId, NodeChange>,
    adds: boolean,
    edit?: MutableModule,
  ) {
    const { nodes, oldBoxes, present, closing } = layoutNodes(updates, new Set(), edit)
    const changes = [...updates.keys()]
      .flatMap((id): Change[] => {
        if (!present.has(id)) return [{ id, old: NO_BOX, adds: false }]
        const old = oldBoxes.get(id)
        return old ? [{ id, old, adds, stopsKeepingClear: closing.has(id) }] : []
      })
      // Top to bottom, so the result does not depend on the order of a selection.
      .sort((a, b) => a.old.top - b.old.top)
    return apply(nodes, changes, edit)
  }

  return {
    afterChange,
    /**
     * Lay out around nodes the user moved by hand to `positions` (a finished drag, Align, Spacing,
     * Tidy up). Call this before writing the positions. What they pushed is released, nothing new
     * is pushed, and every node given forgets its home, moved or not: it is where the user put it.
     * An open function frame is the exception (`keepsClear` in `relayout`): a host moved onto nodes
     * pushes them below its box (what it pushed before is released first), and a node moved onto a
     * frame is put below it, which is then where the user put it. Every other node given ends where
     * it was given, whatever the nodes around it push. Returns the nodes given that were put below a
     * frame: those, and only those, must not be written at the position given.
     */
    afterMove(positions: ReadonlyMap<NodeId, Vec2>, edit?: MutableModule): ReadonlySet<NodeId> {
      const placed = afterChange(
        new Map(Array.from(positions, ([id, position]) => [id, { position }])),
        false,
        edit,
      )
      const keptClear = new Set<NodeId>()
      for (const [id, position] of positions) {
        if (placed.get(id)?.keptClear) keptClear.add(id)
        else if (deps.readDisplaced(id, edit) != null)
          deps.write(id, { position, displaced: undefined }, edit)
      }
      return keptClear
    },
    /**
     * Where a new node of `size` put at `position` goes to stay off the open function frames: below
     * each frame it overlaps, as a node dropped there is ({@link clearOf}), and then clear of
     * `alsoAvoid` too (the nodes created with it). Unchanged where it is clear of every frame.
     */
    clearOfFrames: (position: Vec2, size: Vec2, alsoAvoid: Iterable<Box> = []): Vec2 => {
      const frames: Box[] = []
      for (const node of deps.nodes()) {
        const bare = node.frame && deps.bareSize(node.id)
        if (bare && bare.x > 0 && bare.y > 0)
          frames.push(nodeBox(node.position, bare, node.vis, node.frame))
      }
      if (clearOf(position, size, frames).y === position.y) return position
      const at = clearOf(position, size, [...frames, ...alsoAvoid])
      return new Vec2(at.x, at.y)
    },
    /** Lay out after the user removed nodes: what they pushed returns. */
    afterRemoval(ids: Iterable<NodeId>, edit?: MutableModule) {
      const without = new Set(ids)
      const { nodes, oldBoxes } = layoutNodes(new Map(), without, edit)
      const changes = [...without].map((id): Change => ({
        id,
        old: oldBoxes.get(id) ?? NO_BOX,
        adds: false,
      }))
      apply(nodes, changes, edit)
    },
  }
}

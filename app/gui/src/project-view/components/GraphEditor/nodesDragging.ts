import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph'
import { useApproach } from '@/composables/animation'
import type { PointerEventType } from '@/composables/events'
import { useGraphSelection } from '@/providers/graphSelection'
import { partitionPoint } from '@/util/data/array'
import type { Opt } from '@/util/data/opt'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import theme from '@/util/theme.json'
import * as iter from 'enso-common/src/utilities/data/iter'
import {
  computed,
  markRaw,
  onScopeDispose,
  ref,
  watchEffect,
  type ComputedRef,
  type WatchStopHandle,
} from 'vue'

const DRAG_SNAP_THRESHOLD = 16
const VERTICAL_GAP = theme.node.vertical_gap

interface PartialVec2 {
  x: number | null
  y: number | null
}

/**
 * The ids of the nodes dragged nodes snap to: the others of their block, the lines of the frame of
 * `frameHost` or, when it is `undefined`, the nodes of the main graph.
 */
export function snapTargets(
  nodes: {
    keys(): Iterable<NodeId>
    get(id: NodeId): { frameHost: NodeId | undefined } | undefined
  },
  dragged: { has(id: NodeId): boolean },
  frameHost: NodeId | undefined,
): Iterable<NodeId> {
  return iter.filter(
    nodes.keys(),
    (id) => !dragged.has(id) && nodes.get(id)?.frameHost === frameHost,
  )
}

/**
 * Snap Grid for dragged nodes.
 *
 * Created from existing nodes' rects, it allows "snapping" dragged nodes to another nodes on
 * the scene, so the user could easily and nicely align their nodes.
 *
 * The nodes will be snapped to align with every edge of any other node, and also at place above
 * and below node leaving default vertical gap (same as when adding new node).
 */
export class SnapGrid {
  leftAxes: ComputedRef<number[]>
  rightAxes: ComputedRef<number[]>
  topAxes: ComputedRef<number[]>
  bottomAxes: ComputedRef<number[]>

  /** Create grid from existing nodes' rects */
  constructor(rects: ComputedRef<Rect[]>) {
    markRaw(this)
    this.leftAxes = computed(() =>
      Array.from(rects.value, (rect) => rect.left).sort((a, b) => a - b),
    )
    this.rightAxes = computed(() =>
      Array.from(rects.value, (rect) => rect.right).sort((a, b) => a - b),
    )
    this.topAxes = computed(() =>
      Array.from(rects.value, (rect) => rect.top)
        .concat(Array.from(rects.value, (rect) => rect.bottom + VERTICAL_GAP))
        .sort((a, b) => a - b),
    )
    this.bottomAxes = computed(() =>
      Array.from(rects.value, (rect) => rect.bottom)
        .concat(Array.from(rects.value, (rect) => rect.top - VERTICAL_GAP))
        .sort((a, b) => a - b),
    )
  }

  /**
   * Return "snapped" position of set of dragged nodes.
   * @param rects rects of dragged nodes
   * @param threshold a maximum distance from node's edge to the snap axe to have this node
   *  snapped.
   */
  snappedMany(rects: Rect[], threshold: number): Vec2 {
    const minSnap = rects.reduce<PartialVec2>(
      (minSnap, rect) => {
        const snap = this.snap(rect, threshold)
        return { x: SnapGrid.minSnap(minSnap.x, snap.x), y: SnapGrid.minSnap(minSnap.y, snap.y) }
      },
      { x: null, y: null },
    )
    return new Vec2(minSnap.x ?? 0.0, minSnap.y ?? 0.0)
  }

  /**
   * Return "snapped" position of node with given rects.
   * @param rect rect of dragged node
   * @param threshold a maximum distance from node's edge to the snap axe to have this node
   *  snapped.
   * @returns partial vector: the coordinate is missing if the node would not snap that direction.
   */
  snap(rect: Rect, threshold: number): PartialVec2 {
    const leftSnap = SnapGrid.boundSnap(rect.left, this.leftAxes.value, threshold)
    const rightSnap = SnapGrid.boundSnap(rect.right, this.rightAxes.value, threshold)
    const topSnap = SnapGrid.boundSnap(rect.top, this.topAxes.value, threshold)
    const bottomSnap = SnapGrid.boundSnap(rect.bottom, this.bottomAxes.value, threshold)
    return { x: SnapGrid.minSnap(leftSnap, rightSnap), y: SnapGrid.minSnap(topSnap, bottomSnap) }
  }

  private static boundSnap(value: number, axes: number[], threshold: number): number | null {
    const firstNotLower = partitionPoint(axes, (x) => x <= value)
    const lowerNearest = axes[firstNotLower - 1]
    const snapToLower = lowerNearest != null ? lowerNearest - value : null
    const notLowerNearest = axes[firstNotLower]
    const snapToHigher = notLowerNearest != null ? notLowerNearest - value : null
    const snap = SnapGrid.minSnap(snapToLower, snapToHigher)
    return snap != null && Math.abs(snap) <= threshold ? snap : null
  }

  private static minSnap(a: Opt<number>, b: Opt<number>): number | null {
    if (a != null && b != null) return Math.abs(a) < Math.abs(b) ? a : b
    else return a ?? b ?? null
  }
}

/**
 * Composable handling dragging nodes, including snapping them to axes determined by other nodes'
 * boundaries (to make node aligning easier for the user).
 *
 * The set of dragged nodes is determined when a drag starts; a node that something else moves or
 * deletes meanwhile leaves it. Nothing is written until the drag is finished: the nodes are drawn at
 * drafts (`graph.dragNodePositions`), and the drop is one edit and one undo step.
 *
 * The `offset` is always based of the nodes' initial positions.
 */
export function useNodesDragging() {
  const { module, graph } = useCurrentProject()
  const selection = useGraphSelection(true)

  // Logically, those fields could be inside CurrentDrag, but animations need component scope.
  const offset = ref(Vec2.Zero)
  const snapXTarget = ref(0)
  const snapX = useApproach(snapXTarget, 30)
  const snapYTarget = ref(0)
  const snapY = useApproach(snapYTarget, 30)
  const snappedOffset = computed(() => offset.value.add(new Vec2(snapX.value, snapY.value)))
  const snappedOffsetTarget = computed(() =>
    offset.value.add(new Vec2(snapXTarget.value, snapYTarget.value)),
  )

  interface DraggedNode {
    initialPos: Vec2
    currentPos: Vec2
    /** The least position the node may be moved to (the edges of its frame), if any. */
    floor: Vec2 | undefined
    /** Its saved place when the drag started, and the frame it was in: a change is not ours. */
    savedPlace: Vec2 | undefined
    frameHost: NodeId | undefined
  }
  class CurrentDrag {
    draggedNodes: Map<NodeId, DraggedNode>
    grid: SnapGrid
    stopPositionUpdate: WatchStopHandle

    /** Start dragging: initialize all properties and animations above */
    constructor(movedId: NodeId) {
      markRaw(this)
      function* draggedNodes(): Generator<[NodeId, DraggedNode]> {
        const ids = selection?.isSelected(movedId) ? selection.selected : [movedId]
        for (const id of ids) {
          const node = graph.value.db.nodeIdToNode.get(id)
          if (node != null)
            yield [
              id,
              {
                initialPos: node.position,
                currentPos: node.position,
                floor: graph.value.nodePositionFloor(id),
                savedPlace: graph.value.savedPlaceOf(id),
                frameHost: node.frameHost,
              },
            ]
        }
      }
      this.draggedNodes = new Map(draggedNodes())
      // A frame growing meanwhile must not push them from under the pointer. Each starts from
      // where it is drawn.
      graph.value.startNodesDrag(this.draggedNodes.keys())
      this.grid = this.createSnapGrid()
      offset.value = Vec2.Zero
      snapXTarget.value = 0
      snapYTarget.value = 0
      snapX.skip()
      snapY.skip()

      this.stopPositionUpdate = watchEffect(() => this.updateNodesPosition())
    }

    /** Update drag offset and snap animation target */
    updateOffset(newOffset: Vec2): void {
      const oldSnappedOffset = snappedOffset.value
      const rects: Rect[] = []
      for (const [id, { initialPos }] of this.draggedNodes) {
        const rect = graph.value.nodeRects.get(id)
        const node = graph.value.db.nodeIdToNode.get(id)
        if (rect != null && node != null) rects.push(new Rect(initialPos.add(newOffset), rect.size))
      }
      const snap = this.grid.snappedMany(rects, DRAG_SNAP_THRESHOLD)
      offset.value = newOffset
      snapXTarget.value = snap.x
      snapYTarget.value = snap.y
      const newSnappedOffsetTarget = snappedOffsetTarget.value
      // Skip animation if target offset does not change significantly, to avoid shivering
      // when node is snapped.
      if (Math.abs(newSnappedOffsetTarget.x - oldSnappedOffset.x) < 2.0) {
        snapX.skip()
      }
      if (Math.abs(newSnappedOffsetTarget.y - oldSnappedOffset.y) < 2.0) {
        snapY.skip()
      }
    }

    /** Finish dragging and set nodes' positions */
    finishDragging(): void {
      this.stopPositionUpdate()
      let moved: (readonly [NodeId, Vec2])[] = []
      try {
        this.updateNodesPosition()
        // The drag is over: the nodes the dragged ones were pushing return, and a dragged node
        // forgets the place it was pushed from. `updateNodesPosition` has dropped any node that
        // something else moved meanwhile. A node that did not move (a click is a drag that went
        // nowhere) was not moved by hand, and keeps its home; a line of a frame keeps its place.
        moved = Array.from(this.draggedNodes)
          .filter(([, dragged]) => !dragged.currentPos.equals(dragged.initialPos))
          .map(([id, dragged]) => [id, dragged.currentPos] as const)
      } finally {
        // Whatever failed above, the nodes are no longer dragged.
        this.end(moved)
      }
    }

    /** Cancel drag and reset nodes' positions */
    cancelDragging(): void {
      this.stopPositionUpdate()
      offset.value = Vec2.Zero
      snapXTarget.value = 0
      snapYTarget.value = 0
      snapX.skip()
      snapY.skip()
      try {
        this.updateNodesPosition()
      } finally {
        this.end([])
      }
    }

    /** Drop the drag without writing anything: the editor is going away. */
    abandon(): void {
      this.stopPositionUpdate()
      this.end([])
    }

    /** The nodes `moved` are where they were dropped: a step of its own on the undo stack. */
    private end(moved: Iterable<readonly [NodeId, Vec2]>) {
      const releaseUndoStep = module.value.undoManager.holdStep()
      try {
        graph.value.endNodesDrag(moved)
      } finally {
        releaseUndoStep()
      }
    }

    /**
     * The offset the nodes are moved by: the pointer's, held back where a node in a frame would
     * leave it through its left or top edge (the drag stops there, for every dragged node alike).
     */
    private clampedOffset(offset: Vec2): Vec2 {
      let { x, y } = offset
      for (const { initialPos, floor } of this.draggedNodes.values()) {
        if (floor == null) continue
        x = Math.max(x, floor.x - initialPos.x)
        y = Math.max(y, floor.y - initialPos.y)
      }
      return new Vec2(x, y)
    }

    private createSnapGrid() {
      const [first] = this.draggedNodes.keys()
      const frameHost =
        first != null ? graph.value.db.nodeIdToNode.get(first)?.frameHost : undefined
      const nonDraggedRects = computed(() => {
        const targets = snapTargets(graph.value.db.nodeIdToNode, this.draggedNodes, frameHost)
        return Array.from(targets, (id) => graph.value.nodeRects.get(id)!)
      })
      return new SnapGrid(nonDraggedRects)
    }

    private updateNodesPosition() {
      const moves: [NodeId, Vec2][] = []
      for (const [id, dragged] of this.draggedNodes) {
        // A node that something else moved or deleted is not dragged any more.
        if (this.isTakenAway(id, dragged)) {
          this.draggedNodes.delete(id)
          continue
        }
        dragged.currentPos = dragged.initialPos.add(this.clampedOffset(snappedOffset.value))
        moves.push([id, dragged.currentPos])
      }
      graph.value.dragNodePositions(moves)
    }

    private isTakenAway(id: NodeId, { savedPlace, frameHost }: DraggedNode): boolean {
      const node = graph.value.db.nodeIdToNode.get(id)
      if (node == null || node.frameHost !== frameHost) return true
      // A line with no place gets the one it has in the stack when another line is moved.
      return savedPlace != null && !graph.value.savedPlaceOf(id)?.equals(savedPlace)
    }
  }

  let currentDrag: CurrentDrag | undefined
  // A drag still open when the graph editor goes leaves no drafts behind.
  onScopeDispose(() => {
    currentDrag?.abandon()
    currentDrag = undefined
  })

  function startOrUpdate(movedId: NodeId, offset: Vec2) {
    currentDrag ??= new CurrentDrag(movedId)
    currentDrag.updateOffset(offset)
  }
  function finishDrag() {
    const drag = currentDrag
    currentDrag = undefined
    drag?.finishDragging()
  }
  function cancelDrag() {
    const drag = currentDrag
    currentDrag = undefined
    drag?.cancelDragging()
  }
  return {
    startOrUpdate,
    finishDrag,
    cancelDrag,
    /**
     * A step of moving the selected nodes with the arrow keys. The selection may go while a key is
     * held (Escape, another method is opened): the nodes stop there, and the end of the move is still
     * the end of the drag.
     */
    moveByArrows(oneOfMoved: NodeId | undefined, offset: Vec2, type: PointerEventType) {
      if (oneOfMoved != null) startOrUpdate(oneOfMoved, offset)
      if (type === 'stop') finishDrag()
      else if (type === 'cancel') cancelDrag()
    },
  }
}

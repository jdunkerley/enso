<script setup lang="ts">
import NestedClip from '@/components/GraphEditor/NestedClip.vue'
import { edgeClipPaths } from '@/components/GraphEditor/edgeClip'
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import type { Edge, NodeId } from '$/providers/openedProjects/graph'
import { isConnected } from '$/providers/openedProjects/graph'
import { frameOfReturnPort } from '$/providers/openedProjects/graph/frames'
import { connectedEdgeEquals } from '$/providers/openedProjects/graph/graph'
import { laneOffset } from '$/providers/openedProjects/graph/argumentRows'
import { rowJunctionPoints } from '@/components/GraphEditor/GraphEdge/rowLayout'
import {
  chipEdgePath,
  junctionPoints,
  pathElements,
  toSvgPath,
} from '@/components/GraphEditor/GraphEdge/layout'
import { useComponentColors } from '@/composables/componentColors'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { useGraphSelection } from '@/providers/graphSelection'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import theme from '@/util/theme'
import { isDef } from '@vueuse/core'
import { computed, type CSSProperties, ref, useAttrs } from 'vue'
import { EDGE_ARROW_MARKER_ID, EDGE_ARROW_SMALL_MARKER_ID } from './GraphEdges.vue'

const selection = useGraphSelection(true)
const navigator = injectGraphNavigator(true)
const graph = useGraphStore()

const {
  edge,
  maskSource,
  animateFromSourceHover,
  arrow = true,
  sourceNodeId,
} = defineProps<{
  edge: Edge
  maskSource?: boolean
  animateFromSourceHover?: boolean
  arrow?: boolean
  /** The node the edge starts from, when its source is not one of the node's output ports. */
  sourceNodeId?: NodeId | undefined
}>()
defineOptions({
  inheritAttrs: false,
})

// The padding added around the masking rect for nodes with visible output port. The actual padding
// is animated together with node's port opening. Required to correctly not draw the edge in space
// between the port path and node.
const VISIBLE_PORT_MASK_PADDING = 6
// The corner radius of a function frame (the node's).
const FRAME_RADIUS = 16
// A distance from edge's end target below which click will disconnect it instead of selecting.
const TARGET_DISCONNECT_THRESHOLD = 10

const base = ref<SVGPathElement>()
const hovered = ref(false)

const mouseAnchor = computed(() => 'anchor' in edge && edge.anchor.type === 'mouse')
const mouseAnchorPos = computed(() => (mouseAnchor.value ? navigator?.sceneMousePos : undefined))
const hoveredNode = computed(() => (mouseAnchor.value ? selection?.hoveredNode : undefined))
const hoveredPort = computed(() => (mouseAnchor.value ? selection?.hoveredPort : undefined))

const isSuggestion = computed(() => 'suggestion' in edge && edge.suggestion)

const connectedSourceNode = computed(
  () =>
    sourceNodeId ??
    (edge.source && (graph.getSourceNodeId(edge.source) ?? graph.frameInputHosts.get(edge.source))),
)

const sourceNode = computed(() => {
  if (connectedSourceNode.value) {
    return connectedSourceNode.value
  } else if (hoveredNode.value != null && edge.target) {
    // When the source is not set (i.e. edge is dragged), use the currently hovered over expression
    // as the source, as long as it is an output node or the same node as the target.
    const nodeType = graph.db.nodeIdToNode.get(hoveredNode.value)?.type
    const rawTargetNode = graph.getPortNodeId(edge.target)
    if (nodeType !== 'output' && hoveredNode.value != rawTargetNode) return hoveredNode.value
  }
  return undefined
})

const targetExpr = computed(() => {
  const setTarget = edge.target
  if (setTarget) {
    return setTarget
  } else if (hoveredNode.value != null && hoveredNode.value !== connectedSourceNode.value) {
    // When the target is not set (i.e. edge is dragged), use the currently hovered over expression
    // as the target, as long as it is not from the same node as the source.
    return hoveredPort.value
  } else if (frameOfReturnPort(hoveredPort.value) != null) {
    // The `return` chip of a function frame is a port of no node.
    return hoveredPort.value
  }
  return undefined
})

/**
 * Where the edge ends when its target is a function frame's `return`: the chip is docked on the
 * frame's bottom edge, not in a node's row, so its place comes from the frame's layout.
 */
const returnTargetPos = computed(() =>
  targetExpr.value != null ? graph.frameReturnTargets.get(targetExpr.value) : undefined,
)

const targetNode = computed(
  () => targetExpr.value && (graph.getPortNodeId(targetExpr.value) ?? hoveredNode.value),
)
const targetNodeRect = computed(() => targetNode.value && graph.nodeRects.get(targetNode.value))

/**
 * Offset between edge path end the and the target node rect. Needs to be big enough to leave space
 * for displaying the end marker (down arrow). Determined expermimentally to make it look good.
 */
const PATH_END_Y_OFFSET = -9

/** Where the target is drawn: an item that its list does not draw is in the list's count. */
const drawnTarget = computed(() => targetExpr.value && graph.getDrawnPort(targetExpr.value))

/** The row of an open node the edge goes into: it then arrives from the left. */
const targetRow = computed(() => drawnTarget.value && graph.getPortRow(drawnTarget.value))

const targetPos = computed<Vec2 | undefined>(() => {
  const expr = targetExpr.value
  if (returnTargetPos.value != null) {
    return returnTargetPos.value
  } else if (targetRow.value != null && targetNodeRect.value != null) {
    const { entryY } = targetRow.value
    // On the node's left border; not drawn until the row is measured.
    return entryY != null ? targetNodeRect.value.pos.add(new Vec2(0, entryY)) : undefined
  } else if (expr != null && targetNode.value != null && targetNodeRect.value != null) {
    const targetRectRelative = graph.getPortRelativeRect(drawnTarget.value ?? expr)
    if (targetRectRelative == null) return
    return targetNodeRect.value.pos.add(new Vec2(targetRectRelative.center().x, PATH_END_Y_OFFSET))
  } else if (mouseAnchorPos.value != null) {
    return mouseAnchorPos.value
  } else if ('anchor' in edge && edge.anchor.type === 'fixed') {
    return edge.anchor.scenePos
  } else {
    return undefined
  }
})

const sourceNodeRect = computed<Rect | undefined>(() => {
  // In an open function frame, a parameter's edges start at its input chip and the host's value
  // leaves from the frame's output port.
  const frameSource = edge.source != null ? graph.frameSourceRects.get(edge.source) : undefined
  return frameSource ?? (sourceNode.value && graph.nodeRects.get(sourceNode.value))
})

const sourceRect = computed<Rect | undefined>(() => {
  if (sourceNodeRect.value) {
    return sourceNodeRect.value
  } else if (
    'anchor' in edge &&
    edge.anchor.type === 'mouse' &&
    edge.target != null &&
    mouseAnchorPos.value != null
  ) {
    return new Rect(mouseAnchorPos.value, Vec2.Zero)
  } else {
    return undefined
  }
})

/**
 * Edges which do not have `sourceRect` and `targetPos` initialized are marked by a special
 * `broken-edge` data-testid, for debugging and integration test purposes.
 */
const edgeIsBroken = computed(
  () =>
    sourceRect.value == null ||
    targetPos.value == null ||
    (sourceRect.value.pos.equals(targetPos.value) && sourceRect.value.size.equals(Vec2.Zero)),
)

type NodeMask = {
  rect: Rect
  radius: number
}

const startsInPort = computed(() => currentJunctionPoints.value?.startsInPort)
const sourceMask = computed<NodeMask | undefined>(() => {
  // An edge from a host's port on the bottom edge of its open frame's box is cut out of the box (the
  // frame and the visualization attached under it), as a node's is cut out of the node: nothing of
  // it shows inside them (it may run along the border).
  const hostId = edge.source != null ? graph.getSourceNodeId(edge.source) : undefined
  const hostFrame =
    edge.source != null && hostId != null && graph.frameHostPortSources.has(edge.source) ?
      graph.openFrames.get(hostId)?.layout.outline
    : undefined
  if (!maskSource && !startsInPort.value && !hostFrame) return
  const nodeRect = hostFrame ?? sourceNodeRect.value
  if (!nodeRect) return
  // A host's port on its frame animates (the band) whether or not the edge starts "in" it: the cut
  // grows with the band, so a sideways run along the border never shows under it.
  const animProgress =
    startsInPort.value || hostFrame ?
      ((sourceNode.value && graph.nodeOutputAnimations.get(sourceNode.value)) ?? 0)
    : 0
  const padding = animProgress * VISIBLE_PORT_MASK_PADDING
  if (!maskSource && !hostFrame && padding === 0) return
  const rect = nodeRect.expand(padding)
  const radius = 16 + padding
  return { rect, radius }
})

const {
  baseColor,
  selected: nodeSelected,
  pending,
} = useComponentColors(graph.db, selection, sourceNode)
const edgeSelected = computed(
  () =>
    selection?.selectedEdge != null &&
    isConnected(edge) &&
    connectedEdgeEquals(selection.selectedEdge, edge),
)
const selected = computed(() => nodeSelected.value || edgeSelected.value)

const sourceOriginPoint = computed(() => {
  const source = sourceRect.value
  if (source == null) return null
  const target = targetPos.value
  if (targetRow.value != null) {
    // From behind the source, clear of its bottom corners.
    const radius = Math.min((source.bottom - source.top) / 2, theme.node.corner_radius)
    return new Vec2(source.center().x, source.bottom - radius)
  }
  const targetAbove = target != null ? target.y < source.bottom : false
  const targetAside = target != null ? source.left > target.x || source.right < target.x : false
  const halfSourceHeight = (source.bottom - source.top) * 0.5
  const offset =
    targetAside || targetAbove ? Math.min(halfSourceHeight, theme.node.corner_radius) : 0
  const sourceStartPosY = Math.max(source.top + offset, source.bottom - offset)
  return new Vec2(source.center().x, sourceStartPosY)
})

const currentJunctionPoints = computed(() => {
  const target = targetPos.value
  const source = sourceRect.value
  const origin = sourceOriginPoint.value
  if (target == null || source == null || origin == null) return null

  if (targetRow.value != null && targetNode.value != null) {
    const lane = graph.rowLane(targetNode.value, targetRow.value.id) ?? 0
    return rowJunctionPoints({
      sourceSize: source.size,
      targetOffset: target.sub(origin),
      railX: target.x - laneOffset(lane) - origin.x,
    })
  }

  const junctions = junctionPoints({
    sourceSize: source.size,
    targetOffset: target.sub(origin),
  })
  // A host's port on its frame's bottom edge: the edge leaves that straight border at the port's x,
  // not bent to follow a node's rounded corner (which starts it inside the frame).
  if (junctions && edge.source != null && graph.frameHostPortSources.has(edge.source)) {
    const [first, ...rest] = junctions.points
    if (first) return { ...junctions, points: [new Vec2(first.x, 0), ...rest] }
  }
  return junctions
})

/**
 * The edge from a function frame's parameter chip: one curve from the bottom centre of the chip,
 * leaving it and arriving at the port vertically (see `chipEdgePath`), also while it is dragged to
 * the pointer and into `return`. Undefined for any other edge, and where one curve cannot reach the
 * target (above and close to the chip): that is routed as any edge.
 */
const chipCurve = computed(() => {
  if (edge.source == null || !graph.frameInputHosts.has(edge.source)) return undefined
  // Into a row it arrives from the left, as any edge.
  if (targetRow.value != null) return undefined
  const start = sourceOriginPoint.value
  const target = targetPos.value
  if (start == null || target == null || !start.isFinite() || !target.isFinite()) return undefined
  return chipEdgePath(start, target)
})

/**
 * The stub on a function frame's parameter chip, as a node's output port draws one: the suggested
 * edge from the parameter (`graph.outputSuggestedEdge`) while the pointer is on the chip's port band
 * (`GraphFrame`), a short straight line down from the chip's edge start height to the pointer, where
 * the arrow head is, at the pointer's x. What of it is in the node's row is behind the node (as a
 * node's stub is masked by the node). Smaller than a node's: a thinner line and a smaller arrow.
 */
const chipStub = computed(() => {
  if (!isSuggestion.value || !mouseAnchor.value) return undefined
  if (edge.source == null || !graph.frameInputHosts.has(edge.source)) return undefined
  const start = sourceOriginPoint.value
  const end = targetPos.value
  if (start == null || end == null || !start.isFinite() || !end.isFinite()) return undefined
  const top = new Vec2(end.x, start.y)
  return { path: `M ${top.x} ${top.y} L ${end.x} ${end.y}`, points: [top, end] }
})

/** The edge's bounds in the scene, for its clip paths. */
const pathBoundingBox = computed(() => {
  if (chipStub.value) return Rect.FromPoints(...chipStub.value.points)
  if (chipCurve.value) return Rect.FromPoints(...chipCurve.value.points)
  const points = currentJunctionPoints.value?.points
  const origin = sourceOriginPoint.value
  return points && origin && Rect.FromPoints(...points)?.offsetBy(origin)
})

const basePathElements = computed(() => {
  const jp = currentJunctionPoints.value
  if (jp == null) return undefined
  return pathElements(jp)
})

const basePath = computed(() => {
  if (chipStub.value) return chipStub.value.path
  if (chipCurve.value) return chipCurve.value.path
  const pathElements = basePathElements.value
  if (!pathElements) return
  const { start, elements } = pathElements
  const origin = sourceOriginPoint.value
  if (origin == null || !origin.isFinite() || !start.isFinite()) return undefined
  return toSvgPath(origin.add(start), elements)
})

const activePath = computed(
  () =>
    hovered.value &&
    clickWillDisconnect.value &&
    edge.source != null &&
    edge.target != null &&
    frameOfReturnPort(edge.target) == null,
)

function lengthTo(path: SVGPathElement, pos: Vec2): number {
  const totalLength = path.getTotalLength()
  let best: number | undefined
  let bestDist: number | undefined
  const tryPos = (len: number) => {
    const dist = pos.distanceSquared(Vec2.FromXY(path.getPointAtLength(len)))
    if (bestDist == null || dist < bestDist) {
      best = len
      bestDist = dist
      return true
    }
    return false
  }

  tryPos(0)
  tryPos(totalLength)
  assert(best != null && bestDist != null)
  const precisionTarget = 0.5 / (navigator?.scale ?? 1)
  for (let precision = totalLength / 2; precision >= precisionTarget; precision /= 2) {
    if (!tryPos(best + precision)) tryPos(best - precision)
  }
  return best
}

const mouseLocationOnEdge = computed(() => {
  if (navigator?.sceneMousePos == null) return
  if (base.value == null) return
  const sourceToMouse = lengthTo(base.value, navigator.sceneMousePos)
  const sourceToTarget = base.value.getTotalLength()
  const mouseToTarget = sourceToTarget - sourceToMouse
  return { sourceToMouse, sourceToTarget, mouseToTarget }
})

const clickWillDisconnect = computed(
  () =>
    mouseLocationOnEdge.value != null &&
    mouseLocationOnEdge.value.mouseToTarget <= TARGET_DISCONNECT_THRESHOLD,
)

const activeStyle = computed(() => {
  if (!hovered.value) return {}
  if (edge.source == null || edge.target == null) return {}
  const distances = mouseLocationOnEdge.value
  if (distances == null) return {}
  return {
    strokeDasharray: distances.sourceToTarget,
    strokeDashoffset: distances.mouseToTarget,
  }
})

const baseStyle = computed(() => (baseColor.value ? { '--node-group-color': baseColor.value } : {}))

function click(event: PointerEvent) {
  if (!isConnected(edge)) return
  if (frameOfReturnPort(edge.target) != null) {
    // The edge into a function frame's `return`: `return` is docked and always the target, so the
    // end that comes loose is the value's, wherever the edge is pressed. Dropped on another value
    // of the function, that value is returned; dropped on nothing, the edge goes back.
    graph.disconnectSource(edge, event)
  } else if (clickWillDisconnect.value) {
    graph.disconnectTarget(edge, event)
  } else if (selection) {
    selection.deselectAll()
    selection.selectedEdge = { ...edge }
  }
}

const VISIBILITY_HIDDEN = {
  visibility: 'hidden',
} as const

function truncateStrokeToLength(lengthPx: number) {
  return { strokeDasharray: `${lengthPx}px 1000000px` }
}

const sourceHoverAnimationStyle = computed((): CSSProperties => {
  if (!animateFromSourceHover) return {}
  if (!base.value || !sourceNode.value) return VISIBILITY_HIDDEN
  // A function frame's parameter is a port of its own, not of the host node: its port appears with
  // its "add component" button.
  const inputProgress =
    edge.source != null ? graph.frameInputAnimations.get(edge.source) : undefined
  const progress = inputProgress ?? graph.nodeOutputAnimations.get(sourceNode.value)
  return (
    !progress ? VISIBILITY_HIDDEN
    : progress === 1 ? {}
    : truncateStrokeToLength(progress * base.value.getTotalLength())
  )
})

const baseClass = computed(() => {
  return { dimmed: activePath.value || isSuggestion.value, hovered: hovered.value }
})
const colorClasses = computed(() => {
  return { selected: selected.value, pending: pending.value }
})

/**
 * The open function frames an edge crosses without belonging to them: it is hidden inside them (a
 * frame and the host's visualization attached under it), as if it passed behind an opaque panel. It belongs to a frame (and is fully visible in it) when its
 * source or target is one of the frame's body nodes, parameter chips or `return` chip. The host's
 * own edges are not cut here: its incoming edge ends at the node on the frame's top edge, and its
 * outgoing edges are cut out of the frame by {@link sourceMask}.
 */
const crossedFrameMasks = computed<NodeMask[]>(() => {
  const masks: NodeMask[] = []
  const source = edge.source
  const sourceId = typeof sourceNode.value === 'string' ? sourceNode.value : undefined
  const targetId = targetNode.value
  for (const [hostId, { layout }] of graph.openFrames) {
    if (hostId === sourceId || hostId === targetId) continue
    const belongs = (id: NodeId | undefined) =>
      id != null && graph.db.nodeIdToNode.get(id)?.frameHost === hostId
    if (belongs(sourceId) || belongs(targetId)) continue
    if (source != null && graph.frameInputHosts.get(source) === hostId) continue
    masks.push({ rect: layout.outline, radius: FRAME_RADIUS })
  }
  return masks
})

const clipPaths = computed<string[]>(() => {
  const masks = [sourceMask.value, ...crossedFrameMasks.value].filter(isDef)
  if (masks.length === 0) return []
  const bounds = pathBoundingBox.value
  if (!bounds) return []
  // Expand bounding box enough to account for path width and all attached markers.
  return edgeClipPaths(bounds.expand(10).asSvgPath(), masks)
})

const $attrs = useAttrs()
const groupAttrs = computed(() => {
  // The first clip is the group's own; the others are nested inside it (see `NestedClip`), so that
  // masks that overlap hide the edge where they overlap too.
  const clip = clipPaths.value[0]
  if (clip) {
    return { ...$attrs, 'clip-path': clip }
  } else {
    return $attrs
  }
})

const markerEnd = computed(() =>
  // Into a row, the arrow is inside the node, which draws it (`RowInputArrows.vue`).
  !arrow || targetRow.value != null ? ''
  : chipStub.value ? `url(#${EDGE_ARROW_SMALL_MARKER_ID})`
  : `url(#${EDGE_ARROW_MARKER_ID})`,
)
</script>

<template>
  <template v-if="basePath">
    <g
      v-bind="groupAttrs"
      class="GraphEdge"
      :data-source-node-id="sourceNode"
      :data-target-node-id="targetNode"
    >
      <NestedClip :clips="clipPaths.slice(1)">
        <path
          ref="base"
          :d="basePath"
          :marker-end="markerEnd"
          class="edge define-node-colors visible"
          :class="{ ...baseClass, ...colorClasses, stub: chipStub != null }"
          :style="{ ...baseStyle, ...sourceHoverAnimationStyle }"
        />
        <path
          v-if="isConnected(edge)"
          :d="basePath"
          class="edge io clickable"
          :data-testid="edgeIsBroken ? 'broken-edge' : null"
          @pointerdown.stop="click"
          @pointerenter="hovered = true"
          @pointerleave="hovered = false"
        />
        <path
          v-if="activePath"
          :d="basePath"
          class="edge define-node-colors visible"
          :class="colorClasses"
          :style="{ ...baseStyle, ...activeStyle }"
        />
      </NestedClip>
    </g>
  </template>
</template>

<style scoped>
.visible {
  pointer-events: none;
  --node-group-color: var(--group-color-fallback);
}

.edge {
  fill: none;
  stroke: var(--color-edge-from-node);
  transition: stroke 0.2s ease;
  contain: strict;

  &.hovered {
    stroke: color-mix(in oklab, var(--color-edge-from-node), white 30%);
  }
}

.arrow {
  fill: var(--color-edge-from-node);
  transition: fill 0.2s ease;
}

.edge.io {
  stroke-width: 14;
  stroke: transparent;
  stroke-linecap: square;
  pointer-events: stroke;
}
.edge.visible {
  stroke-width: 4;
  stroke-linecap: round;
}

/* The stub on a parameter chip: a little thinner than a node's. */
.edge.visible.stub {
  stroke-width: 3;
}

.edge.visible.dimmed {
  stroke: color-mix(in oklab, var(--color-edge-from-node) 60%, white 40%);
}

.arrow.visible.dimmed {
  fill: color-mix(in oklab, var(--color-edge-from-node) 60%, white 40%);
}
</style>

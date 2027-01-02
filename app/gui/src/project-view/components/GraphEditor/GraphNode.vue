<script lang="ts">
export const NODE_CONTENT_PADDING = 4
export const NODE_CONTENT_PADDING_PX = `${NODE_CONTENT_PADDING}px`
const MENU_CLOSE_TIMEOUT_MS = 300
/** How far down the menu of a node of one line reaches (`ComponentMenu.vue`: 36px below it). */
const MENU_BOTTOM_FROM_NODE_TOP = 32 + 36
</script>

<script setup lang="ts">
import { hostBoxSize } from '$/providers/openedProjects/graph/frameLayout'
import {
  useCurrentProject,
  useGraphStore,
  useProjectStore,
} from '$/components/WithCurrentProject.vue'
import type { Node } from '$/providers/openedProjects/graph'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { evaluationProgress } from '$/providers/openedProjects/project/computedValueRegistry'
import { useNodeExecution } from '$/providers/openedProjects/project/nodeExecution'
import { nodeEditBindings } from '@/bindings'
import ComponentMenu from '@/components/ComponentMenu.vue'
import ContextMenuTrigger from '@/components/ContextMenuTrigger.vue'
import ComponentWidgetTree, {
  GRAB_HANDLE_X_MARGIN_L,
  GRAB_HANDLE_X_MARGIN_R,
  ICON_WIDTH,
} from '@/components/GraphEditor/ComponentWidgetTree.vue'
import { useNodeMessageWidth } from '@/components/GraphEditor/GraphNode/messageWidth'
import {
  useNodeMessage,
  WARNINGS_VISUALIZATION,
} from '@/components/GraphEditor/GraphNode/nodeMessage'
import { useNodeVisualization } from '@/components/GraphEditor/GraphNode/nodeVisualization'
import GraphNodeComment from '@/components/GraphEditor/GraphNodeComment.vue'
import GraphNodeMessage from '@/components/GraphEditor/GraphNodeMessage.vue'
import GraphNodeSubmenu from '@/components/GraphEditor/GraphNodeSubmenu.vue'
import GraphVisualization from '@/components/GraphEditor/GraphVisualization.vue'
import { useFrameResize } from '@/components/GraphEditor/frameResize'
import type { VisualizationResize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import { usePopOutDrag } from '@/components/GraphEditor/popOut/usePopOutDrag'
import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import { useResizeHandles } from '@/components/resizeHandles'
import ResizeHandles from '@/components/ResizeHandles.vue'
import RowInputArrows from '@/components/GraphEditor/RowInputArrows.vue'
import SvgButton from '@/components/SvgButton.vue'
import SvgIcon from '@/components/SvgIcon.vue'
import { useComponentColors } from '@/composables/componentColors'
import { useClickableDraggable } from '@/composables/dragging'
import { unrefElement, useResizeObserver } from '@/composables/events'
import { useProgressBackground } from '@/composables/progressBar'
import { ARGUMENT_ROW_ATTRIBUTE } from '@/providers/argumentRow'
import type { ActionHandler, DisplayableActionName } from '@/providers/action'
import { registerHandlers, toggledAction } from '@/providers/action'
import { useGlobalEventRegistry } from '@/providers/globalEventRegistry'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { injectNodeColors } from '@/providers/graphNodeColors'
import { useGraphSelection } from '@/providers/graphSelection'
import { provideLineRoom } from '@/providers/lineRoom'
import { providePopoverRoot } from '@/providers/popoverRoot'
import { provideWidgetControlledActions } from '@/providers/widgetActions'
import { Ast } from '@/util/ast'
import { prefixes } from '@/util/ast/node'
import { writesOnEachRun } from '@/util/ast/writeOnEachRun'
import { onWindowBlur } from '@/util/autoBlur'
import type { Opt } from '@/util/data/opt'
import { methodPointerEquals } from '@/util/methodPointer'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { computed, onBeforeUnmount, onUnmounted, ref, toRef, watch, watchEffect } from 'vue'
import { visIdentifierEquals, type VisualizationIdentifier } from 'ydoc-shared/yjsModel'

const contentNodeStyle = {
  padding: NODE_CONTENT_PADDING_PX,
}

const props = defineProps<{
  node: Node
  edited: boolean
}>()

const emit = defineEmits<{
  dragging: [offset: Vec2]
  draggingCommited: []
  draggingCancelled: []
  replaceSelection: []
  enterNode: []
  createNodes: [options: NodeCreationOptions[]]
  popOut: [portId: Ast.AstId, argName: string, argType: string | undefined, scenePosition: Vec2]
  setNodeColor: [color: string | undefined]
  toggleDocPanel: []
  'update:edited': [cursorPosition: number]
  'update:rect': [rect: Rect]
  'update:height': [height: number | undefined]
  'update:width': [width: number | undefined]
  'update:visualizationId': [id: Opt<VisualizationIdentifier>]
  'update:visualizationEnabled': [enabled: boolean]
  resizeVisualization: [change: VisualizationResize]
}>()

const nodeSelection = useGraphSelection(true)
const projectStore = useProjectStore()
const graph = useGraphStore()
const { module } = useCurrentProject()
const navigator = injectGraphNavigator(true)
const nodeExecution = useNodeExecution()

const nodeId = computed(() => asNodeId(props.node.rootExpr.externalId))
const primaryApplication = computed(() => props.node.primaryApplication)
/**
 * The layout of the node's function frame, when it is open. The frame is attached to the node, the
 * node's visualization is attached under the frame (one box), and its message hangs below that:
 * they describe the result of the whole call, which leaves the box through its output port.
 */
const openFrameLayout = computed(() => graph.openFrames.get(nodeId.value)?.layout)
/**
 * The node is a line of a function frame's lambda. It is edited, moved, selected and connected as
 * any node, and nodes are created from it as from any node; what it cannot do is listed where it is
 * refused (entered, collapsed, recorded).
 */
const inFrame = computed(() => props.node.frameHost != null)

/**
 * The node is inside a function frame that has no values to show: the engine has not answered the
 * frame's call yet (pending), or the body never ran. It is dimmed and shows no value, message or
 * visualization, rather than those of another call or an earlier run.
 */
const frameValuesHidden = computed(() => {
  const host = props.node.frameHost
  return host != null && graph.frameBodyValuesHidden(host)
})

const scale = computed(() => navigator?.scale ?? 1)

const nodePosition = computed(() => {
  // Positions of nodes that are not yet placed are set to `Infinity`.
  if (props.node.position.equals(Vec2.Infinity)) return Vec2.Zero
  return props.node.position
})

onUnmounted(() => graph.unregisterNodeRect(nodeId.value))

const rootNode = ref<HTMLElement>()
const widgetTreeNode = ref<HTMLElement>()

const widgetsDomSizeClientPx = useResizeObserver(widgetTreeNode, false)
const widgetsDomSize = ref(new Vec2(0, 0))
// Maintain the size in scene px. The values reported by the resize observer are in client px, so they are dependent on
// the scale; however, changes to the scale don't cause resize events--so the resize observer is non-reactively (via the
// DOM) dependent on reactive state. Thus, we must correct for the scale by non-reactively sampling it at the time a
// resize is observed.
watch(widgetsDomSizeClientPx, (size) => (widgetsDomSize.value = size.scale(1 / scale.value)), {
  immediate: true,
  flush: 'sync',
})
// Compute the node's natural size based on the size of its widgets. We measure the widget tree instead of the node
// directly, because measuring the node would cause a cycle:
// - This value is used as in input to determine the size of the visualization.
// - The size of the visualization affects the size of the node.
const nodeContentSize = computed(() =>
  widgetsDomSize.value.add(new Vec2(NODE_CONTENT_PADDING * 2, NODE_CONTENT_PADDING * 2)),
)
/** As the height, the width the user gave is that of a node on one line. */
const givenWidth = computed(() =>
  openFrameLayout.value || graph.drawsInRows(nodeId.value) ? undefined : props.node.width,
)
const nodeDomSize = computed(() => {
  const { x, y } = nodeContentSize.value
  return new Vec2(Math.max(x, givenWidth.value ?? 0), y)
})
/** What the resize observer measures, now. */
function measureWidgets(): Vec2 | undefined {
  const element = unrefElement(widgetTreeNode)
  if (!element) return undefined
  const { width, height } = element.getBoundingClientRect()
  return new Vec2(width, height).scale(1 / scale.value)
}
// The graph store computes this node's rectangle from its metadata and this size: see
// `nodeBox.ts`.
function reportSize() {
  if (widgetsDomSize.value.isZero()) return
  // Read off what was measured: the node's state may be ahead of it.
  const drawnInRows = rootNode.value?.querySelector(`[${ARGUMENT_ROW_ATTRIBUTE}]`) != null
  graph.nodeMeasuredInRows.set(nodeId.value, drawnInRows)
  graph.nodeBareSizes.set(nodeId.value, nodeDomSize.value)
}
watch(nodeDomSize, reportSize, { immediate: true })

providePopoverRoot(rootNode)

// The parameter chips of an open frame are in this node's row: where each is (from the node's left
// and top, and how wide) is where the edges into the body start and its port band is, and is read off the DOM when the row's
// content changes. Nothing here is read by a synchronous watcher.
const frameInputCount = computed(() => graph.openFrames.get(nodeId.value)?.frame.inputs.length ?? 0)
// The parameters' names, in order: a rename or a reorder moves the chips with the count unchanged.
const frameInputNames = computed(
  () =>
    graph.openFrames
      .get(nodeId.value)
      ?.frame.inputs.map((input) => input.name)
      .join('|') ?? '',
)
// What is written before the lambda in the row, for a host with an open frame only: arguments
// that come to stand before the lambda (a one-line lambda given a second line moves behind the
// named arguments that followed it) move the chips, with their count, their names and often the
// row's width unchanged.
const frameRowBefore = computed(() => {
  const open = graph.openFrames.get(nodeId.value)
  if (!open) return ''
  const code = props.node.innerExpr.code()
  const lambda = open.frame.lambda.code()
  return code.endsWith(lambda) ? code.slice(0, -lambda.length) : code
})
let measuredChips = 0
function measureFrameChips() {
  const count = frameInputCount.value
  // A node without an open frame (nearly every node) has nothing to measure, and reads no DOM.
  if (count === 0 && measuredChips === 0) return
  const root = rootNode.value
  const { left, top } = root?.getBoundingClientRect() ?? { left: 0, top: 0 }
  for (let index = 0; index < Math.max(count, measuredChips); index++) {
    const chip = index < count ? root?.querySelector(`[data-input-index="${index}"]`) : null
    if (chip == null) {
      graph.setFrameInputPlace(nodeId.value, index, undefined)
      continue
    }
    const rect = chip.getBoundingClientRect()
    graph.setFrameInputPlace(nodeId.value, index, {
      x: (rect.left - left) / scale.value,
      width: rect.width / scale.value,
      top: (rect.top - top) / scale.value,
    })
  }
  measuredChips = count
}
watch(
  [
    () => openFrameLayout.value != null,
    frameInputCount,
    frameInputNames,
    frameRowBefore,
    widgetsDomSize,
  ],
  () => measureFrameChips(),
  { flush: 'post', immediate: true },
)
onUnmounted(() => {
  for (let index = 0; index < measuredChips; index++)
    graph.setFrameInputPlace(nodeId.value, index, undefined)
})

// Declared before the node's message: whether a message is shown depends on them (`expand`), and
// the watchers below read the message while the component is set up. Declared after, they were
// read before initialisation for a node that mounts with a message shown on hover (a warning, or
// an error from an input): "Try again" after a render error crashed again (real-engine run 4, R1).
const nodeHovered = ref(false)
watch(nodeHovered, (hovered) => graph.nodeHovered.set(nodeId.value, hovered))
const { baseColor, selected, pending } = useComponentColors(graph.db, nodeSelection, nodeId)

const nodeMessage = useNodeMessage({
  graphDb: graph.db,
  expand: () => nodeHovered.value || selected.value,
  nodeId,
})
const visibleMessage = computed(() =>
  frameValuesHidden.value ? undefined : nodeMessage.visibleMessage.value,
)
const hiddenMessage = computed(() =>
  frameValuesHidden.value ? undefined : nodeMessage.hiddenMessage.value,
)
/** One edit, so that one undo gives back the visualization the user had. */
function showWarnings() {
  const vis = props.node.vis
  if (vis?.visible && visIdentifierEquals(vis.identifier, WARNINGS_VISUALIZATION)) return
  graph.setNodeVisualization(nodeId.value, { identifier: WARNINGS_VISUALIZATION, visible: true })
}
// Under an open function frame, the message hangs under the frame's box (its visualization
// included), as under a closed node's visualization. Its room is kept whether it is shown in full or as an icon (the icon expands when the node is
// hovered), so the graph store lays out around it and hovering moves nothing.
watch(
  // Only where the layout reads it (a host with a frame, a line of a body).
  // While the values are hidden (a step is awaited) the message is hidden, not gone: its room
  // stays, so a step lays out nothing.
  () =>
    frameValuesHidden.value ? undefined : (
      (inFrame.value || openFrameLayout.value != null) &&
      (visibleMessage.value != null || hiddenMessage.value != null)
    ),
  (hasMessage) => {
    if (hasMessage != null) graph.nodeHasMessage.set(nodeId.value, hasMessage)
  },
  { immediate: true },
)
// The message may be wider than its node: under an open frame, the host's edges start below it.
const messageNode = ref<{ $el: HTMLElement }>()
// Measured only where it matters: under an open frame, and in a frame's body (the layout reserves
// its width). An ordinary node has no frame to lay out around it.
// Not a synchronous watcher of the message: see `useNodeMessageWidth`.
useNodeMessageWidth({
  target: () => (inFrame.value || openFrameLayout.value ? messageNode.value?.$el : undefined),
  scale: () => scale.value,
  // Only where the width is laid out around (see the measurement above): an ordinary node reads
  // nothing here.
  // While the values are hidden (a step is awaited) the width stays: the frame does not narrow.
  shown: () =>
    frameValuesHidden.value ? undefined : (
      (inFrame.value || openFrameLayout.value != null) && visibleMessage.value != null
    ),
  report: (width) => {
    if (width != null) graph.nodeMessageWidths.set(nodeId.value, width)
    else graph.nodeMessageWidths.delete(nodeId.value)
  },
})

const detailedView = computed<boolean>(
  () => nodeSelection != null && nodeSelection.isSoleSelection(nodeId.value),
)
watch(detailedView, (extended) => graph.nodeDetailedView.set(nodeId.value, extended), {
  immediate: true,
})

const lineRoom = provideLineRoom({
  width: () => givenWidth.value,
  measure: () => measureWidgets()?.add(new Vec2(NODE_CONTENT_PADDING * 2, 0)).x,
  measured: () => widgetsDomSize.value,
  isSelected: () => detailedView.value,
  onFitted: (widths) => {
    // At once, and not when the resize observer says so: the graph is laid out for it in this frame.
    const size = measureWidgets()
    if (size && !size.equalsApproximately(widgetsDomSize.value, 0.01)) widgetsDomSize.value = size
    reportSize()
    if (widths) graph.nodeFittedWidths.set(nodeId.value, widths)
    else graph.nodeFittedWidths.delete(nodeId.value)
  },
})

const expanded = toRef(() => props.node.isExpanded)
const inRows = computed(() => graph.drawsInRows(nodeId.value))
/**
 * The menu hangs from the node's first line, and its lower arm is where the edge into the first row
 * ends: with an edge there, the menu stands further left.
 */
const menuClearsEdge = computed(
  () =>
    inRows.value &&
    graph
      .rowEnds(nodeId.value)
      .some(({ row }) => row.entryY != null && row.entryY < MENU_BOTTOM_FROM_NODE_TOP),
)

const menuVisible = computed(() => menuEnabledByHover.value || detailedView.value)
const menuFull = ref(false)
const menuHovered = ref(false)

function eventScenePos(event: MouseEvent) {
  const clientPos = event && new Vec2(event.clientX, event.clientY)
  return clientPos && navigator?.clientToScenePos(clientPos)
}

const nodeHoverPos = ref<Vec2>()
const selectionHoverPos = ref<Vec2>()
function updateNodeHover(event: PointerEvent | undefined) {
  nodeHoverPos.value = event && eventScenePos(event)
}

const menuCloseTimeout = ref<ReturnType<typeof setTimeout>>()
const menuEnabledByHover = ref(false)
watchEffect(() => {
  if (menuCloseTimeout.value != null) {
    clearTimeout(menuCloseTimeout.value)
    menuCloseTimeout.value = undefined
  }
  const inZone = (pos: Vec2 | undefined) =>
    pos != null &&
    pos.sub(nodePosition.value).x <
      NODE_CONTENT_PADDING + ICON_WIDTH + GRAB_HANDLE_X_MARGIN_L + GRAB_HANDLE_X_MARGIN_R
  const hovered =
    nodeHovered.value ||
    menuHovered.value ||
    inZone(nodeHoverPos.value) ||
    (menuEnabledByHover.value && inZone(selectionHoverPos.value))
  if (hovered) {
    menuEnabledByHover.value = true
  } else if (!hovered && menuEnabledByHover.value) {
    menuCloseTimeout.value = setTimeout(() => {
      menuEnabledByHover.value =
        menuHovered.value || inZone(nodeHoverPos.value) || inZone(selectionHoverPos.value)
    }, MENU_CLOSE_TIMEOUT_MS)
  }
})

watch(menuVisible, (visible) => {
  if (!visible) menuFull.value = false
})

function setSoleSelected() {
  nodeSelection?.setSelection(new Set([nodeId.value]))
}

function ensureSelected() {
  if (!nodeSelection?.isSelected(nodeId.value)) {
    setSoleSelected()
  }
}

const outputHovered = computed(() => graph.nodeOutputHovered.get(nodeId.value))

// A resize drag is one undo step, the nodes it pushes included.
function useResizeUndoStep() {
  let release: (() => void) | undefined
  function setHolding(resizing: boolean) {
    release?.()
    release = resizing ? module.value.undoManager.holdStep() : undefined
  }
  // The handles report the end of a drag also when the window loses focus. If they go without doing
  // so, the step must not stay open: every later edit would join it.
  onUnmounted(() => setHolding(false))
  return setHolding
}
const setVisualizationResizing = useResizeUndoStep()
const setResizing = useResizeUndoStep()
const {
  visualizationWidth,
  isVisualizationEnabled,
  isVisualizationPreviewed,
  vizHeight,
  visualization,
} = useNodeVisualization({
  vis: () => props.node.vis,
  nodeHovered: () => nodeHovered.value || outputHovered.value,
  nodeWidgetsSize: nodeDomSize,
  nodePos: () => props.node.position,
  scale,
  isFocused: detailedView,
  typeinfo: () => expressionInfo.value?.typeInfo,
  dataSource: () => ({ type: 'node', nodeId: props.node.rootExpr.externalId }) as const,
  hidden: computed(() => props.edited || frameValuesHidden.value),
  suppressed: frameValuesHidden,
  emit,
  onResizingChange: setVisualizationResizing,
})
/**
 * Where the visualization's panel starts, from the node's top, when the frame is open: directly
 * under the frame's bottom edge, at the frame's width (the frame is at least as wide as it needs).
 */
const visualizationPanelTop = computed(() => {
  const frame = openFrameLayout.value
  return frame && frame.rect.bottom - props.node.position.y
})
const visualizationAttachedWidth = computed(() => openFrameLayout.value?.rect.width)
// The attached visualization's right edge is the frame's continued: its right handle resizes the
// frame, as the frame's own right edge does.
const frameResize = useFrameResize(nodeId)
function setFrameWidthResizing(resizing: boolean) {
  if (resizing) frameResize.begin()
  else frameResize.end()
}
onUnmounted(frameResize.abort)
/** Where the message starts, from the node's top, when it hangs below a frame's box. */
const messageStyle = computed(() => {
  const frame = openFrameLayout.value
  if (!frame) return undefined
  return {
    top: `${frame.hostMessageTop - props.node.position.y}px`,
    marginTop: 0,
    transform: 'none',
  }
})

watch(isVisualizationPreviewed, (newVal) => {
  if (newVal) {
    graph.db.moveNodeToTop(nodeId.value)
  } else {
    graph.nodeHovered.delete(nodeId.value)
  }
})

const transform = computed(() => {
  const { x, y } = nodePosition.value
  return `translate(${x}px, ${y}px)`
})

// A drag that starts on an argument pops it out instead of moving the node.
const popOutDrag = usePopOutDrag({
  clientToScenePos: (client) => navigator?.clientToScenePos(client),
  nodeRect: () => graph.nodeRects.get(nodeId.value),
  popOut: ({ port, name, type }, position) => emit('popOut', port, name, type, position),
  isPointerDown: () => isPointerDown.value,
  isDragged: () => isDragged.value,
  keyEvents: useGlobalEventRegistry().globalEventRegistryPre,
})
const { isDragged, isPointerDown, pointerEvents } = useClickableDraggable({
  dragMove: (fullOffset) => {
    if (!popOutDrag.dragMove(fullOffset)) emit('dragging', fullOffset)
  },
  dragCommit: () => {
    if (!popOutDrag.dragCommit()) emit('draggingCommited')
  },
  dragCancel: () => {
    if (!popOutDrag.dragCancel()) emit('draggingCancelled')
  },
  click: (e: MouseEvent) => {
    nodeSelection?.handleSelectionOf(e, new Set([nodeId.value]))
    nodeEditHandler(e)
  },
  doubleClick: () => {
    // A line of a function frame is part of its host's code: there is no method call to enter.
    if (!inFrame.value) emit('enterNode')
  },
})
watch(isDragged, () => graph.db.moveNodeToTop(nodeId.value))
const popOutGhost = computed(() => {
  const ghost = popOutDrag.ghost.value
  if (ghost == null || !isDragged.value) return undefined
  const code = module.value.ast?.tryGet(ghost.source.port)?.code() ?? ''
  const { x, y } = ghost.position.sub(nodePosition.value)
  return {
    text: code.length > 40 ? `${code.slice(0, 39)}…` : code,
    style: { transform: `translate(${x}px, ${y}px)` },
  }
})
// A node removed while it is being dragged (deleted, or undone) sends no pointer events any more:
// end the drag here, or it would hold its undo step open.
onBeforeUnmount(() => {
  if (isPointerDown.value) emit('draggingCancelled')
})

const isRecordingOverridden = computed({
  get() {
    return props.node.prefixes.enableRecording != null
  },
  set(shouldOverride) {
    // A line of a function frame runs as part of its host: its own Write toggle would mean nothing.
    if (inFrame.value) return
    module.value.edit((edit) => {
      // The prefix takes no arguments of its own. A legacy three-argument prefix is always dropped:
      // when Write is turned on it is replaced by the current form.
      const replacement = shouldOverride && !projectStore.isRecordingEnabled ? [] : undefined
      prefixes.value.modify(edit.getVersion(props.node.rootExpr), {
        enableRecording: replacement,
        enableRecordingLegacy: undefined,
      })
      return Ok()
    })
  },
})

const writesEveryRun = computed(() => writesOnEachRun(props.node.innerExpr))

const expressionInfo = computed(() => graph.db.getExpressionInfo(props.node.innerExpr.externalId))

const nodeEditHandler = nodeEditBindings.handler({
  edit: () => actionHandlers['component.startEditing'].action(),
})

let prevNodeRect: Rect | undefined = undefined
watchEffect(() => {
  if (nodeDomSize.value.isZero()) return
  // A previewed visualization (modifier held while hovering) floats over the graph: it is not part
  // of the node's rectangle, so the node's edges and output port stay where they are.
  const vizInRect = !isVisualizationPreviewed.value
  const vizWidth = vizInRect ? visualizationWidth.value : 0
  const vizShown = vizInRect ? vizHeight.value : 0
  const frame = openFrameLayout.value
  // With its function frame open, the node, the frame attached to it, the visualization attached
  // under the frame and the message under that are one box: what selection, dragging, snapping,
  // fitting to the view and tidy up see of the node.
  const newRect = new Rect(
    props.node.position,
    hostBoxSize({
      nodeSize: nodeDomSize.value,
      nodeTop: props.node.position.y,
      visualizationWidth: vizWidth,
      visualizationHeight: vizShown,
      frame,
      messageWidth: graph.nodeMessageWidths.get(nodeId.value),
    }),
  )
  if (!prevNodeRect?.equals(newRect)) {
    emit('update:rect', newRect)
    prevNodeRect = newRect
  }
})

// === Recompute node expression ===

function useRecomputation() {
  // The node is considered to be recomputing for at least this time.
  const MINIMAL_EXECUTION_TIMEOUT_MS = 500
  const recomputationTimeout = ref(false)
  const actualRecomputationStatus = nodeExecution.isBeingRecomputed(nodeId.value)
  const isBeingRecomputed = computed(
    () => recomputationTimeout.value || actualRecomputationStatus.value,
  )
  function recomputeOnce() {
    nodeExecution.recomputeOnce(nodeId.value, 'Live')
    recomputationTimeout.value = true
    setTimeout(() => (recomputationTimeout.value = false), MINIMAL_EXECUTION_TIMEOUT_MS)
  }
  return { recomputeOnce, isBeingRecomputed }
}

// === Style and colors ===

/**
 * Node height: A node is auto-sized unless the user has resized it. When it is auto-sized, its height is determined by
 * DOM/CSS. Each resizable widget has a preferred size that is used as its `min-height`, with the effect that the node
 * takes the size of the largest resizable widget present. If the user resizes the node, and the node is in expanded
 * mode, the specified height overrides any widget preferences.
 */
// The height is that of a node on one line: in rows the node fits its content.
const nodeHeightOverride = computed(() => (inRows.value ? undefined : props.node.height))
const nodeHeightOverridden = computed(() => nodeHeightOverride.value != null)
/** An open visualization may be wider than the node was made, and the node is then as wide as that. */
const drawnMinWidth = computed(() => Math.max(visualizationWidth.value, givenWidth.value ?? 0))
const nodeStyle = computed(() => {
  return {
    transform: transform.value,
    // Open, the visualization is attached under the frame at its width: the node is the frame's width.
    minWidth: openFrameLayout.value ? undefined : `${drawnMinWidth.value}px`,
    // With its frame open the node spans the frame: its left, top and right edges are the frame's.
    // Its natural width is measured from its widgets, which keep theirs (see `nodeDomSize`).
    width: openFrameLayout.value ? `${openFrameLayout.value.rect.width}px` : undefined,
    height: nodeHeightOverride.value ? `${nodeHeightOverride.value}px` : undefined,
    '--node-group-color': baseColor.value,
    ...(props.node.zIndex ? { 'z-index': props.node.zIndex } : {}),
    '--viz-below-node': `${vizHeight.value}px`,
  }
})

// Why a node in a function frame's body has no value, when the sampled call did not observe it.
const unobservedReason = computed(() =>
  graph.db.getUnobservedReason(props.node.innerExpr.externalId),
)
const nodeProgress = computed(() => evaluationProgress(expressionInfo.value) ?? 100)
const { progressStyles, watchProgress } = useProgressBackground(nodeProgress, {
  progressId: () => expressionInfo.value?.evaluationId ?? 0,
  initialColor: 'var(--color-node-background-pending)',
  finalColor: 'var(--color-node-background)',
})
const { progressAnimating, backgroundProgressEvents } = watchProgress()

const showProgressBar = computed(() => nodeProgress.value !== 100 || progressAnimating.value)

const nodeClass = computed<Record<string, boolean>>(() => {
  return {
    selected: selected.value,
    pending: pending.value,
    evaluating: showProgressBar.value,
    inputNode: props.node.type === 'input',
    outputNode: props.node.type === 'output',
    menuVisible: menuVisible.value,
    menuFull: menuFull.value,
    edited: props.edited,
    nodeHeightOverridden: nodeHeightOverridden.value,
    frameNoValues: frameValuesHidden.value,
    inRows: inRows.value,
    menuClearsEdge: menuClearsEdge.value,
  }
})

const backgroundStyles = computed(() =>
  composeTransition(showProgressBar.value ? progressStyles.value : {}, [
    '--color-node-background 0.2s ease',
    '--color-node-background-pending 0.2s ease',
  ]),
)

/**
 * Returns the provided CSS style properties, with the provided additional transitions combined with any existing
 * `transition`.
 */
function composeTransition(style: Record<string, string>, additionalTransitions: string[]) {
  return {
    ...style,
    transition: (style.transition ?
      [style.transition, ...additionalTransitions]
    : additionalTransitions
    ).join(','),
  }
}

// === Component actions ===

const { getNodeColor, getNodeColors } = injectNodeColors()
const nodeColor = computed(() => getNodeColor(nodeId.value))
const matchableColors = getNodeColors((node) => node !== nodeId.value)
const { recomputeOnce, isBeingRecomputed } = useRecomputation()

function selectBeforeAction<Handlers extends { [K in string]?: ActionHandler }>(
  handlers: Handlers,
) {
  for (const actionName in handlers) {
    const origAction = handlers[actionName]!.action
    handlers[actionName]!.action = (...args) => {
      setSoleSelected()
      origAction?.(...args)
    }
  }
  return handlers
}

const editingComment = ref(false)
const colorPickerOpened = ref(false)
const isExpanded = computed({
  get: () => props.node.isExpanded,
  set: (value) => graph.setNodeDisplayMode(nodeId.value, value ? 'expanded' : 'collapsed'),
})

/** Whether the graph shown is that of a function other than the project's `main`. */
const inFunction = computed(() => {
  const method = graph.currentMethod.pointer
  return method.ok && !methodPointerEquals(method.value, projectStore.entryPoint)
})

const actionHandlers = registerHandlers(
  selectBeforeAction({
    'component.enterNode': {
      available: computed(() => !inFrame.value && graph.nodeCanBeEntered(nodeId.value)),
      action: () => emit('enterNode'),
    },
    'component.useAsOutput': {
      // Not on `main`, which no one calls. A line of a function frame is returned by dropping its
      // value on the frame's `return`.
      available: computed(
        () =>
          inFunction.value &&
          props.node.type === 'component' &&
          !inFrame.value &&
          (props.node.pattern == null || props.node.pattern instanceof Ast.Ident),
      ),
      enabled: computed(() => {
        const name = props.node.pattern?.code()
        return name == null || name !== graph.methodResultName
      }),
      action: () => {
        graph.useAsOutput(nodeId.value)
      },
    },
    'component.startEditing': {
      action: () => emit('update:edited', props.node.rootExpr.code().length),
    },
    'component.editingComment': toggledAction(editingComment),
    'component.createNewNode': {
      action: () => emit('createNodes', [{ commit: false, content: undefined }]),
    },
    'component.toggleDocPanel': {
      action: () => emit('toggleDocPanel'),
    },
    'component.toggleVisualization': {
      ...toggledAction(isVisualizationEnabled),
      description: computed(() =>
        isVisualizationEnabled.value ? 'Hide visualization' : 'Show visualization',
      ),
    },
    'component.toggleExpanded': {
      ...toggledAction(isExpanded),
      description: computed(() => (isExpanded.value ? 'Collapse Component' : 'Expand Component')),
    },
    'component.toggleArgumentRows': {
      available: computed(() => graph.canOpenRows(nodeId.value)),
      toggled: () => props.node.argumentRows,
      action: () => graph.toggleArgumentRows([nodeId.value]),
    },
    'component.pickColor': toggledAction(colorPickerOpened),
    'component.recompute': {
      enabled: computed(() => !isBeingRecomputed.value),
      action: recomputeOnce,
    },
    ...provideWidgetControlledActions(['component.widget.editMethodName']),
  }),
)

const nodeMenuActions: DisplayableActionName[] = [
  'component.toggleDocPanel',
  'component.toggleVisualization',
  'component.createNewNode',
  'component.useAsOutput',
  'component.editingComment',
  'component.toggleExpanded',
  'component.toggleArgumentRows',
  'component.recompute',
  'component.pickColor',
  'component.enterNode',
  'component.widget.editMethodName',
  'component.startEditing',
  'components.copy',
  'components.deleteSelected',
  'components.deleteAndConnectAround',
]

const multiSelectionMenuActions: DisplayableActionName[] = [
  'components.collapse',
  'components.pickColorMulti',
  'components.copy',
  'components.deleteSelected',
]

const alignmentMenuActions: DisplayableActionName[] = [
  'components.alignLeft',
  'components.alignCenter',
  'components.alignRight',
  'components.alignTop',
  'components.alignBottom',
  'components.tidyUp',
]

const spacingMenuActions: DisplayableActionName[] = [
  'components.spaceVertical',
  'components.spaceVerticalTight',
  'components.spaceVerticalZero',
  'components.spaceVerticalWide',
]

const selectionSize = computed(() => nodeSelection?.selected.size ?? 0)
const hasMultiSelection = computed(() => selectionSize.value > 1)

/**
 * What a line of a function frame does not offer: it is not entered or collapsed (it is part of its
 * host's code), and tidy up leaves the lines of a frame as they are.
 */
const NOT_IN_FRAME = new Set<DisplayableActionName>([
  'component.enterNode',
  'components.collapse',
  'components.tidyUp',
])
const offered = (actions: DisplayableActionName[]) =>
  inFrame.value ? actions.filter((action) => !NOT_IN_FRAME.has(action)) : actions

const menuActions = computed(() => offered(nodeMenuActions))

const contextMenuActions = computed<DisplayableActionName[]>(() =>
  offered(hasMultiSelection.value ? multiSelectionMenuActions : nodeMenuActions),
)
const alignmentActions = computed(() => offered(alignmentMenuActions))

onWindowBlur(() => {
  graph.nodeHovered.delete(nodeId.value)
  updateNodeHover(undefined)
})

const nodeName = computed(() => props.node.pattern?.code())

// === Node resizing ===

const isOnOneLine = computed(() => !openFrameLayout.value && !inRows.value)
/** A node can be made wider where that shows more: where a list on its line does not show every item. */
const canResizeWidth = computed(
  () => isOnOneLine.value && (givenWidth.value != null || lineRoom.canShowMore.value),
)
const resizeHandles = useResizeHandles({
  // From where its edge is drawn.
  size: () => new Vec2(Math.max(nodeDomSize.value.x, drawnMinWidth.value), nodeDomSize.value.y),
  scale,
})
resizeHandles.onResizeHeight((value) => emit('update:height', value))
resizeHandles.onResizeWidth((value) => {
  // No wider than its line is by itself: that is a node with no width of its own.
  const line = graph.nodeFittedWidths.get(nodeId.value)?.line ?? nodeDomSize.value.x
  emit('update:width', value > line ? value : undefined)
})
resizeHandles.onResizingChange((sides) =>
  setResizing(sides.bottom === true || sides.right === true),
)
</script>

<template>
  <div
    ref="rootNode"
    class="GraphNode define-node-colors"
    :style="nodeStyle"
    :class="nodeClass"
    :data-node-id="nodeId"
    :data-testid="inFrame ? 'frame-body-node' : undefined"
    :data-pending="pending || undefined"
    :data-no-values="frameValuesHidden || undefined"
    :title="unobservedReason"
    :data-not-observed="unobservedReason"
    @pointerdown.stop
  >
    <div class="binding" v-text="nodeName" />
    <button
      v-if="!menuVisible && isRecordingOverridden && !inFrame"
      class="overrideRecordButton clickable"
      data-testid="recordingOverriddenButton"
      @click="((isRecordingOverridden = false), setSoleSelected())"
    >
      <SvgIcon name="workflow_play" />
    </button>
    <div
      v-if="!menuVisible && writesEveryRun"
      class="writesEveryRunBadge"
      :class="{ besideRecordButton: isRecordingOverridden && !inFrame }"
      data-testid="writesEveryRunBadge"
      title="Runs on every change, even with writing off (write_operation=False)"
    >
      <SvgIcon name="repeat" />
    </div>
    <ComponentMenu
      v-if="menuVisible"
      :colorPickerOpened="colorPickerOpened"
      :currentNodeColor="nodeColor"
      :matchableColors="matchableColors"
      :actions="menuActions"
      @setNodeColor="emit('setNodeColor', $event)"
      @closeColorPicker="colorPickerOpened = false"
      @update:hovered="menuHovered = $event"
      @click.capture="setSoleSelected"
    />
    <GraphVisualization
      v-bind="visualization"
      :panelTop="visualizationPanelTop"
      :attachedWidth="visualizationAttachedWidth"
      @update:resizingFrameWidth="setFrameWidthResizing"
      @resizeFrameWidth="frameResize.step({ width: $event })"
      @createNodes="emit('createNodes', $event)"
      @click.capture="setSoleSelected"
    />
    <GraphNodeComment
      v-model:editing="editingComment"
      :node="node"
      class="beforeNode"
      @click.capture="setSoleSelected"
    />
    <ContextMenuTrigger :actions="contextMenuActions" @contextmenu="ensureSelected">
      <template #menuElements>
        <div v-if="hasMultiSelection">
          <GraphNodeSubmenu label="Align" icon="align_left" :actions="alignmentActions" />
          <GraphNodeSubmenu label="Spacing" icon="space_default" :actions="spacingMenuActions" />
        </div>
      </template>
      <div
        :class="{ content: true, dragged: isDragged }"
        :style="contentNodeStyle"
        @pointerdown.capture="popOutDrag.pointerdown($event)"
        v-on="pointerEvents"
        @pointerenter="((nodeHovered = true), updateNodeHover($event))"
        @pointerleave="((nodeHovered = false), updateNodeHover(undefined))"
        @pointermove="updateNodeHover"
      >
        <ComponentWidgetTree
          ref="widgetTreeNode"
          :ast="props.node.innerExpr"
          :nodeId="nodeId"
          :rootElement="rootNode"
          :nodeType="props.node.type"
          :primaryApplication="primaryApplication"
          :conditionalPorts="props.node.conditionalPorts"
          :showDetails="detailedView"
          :expanded="expanded"
          :argumentRows="graph.isInRows(nodeId)"
        />
        <ResizeHandles
          v-if="isOnOneLine && (isExpanded || canResizeWidth)"
          :bottom="isExpanded"
          :right="canResizeWidth"
          v-on="resizeHandles.events"
        />
        <div
          v-if="popOutGhost"
          class="popOutGhost"
          :style="popOutGhost.style"
          data-testid="popOutGhost"
          v-text="popOutGhost.text"
        />
      </div>
    </ContextMenuTrigger>
    <RowInputArrows v-if="inRows" :nodeId="nodeId" />
    <div class="statuses">
      <SvgButton
        v-if="hiddenMessage && nodeMessage.warningCount.value"
        class="warningCount"
        :name="hiddenMessage.name"
        :style="hiddenMessage.style"
        :label="nodeMessage.warningCount.value.text"
        :title="nodeMessage.warningCount.value.title"
        @activate="showWarnings"
        @keydown.space.stop
      />
      <SvgIcon v-else-if="hiddenMessage" v-bind="hiddenMessage" />
    </div>
    <GraphNodeMessage
      v-if="visibleMessage"
      ref="messageNode"
      v-bind="visibleMessage"
      class="afterNode shiftWhenMenuVisible"
      :style="messageStyle"
      @showWarnings="showWarnings"
    />
    <div class="nodeBackground" :style="backgroundStyles" v-on="backgroundProgressEvents"></div>
  </div>
</template>

<style scoped>
.GraphNode {
  position: absolute;
  border-radius: var(--node-border-radius);
  transition: box-shadow 0.2s ease-in-out;
  box-sizing: border-box;
  min-height: var(--node-base-height);
  --z-index-component: 24;
  --z-index-component-menu: 20;
  --z-index-selection-submenu: 25;
}

.nodeBackground {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  border-radius: var(--node-border-radius);
  background-color: var(--color-node-background);
  transition: background-color 0.2s ease;
  /* Prevent this element from confusing Playwright's actionability checks */
  pointer-events: none;
}

.ComponentWidgetTree {
  height: 100%;
}

.frameNoValues {
  opacity: 0.5;
}

.content {
  font-family: var(--font-code);
  position: relative;
  top: 0;
  left: 0;
  height: 100%;
  border-radius: var(--node-border-radius);
  display: flex;
  flex-direction: row;
  align-items: start;
  white-space: nowrap;
  z-index: var(--z-index-component);
}

.binding {
  font-family: var(--font-code);
  user-select: none;
  pointer-events: none;
  margin-right: 10px;
  color: black;
  position: absolute;
  right: 100%;
  top: 0;
  bottom: 0;
  opacity: 0;
  transition: opacity 0.2s ease-in-out;
  white-space: nowrap;
  display: flex;
  align-items: center;
}

.menuVisible .binding {
  margin-right: 50px;
}

.selected .binding {
  opacity: 1;
}

.ComponentMenu {
  z-index: var(--z-index-component-menu);
  &.partial {
    z-index: 1;
  }
}

/* In rows, what stands beside the node stands beside its first line. */
.inRows {
  > .binding,
  > .statuses,
  > .overrideRecordButton,
  > .writesEveryRunBadge {
    bottom: auto;
    height: var(--node-base-height);
  }
  > .ComponentMenu {
    /* As far below the first line as below a node of one line. */
    top: calc(var(--node-base-height) + 36px - var(--outer-diameter));
    bottom: auto;
  }
}
/* The least that puts the menu clear of the end of an edge (its last 10px) into the first row. */
.menuClearsEdge {
  --menu-shift: 42px;
  > .ComponentMenu {
    left: calc(-36px - var(--menu-shift));
  }
  &.menuVisible > .binding {
    margin-right: calc(50px + var(--menu-shift));
  }
}

.beforeNode {
  position: absolute;
  bottom: 100%;
  width: calc(max(100%, 800px));
  max-width: max-content;
  margin-bottom: var(--node-vertical-gap);
  /* Allow space for the input arrow. */
  left: 24px;
  transition: left 0.1s ease-out;
}
.menuFull .beforeNode {
  left: 64px;
}

.afterNode {
  position: absolute;
  top: 100%;
  margin-top: var(--node-vertical-gap);
  /*noinspection CssUnresolvedCustomProperty*/
  transform: translateY(var(--viz-below-node));
}
.shiftWhenMenuVisible {
  left: 0;
  transition:
    left 0.1s ease-out,
    opacity 0.2s ease;
}
.menuVisible .shiftWhenMenuVisible {
  left: 40px;
}

.belowMenu {
  position: absolute;
  top: calc(100% + 40px);
}

.statuses {
  position: absolute;
  pointer-events: none;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  top: 0;
  right: 100%;
  margin-right: 8px;
  transition: opacity 0.2s ease-in-out;
}

.GraphNode.selected .statuses {
  opacity: 0;
}

/* The number goes before the icon, so that the icon stays where a lone icon is. */
.statuses .warningCount {
  --button-padding: 0 0 0 4px;
  flex-direction: row-reverse;
  height: 20px;
  margin: 0;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;

  > :deep(div) {
    color: color-mix(in oklab, var(--color-warning), black 45%);
  }
}

.overrideRecordButton,
.writesEveryRunBadge {
  position: absolute;
  display: flex;
  align-items: center;
  backdrop-filter: var(--blur-app-bg);
  background: var(--color-app-bg);
  border-radius: var(--radius-full);
  color: red;
  padding: 8px;
  height: 100%;
  right: 100%;
  margin-right: 4px;
}

/* Left of the Write button where a node has both: its icon, its padding and the gap. */
.writesEveryRunBadge.besideRecordButton {
  margin-right: 40px;
}

.dragged {
  cursor: grabbing !important;
}

/* The argument being popped out, following the pointer. Positioned from the node's top-left. */
.popOutGhost {
  position: absolute;
  top: 0;
  left: 0;
  padding: 2px 8px;
  border-radius: var(--node-port-border-radius);
  background-color: var(--color-node-primary);
  color: var(--color-text-inversed);
  opacity: 0.85;
  white-space: nowrap;
  pointer-events: none;
  z-index: var(--z-index-component);
}

/* We use this instead of "v-show", because we want the node content being still laid out,
   so the edges won't jump. */
.edited {
  visibility: hidden;
}
</style>

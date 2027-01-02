<script setup lang="ts">
import {
  useCurrentProject,
  useGraphStore,
  useProjectNames,
  useProjectStore,
  useSuggestionDbStore,
  useWidgetRegistry,
} from '$/components/WithCurrentProject.vue'
import { panelEquals, useContainerData } from '$/providers/container'
import { useOpenedProjects } from '$/providers/openedProjects'
import type { Node, NodeId } from '$/providers/openedProjects/graph'
import type { ConnectedEdge } from '$/providers/openedProjects/graph/graph'
import { METHOD_TARGET, type CreationTarget } from '$/providers/openedProjects/graph/frameInsertion'
import {
  isInputNode,
  nodeId,
  sameBlock,
  type NodeBlock,
} from '$/providers/openedProjects/graph/graphDatabase'
import {
  requiredImportsForTypeName,
  type RequiredImport,
} from '$/providers/openedProjects/module/imports'
import { leftOutMessage } from '$/providers/openedProjects/module/writtenImports'
import { provideNodeExecution } from '$/providers/openedProjects/project/nodeExecution'
import type { SuggestionId, Typename } from '$/providers/openedProjects/suggestionDatabase/entry'
import { useLocalVersioning } from '$/providers/localVersioning'
import { useRightPanelData } from '$/providers/rightPanel'
import { saveShortcutInScope } from '@/util/saveShortcutScope'
import { useText } from '$/providers/text'
import { graphBindings } from '@/bindings'
import BottomPanel from '@/components/BottomPanel.vue'
import { dockTabActions, provideCodeTabFocus, useDockTab } from '@/components/BottomPanel/dockTab'
import CodeEditor from '@/components/CodeEditor.vue'
import EngineLogPanel from '@/components/EngineLogs/EngineLogPanel.vue'
import { markSeenWhile, useEngineLogStream } from '@/components/EngineLogs/engineLogStream'
import ComponentBrowser from '@/components/ComponentBrowser.vue'
import type { Usage } from '@/components/ComponentBrowser/input'
import { usePlacement } from '@/components/ComponentBrowser/placement'
import ContextMenuTrigger from '@/components/ContextMenuTrigger.vue'
import GraphEdges from '@/components/GraphEditor/GraphEdges.vue'
import GraphFrames from '@/components/GraphEditor/GraphFrames.vue'
import GraphNodes from '@/components/GraphEditor/GraphNodes.vue'
import {
  collapseNodes as collapseNodesIntoFunction,
  type CollapseDeps,
} from '@/components/GraphEditor/collapseNodes'
import { helpActionHandlers } from '@/components/GraphEditor/helpActions'
import { useGraphEditorClipboard } from '@/components/GraphEditor/graphClipboard'
import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import { keepInitialView, placeAtFullSize } from '@/components/GraphEditor/initialView'
import {
  carryCreationTarget,
  restoreCreationTarget,
  restoredSourcePort,
  type CarriedComponentBrowserInput,
  type ViewCarryOver,
} from '@/components/GraphEditor/viewCarryOver'
import { useToast } from '@/util/toast'
import {
  selectionActionHandlers,
  undeletableMessage,
} from '@/components/GraphEditor/selectionActions'
import { createSelectionAlignmentHandlers } from '@/components/GraphEditor/selectionAlignment'
import { useGraphTidy } from '@/components/GraphEditor/tidy/useGraphTidy'
import { useGraphEditorToasts, useImportsAddedOnOpenToast } from '@/components/GraphEditor/toasts'
import { useUnresolvedLibrariesToast } from '@/components/GraphEditor/editionSwitch'
import { uploadedExpression, Uploader, type UploadResult } from '@/components/GraphEditor/upload'
import {
  DATA_READ_FORMAT_WIDGET_QUERY,
  fileNameOf,
  formatTypeForDrop,
} from '@/components/GraphEditor/widgets/WidgetFunction/formatForPath'
import GraphMissingView from '@/components/GraphMissingView.vue'
import GraphMouse from '@/components/GraphMouse.vue'
import PopoverRootProvider from '@/components/PopoverRootProvider.vue'
import SceneScroller from '@/components/SceneScroller.vue'
import TopBar from '@/components/TopBar.vue'
import { builtinWidgets } from '@/components/widgets'
import { useDoubleClick } from '@/composables/doubleClick'
import { unrefElement, useEventConditional } from '@/composables/events'
import { useGraphPaletteActions } from '@/composables/graphPaletteActions'
import { useNodeAppearanceCache } from '@/composables/nodeAppearanceCache'
import { useProjectMcpTools } from '@/mcp/useProjectMcpTools'
import { clearArea } from '@/mcp/viewTools'
import type { PlacementStrategy } from '@/composables/nodeCreation'
import { registerHandlers, toggledAction, type DisplayableActionName } from '@/providers/action'
import { useGlobalEventRegistry } from '@/providers/globalEventRegistry'
import { provideGraphEditorState } from '@/providers/graphEditorState'
import type { GraphNavigator } from '@/providers/graphNavigator'
import type { PortId } from '@/providers/portInfo'
import { provideGraphNavigator } from '@/providers/graphNavigator'
import { provideNodeColors } from '@/providers/graphNodeColors'
import { DEFAULT_NODE_SIZE } from '@/components/ComponentBrowser/placement'
import { splitChains } from '@/components/GraphEditor/chainNodes'
import { provideNodeCreation } from '@/providers/graphNodeCreation'
import { usePopOut } from '@/components/GraphEditor/popOut/popOut'
import { provideGraphSelection } from '@/providers/graphSelection'
import { provideStackNavigator } from '@/providers/graphStackNavigator'
import { injectKeyboard } from '@/providers/keyboard'
import { provideLanguageSupportExtensions } from '@/providers/languageSupportExtensions'
import { providePersisted } from '@/stores/persisted'
import { provideVisualizationStore } from '@/stores/visualization'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { partition } from '@/util/data/array'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import theme from '@/util/theme.json'
import { isDef, type VueInstance } from '@vueuse/core'
import * as iter from 'enso-common/src/utilities/data/iter'
import * as objects from 'enso-common/src/utilities/data/object'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { set } from 'lib0'
import {
  computed,
  onActivated,
  onDeactivated,
  onMounted,
  onScopeDispose,
  ref,
  toRaw,
  toRef,
  toValue,
  useTemplateRef,
  watch,
  watchEffect,
} from 'vue'
import { analyzeConnectAround } from './GraphEditor/detaching'
import { provideRenameSchedule } from './GraphEditor/widgets/WidgetFunctionName.vue'

const keyboard = injectKeyboard()
const container = useContainerData()
const rightPanel = useRightPanelData()
const projectStore = useProjectStore()
const projectNames = useProjectNames()
const graphStore = useGraphStore()
const { id: assetId, info: projectInfo, module } = useCurrentProject()
const widgetRegistry = useWidgetRegistry()
const suggestionDb = useSuggestionDbStore()
const visualizationStore = provideVisualizationStore(projectStore, suggestionDb.entries)
provideLanguageSupportExtensions({
  project: projectStore,
  projectNames,
  suggestionDb: suggestionDb.entries,
})

const nodeExecution = provideNodeExecution(projectStore)
;(window as any)._mockSuggestion = suggestionDb.mockSuggestion

onMounted(() => {
  widgetRegistry.loadWidgets(Object.entries(builtinWidgets))
  if (import.meta.env.DEV) {
    ;(window as any).suggestionDb = toRaw(suggestionDb.entries)
  }
})

// === Navigator ===

const viewportNode = useTemplateRef<VueInstance>('viewportNode')
const viewportElem = computed(() => unrefElement<HTMLElement>(viewportNode))
onMounted(() => viewportElem.value?.focus())
const graphNavigator: GraphNavigator = provideGraphNavigator(viewportNode, keyboard, {
  predicate: (e) => (e instanceof KeyboardEvent ? nodeSelection.selected.size === 0 : true),
})

// === Client saved state ===

// Saved views are keyed by the project's own id (its `.enso/project.json` UUID), not by its asset id:
// a local asset id is the project's path, which a new project takes over from a deleted one of the
// same name ("New Project 1"), together with the deleted project's saved view.
const currentProject = useCurrentProject()
let stopKeepingInitialView = () => {}
onScopeDispose(() => stopKeepingInitialView())
providePersisted(
  () => currentProject.maybeRef.value?.details.value.internalId ?? projectStore.id,
  graphStore,
  graphNavigator,
  (signal) => {
    stopKeepingInitialView()
    stopKeepingInitialView = keepInitialView({
      show: showInitialView,
      inputs: () => {
        const bounds = scrollBounds.value
        const viewport = graphNavigator.viewport.size.scale(graphNavigator.scale)
        // A string, so that an unchanged layout does not count as a change.
        return `${bounds.left} ${bounds.top} ${bounds.width} ${bounds.height} ${viewport.x} ${viewport.y}`
      },
      target: () => ({ pos: graphNavigator.targetLeftTop, scale: graphNavigator.targetScale }),
      signal,
    })
  },
)

// === Zoom/pan ===

const scrollBounds = computed(() => Rect.Bounding(...graphStore.visibleNodeAreas) ?? Rect.Zero)

function nodesBounds(nodeIds: Iterable<NodeId>) {
  return Rect.Bounding(...Array.from(nodeIds, (id) => graphStore.visibleArea(id)).filter(isDef))
}

function selectionBounds() {
  return nodesBounds(nodeSelection.selected) ?? scrollBounds.value
}

function zoomToSelected() {
  const bounds = selectionBounds()
  if (bounds) graphNavigator.panAndZoomTo(bounds, 0.1, Math.max(1, graphNavigator.targetScale))
}

/** Show a graph that has no saved view, at 100% (see {@link placeAtFullSize}). */
function showInitialView() {
  const elem = viewportElem.value
  if (!elem || elem.clientWidth === 0 || elem.clientHeight === 0) return
  const viewportSize = new Vec2(elem.clientWidth, elem.clientHeight)
  graphNavigator.setPosAndScale(placeAtFullSize(scrollBounds.value, viewportSize), 1)
}

function panToSelected() {
  const bounds = selectionBounds()
  if (bounds)
    graphNavigator.panTo([new Vec2(bounds.left, bounds.top), new Vec2(bounds.right, bounds.bottom)])
}

// == Breadcrumbs ==

const projectNameEdited = ref(false)
const stackNavigator = provideStackNavigator(projectStore, graphStore, projectNames)
const graphMissing = computed(() => module.value.root != null && !graphStore.currentMethod.ast.ok)

// === Toasts ===

const toasts = useGraphEditorToasts(projectStore)
useUnresolvedLibrariesToast(projectStore, {
  saveVersion: (comment) => localVersioning.saveIfEnabled(projectStore.assetId, comment),
})
useImportsAddedOnOpenToast(module, projectNames)

// === Selection ===

const nodeSelection = provideGraphSelection(
  graphNavigator,
  graphStore.nodeRects,
  graphStore.isPortDrawn,
  graphStore.isPortEnabled,
  {
    isValid: (id) => graphStore.db.isNodeId(id),
    // The rectangle of a node with its frame open holds the frame: a click in the frame is no click
    // on the node (that selects through the node's own events), or Delete would remove the host.
    pointHit: (id) => !graphStore.openFrames.has(id),
    // One scope per selection: the method's nodes (the host of a frame among them), or the lines of
    // one open frame. Every action on a selection then has one meaning.
    scopeOf: (id) => frameScope(graphStore.db.blockOf(id)),
    scopeAt: (point) => frameScope(graphStore.blockAt(point)),
    onSelected: (id) => graphStore.db.moveNodeToTop(id),
    onSoleSelected: (id) => graphStore.db.moveNodeToTop(id),
    toSorted: (ids) => {
      const idsSet = new Set(ids)
      const inputNodes = [
        ...iter.filter(
          iter.filterDefined(
            iter.map(idsSet, graphStore.db.nodeIdToNode.get.bind(graphStore.db.nodeIdToNode)),
          ),
          isInputNode,
        ),
      ]
      inputNodes.sort((a, b) => a.argIndex - b.argIndex)
      const nonInputNodeIds = graphStore.pickInCodeOrder(idsSet)
      return iter.chain(inputNodes.map(nodeId), nonInputNodeIds)
    },
  },
)

/** A selection's scope: the host of the frame whose lines are selected, `undefined` for the method. */
function frameScope(block: NodeBlock): NodeId | undefined {
  return block.kind === 'frame' ? block.host : undefined
}

// Clear selection whenever the graph view is switched.
watch(
  () => projectStore.executionContext.getStackTop(),
  () => nodeSelection.deselectAll(),
)

const detachInfo = computed(() => analyzeConnectAround(nodeSelection.selected, graphStore))

// === Node creation ===

const { collapse: collapsedNodePlacement } = usePlacement(
  toRef(graphStore, 'visibleNodeAreas'),
  toRef(graphNavigator, 'viewport'),
)

const { scheduleCreateNode, createNodes, placeNode, placeGroup, targetFrom, targetAt } =
  provideNodeCreation(
    module,
    graphStore,
    toRef(graphNavigator, 'viewport'),
    toRef(graphNavigator, 'sceneMousePos'),
    (nodes) => {
      clearFocus()
      if (nodes.size > 0) {
        nodeSelection.setSelection(nodes)
        panToSelected()
      }
    },
    // Called only when a creation is refused, after setup: `toasts` is defined below.
    (reason) => toasts.userActionFailed.show(`Could not add the component: ${reason}`),
    (leftOut) => toasts.userActionFailed.show(leftOutMessage(leftOut)),
  )

// Dragging an argument off a node pops it out into a node of its own, in the node's block.
const { popOut } = usePopOut({
  module,
  graph: graphStore,
  suggestionDb: () => suggestionDb.entries,
  projectNames,
  createNodes,
})
function popOutOf(
  source: NodeId,
  portId: Ast.AstId,
  argName: string,
  argType: string | undefined,
  position: Vec2,
) {
  popOut(portId, argName, argType, position, { block: graphStore.db.blockOf(source) })
}

// === MCP tools ===

// Below the navigator, the selection, the stack navigator and the placement, which it uses.
useProjectMcpTools({
  selectedNodes: () => nodeSelection.selected,
  selectNodes: (ids) => {
    if (ids.length === 0) {
      nodeSelection.deselectAll()
      return
    }
    nodeSelection.setSelection(new Set(ids))
    panToSelected()
  },
  enterNode: (id) => stackNavigator.enterNode(id),
  canLeaveMethod: () => stackNavigator.allowNavigationLeft.value,
  leaveMethod: () => stackNavigator.exitNode(),
  viewport: () => graphNavigator.viewport,
  viewportScale: () => graphNavigator.scale,
  collapseNodes: (ids, name) =>
    collapseNodesIntoFunction(collapseDeps(), ids, name ? { name } : {}),
  viewRect: () => viewportElem.value?.getBoundingClientRect() ?? new DOMRect(),
  // The overlays drawn over the viewport: the top bar, the scroll bars and, while the dock is
  // closed, its buttons at the bottom left (positioned in this editor, outside the viewport).
  // Called only when a tool runs, after setup: `root` is defined below.
  clearViewRect: () => {
    const view = viewportElem.value
    if (view == null) return new DOMRect()
    const boxes = (within: ParentNode | null | undefined, selector: string) =>
      Array.from(within?.querySelectorAll(selector) ?? [], (elem) => elem.getBoundingClientRect())
    return clearArea(view.getBoundingClientRect(), {
      top: boxes(view, '.TopBar'),
      right: boxes(view, '.ScrollBar .track.vertical'),
      bottom: [
        ...boxes(view, '.ScrollBar .track.horizontal'),
        ...boxes(root.value, '[data-testid="bottomDockButtons"]'),
      ],
    })
  },
  scale: () => graphNavigator.targetScale,
  // `panAndZoomTo` centres the rectangle at the largest scale in [0.1, 1] at which it fits.
  revealClientRect: (rect) =>
    graphNavigator.panAndZoomTo(
      graphNavigator.clientToSceneRect(
        Rect.FromBounds(rect.left, rect.top, rect.right, rect.bottom),
      ),
      0.1,
      1,
      true,
    ),
  // The scale is chosen by the caller (`graphImageFrame`): the range is that one scale.
  frameScene: (rect, scale) => graphNavigator.panAndZoomTo(rect, scale, scale, true),
  viewMoving: () => graphNavigator.transformChanging,
  // As `GraphNode.vue` passes the type info to its visualization's dropdown.
  visualizationsFor: (id) => {
    const node = graphStore.db.nodeIdToNode.get(id)
    const typeInfo = node && graphStore.db.getExpressionInfo(node.innerExpr.externalId)?.typeInfo
    return [...visualizationStore.byType(typeInfo)]
  },
  // Called only when a tool runs, after setup: `graphTidy` is defined below.
  tidy: (ids) => graphTidy.tidy(ids),
  // The handlers themselves, not the menu's actions, which check the panel's focus.
  alignment: createSelectionAlignmentHandlers(graphStore),
})

// === Clipboard Copy/Paste ===

const { copyNodesToClipboard, createNodesFromClipboard } = useGraphEditorClipboard(
  createNodes,
  pasteTarget,
)

/**
 * Where pasted nodes are written, as a new node is: in the function frame whose lines are selected,
 * else in the frame the pointer is in, else in the method. In a frame the pointer is not in (its
 * lines are selected, the pointer is elsewhere), the nodes are placed from one `anchor`, where a
 * node made from the selected line would go (below it), rather than from the pointer: the first
 * there, the others as far from it as they were copied.
 */
function pasteTarget(): { target: CreationTarget; anchor?: Vec2 | undefined } {
  const selected = set.first(nodeSelection.selected)
  const atPointer = targetAt(graphNavigator.sceneMousePos ?? undefined)
  if (selected == null || !graphStore.isFrameBodyNode(selected)) return { target: atPointer }
  const block = graphStore.db.blockOf(selected)
  return sameBlock(block, atPointer.block) ?
      { target: { block } }
    : { target: { block }, anchor: placeNode({ type: 'source', node: selected }, block) }
}

// === Action Handlers ===

const showCodeEditor = ref(false)
const dockTab = useDockTab()
const codeTabFocus = provideCodeTabFocus()
const graphTidy = useGraphTidy(graphStore)

const localVersioning = useLocalVersioning()
const { getText } = useText()

// The last known `git`, so that the save icon stays (disabled) while a status read fails.
const savingAvailable = () => localVersioning.hasGit(assetId.value)
/** Git's message while the repository is blocked; otherwise the action's own description. */
const blockedDescription = () => {
  const blocked = localVersioning.statusOf(assetId.value)?.blocked
  return blocked != null ? getText('versioningBlocked', blocked) : undefined
}

function selectedNodes() {
  return iter.filterDefined(
    iter.map(
      nodeSelection.selected,
      graphStore.db.nodeIdToNode.get.bind(graphStore.db.nodeIdToNode),
    ),
  )
}

function isProjectPanelFocused() {
  return panelEquals(container.focusedPanel, { type: 'project', id: assetId.value })
}

const deleteRefused = useToast.warning()

function explainUndeletable(nodes: Iterable<Node>) {
  const selected = [...nodes]
  // An output node that returns a deleted component by its name goes with that component.
  const deletedValueUses = new Set(
    selected.flatMap((node) =>
      node.type === 'component' ? [...graphStore.db.getNodeUsages(nodeId(node))] : [],
    ),
  )
  const message = undeletableMessage(
    selected.filter(
      (node) => node.type !== 'output' || !deletedValueUses.has(Ast.unwrapGroups(node.rootExpr).id),
    ),
  )
  if (message != null) deleteRefused.show(message)
}

const actionHandlers = registerHandlers({
  ...helpActionHandlers(rightPanel),
  'graph.renameProject': toggledAction(projectNameEdited),
  'graph.addComponent': {
    action: (ctx) => {
      nodeSelection.deselectAll()
      const clientPos = ctx?.openPosition
      const position = clientPos && graphNavigator.clientToScenePos(Vec2.FromXY(clientPos))
      const placement: PlacementStrategy =
        position ? { type: 'fixed', position } : { type: 'viewport' }
      // Opened at a point (the context menu): in the function frame the point is in.
      createWithComponentBrowser({ placement, target: targetAt(position ?? undefined) })
    },
  },
  ...dockTabActions(showCodeEditor, dockTab, codeTabFocus),
  'graph.toggleDocumentationEditor': {
    action: () => rightPanel.toggleTab('documentation'),
    toggled: () => rightPanel.tab === 'documentation',
  },
  'graph.refreshExecution': {
    action: () => nodeExecution.recomputeAll(),
  },
  'graph.recomputeAll': {
    action: () => nodeExecution.recomputeAll('Live'),
  },
  'graph.undo': {
    enabled: () => module.value.undoManager.canUndo,
    action: () => module.value.undoManager.undo(),
  },
  'graph.redo': {
    enabled: () => module.value.undoManager.canRedo,
    action: () => module.value.undoManager.redo(),
  },
  'graph.saveVersion': {
    available: savingAvailable,
    enabled: () => localVersioning.canSave(assetId.value),
    description: blockedDescription,
    action: () => void localVersioning.save(assetId.value),
  },
  'graph.saveVersionWithComment': {
    available: savingAvailable,
    enabled: () => localVersioning.canSave(assetId.value),
    description: blockedDescription,
    action: () => localVersioning.askToSave(assetId.value),
  },
  'graph.fitAll': {
    action: zoomToSelected,
  },
  'components.tidyUp': {
    enabled: () => graphStore.db.nodeIdToNode.size >= 2,
    action: () => graphTidy.tidy([...nodeSelection.selected]),
  },
  'components.toggleArgumentRows': {
    enabled: () => [...nodeSelection.selected].some((id) => graphStore.canOpenRows(id)),
    action: () => graphStore.toggleArgumentRows(nodeSelection.selected),
  },
  'graph.zoomIn': {
    action: () => graphNavigator.stepZoom(+1),
  },
  'graph.zoomOut': {
    action: () => graphNavigator.stepZoom(-1),
  },
  'graph.navigateUp': {
    available: stackNavigator.hasBreadcrumbsBeyondRoot,
    enabled: stackNavigator.allowNavigationLeft,
    action: () => stackNavigator.exitNode(),
  },
  'component.enterNode': {
    // TODO: Unify with handler in GraphNode.
    action: () => {
      const selectedNode = set.first(nodeSelection.selected)
      // A line of a function frame is part of its host's code: there is no method call to enter.
      if (selectedNode && !graphStore.isFrameBodyNode(selectedNode)) {
        stackNavigator.enterNode(selectedNode)
      }
    },
  },
  'graph.startProfiling': { action: () => void projectStore.lsRpcConnection.profilingStart(true) },
  'graph.stopProfiling': { action: () => void projectStore.lsRpcConnection.profilingStop() },
  'graph.openComponentBrowser': {
    enabled: () => graphNavigator.sceneMousePos != null && !componentBrowserOpened.value,
    // From the selected node, in its block; with nothing selected at the pointer, in the function
    // frame the pointer is in.
    action: () =>
      createWithComponentBrowser(
        fromSelection() ?? {
          placement: { type: 'mouse' },
          target: targetAt(graphNavigator.sceneMousePos ?? undefined),
        },
      ),
  },
  'graph.selectAll': { action: () => nodeSelection.selectAll() },
  'graph.deselectAll': {
    action: () => {
      nodeSelection.deselectAll()
      clearFocus()
      module.value.undoManager.undoStackBoundary()
    },
  },
  'graph.toggleVisualization': {
    action: () => {
      // TODO: Merge with component action
      const selected = nodeSelection.selected
      const allVisible = iter.every(
        selected,
        (id) => graphStore.db.nodeIdToNode.get(id)?.vis?.visible === true,
      )
      graphStore.setNodesVisualization(
        Array.from(selected, (id) => [id, { visible: !allVisible }] as const),
      )
    },
  },
  'graph.pasteNode': { action: createNodesFromClipboard },
  'graph.deleteSelectedEdge': {
    enabled: () =>
      nodeSelection.selectedEdge != null &&
      graphStore.db.connectionExists(nodeSelection.selectedEdge),
    action: () => {
      if (!nodeSelection.selectedEdge) return
      graphStore.updatePortValue(nodeSelection.selectedEdge.target, undefined)
    },
  },
  ...selectionActionHandlers(
    selectedNodes,
    () => detachInfo.value.ok && detachInfo.value.value.length > 0,
    isProjectPanelFocused,
    {
      collapseNodes,
      copyNodesToClipboard,
      ...createSelectionAlignmentHandlers(graphStore),
      deleteNodes: (nodes) => {
        explainUndeletable(nodes)
        return graphStore.deleteNodes(nodes.map(nodeId))
      },
      deleteAndConnectAround: async (nodes) => {
        if (!detachInfo.value.ok) return detachInfo.value
        explainUndeletable(nodes)
        const result = await graphStore.connectAroundAndDelete(
          nodes.map(nodeId),
          detachInfo.value.value,
        )
        if (!result.ok) {
          toasts.userActionFailed.show(
            'Errors occurred while connecting around removed components.',
          )
        }
        return result
      },
    },
  ),
})

const isActive = ref(true)
onActivated(() => (isActive.value = true))
onDeactivated(() => (isActive.value = false))

// === Engine logs ===

// Owned here, not by the Logs tab, so that the tab's badge counts while it is hidden.
const engineLogs = useEngineLogStream({
  project: () => assetId.value,
  active: isActive,
})
const logsVisible = computed(() => showCodeEditor.value && dockTab.value === 'logs')
markSeenWhile(logsVisible, engineLogs)

useGraphPaletteActions(actionHandlers, isActive)

const { globalEventRegistry } = useGlobalEventRegistry()
useEventConditional(globalEventRegistry, 'keydown', isActive, (e) => {
  return graphBindingsHandler(e) || graphNavigator.keyboardEvents.keydown(e)
})

const { handleClick } = useDoubleClick(
  (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return false
    clearFocus()
    nodeSelection.selectedEdge = undefined
  },
  (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return false
    stackNavigator.exitNode()
  },
)

function handleBackgroundContextMenu(event: MouseEvent) {
  if (event.target !== event.currentTarget) return
  nodeSelection.deselectAll()
}

// === Keyboard/Mouse bindings ===

/**
 * The save shortcuts say why nothing happens (nothing to save, status not read) rather than do
 * nothing, so they ignore `enabled`, which only dims the buttons; see
 * `localVersioning.saveFromShortcut`. They act wherever the focus is in the project view, except
 * in a side panel about something else (`saveShortcutInScope`). The value is whether the shortcut
 * asks for a comment.
 */
const SAVE_SHORTCUTS: Partial<Record<keyof typeof graphBindings.bindings, boolean>> = {
  'graph.saveVersion': false,
  'graph.saveVersionWithComment': true,
}

/** The Delete key with only input nodes selected, so that its action is disabled. */
function explainRefusedDelete() {
  // A selected edge is deleted instead.
  if (toValue(actionHandlers['graph.deleteSelectedEdge'].enabled)) return
  if (isProjectPanelFocused()) explainUndeletable(selectedNodes())
}

const graphBindingsHandler = graphBindings.handler(
  objects.mapEntries(graphBindings.bindings, (actionName) => {
    const actionDef = actionHandlers[actionName]
    const withComment = SAVE_SHORTCUTS[actionName]
    if (withComment != null) {
      return (event: KeyboardEvent) => {
        const target = event.composedPath()[0] ?? event.target
        if (!saveShortcutInScope(target, assetId.value, rightPanel.focusedProject)) return false
        return localVersioning.saveFromShortcut(assetId.value, withComment)
      }
    }
    return () => {
      if (toValue(actionDef.enabled) === false) {
        if (actionName === 'components.deleteSelected') explainRefusedDelete()
        return false
      }
      void actionDef.action()
    }
  }),
)

// === Documentation Editor ===

const overrideDisplayedDocs = ref<SuggestionId>()
const docsForSelection = computed(() => {
  const selected = nodeSelection.tryGetSingleSelectedNode()
  if (!selected.ok) return Err('Select a single component to display help')
  const suggestionId = graphStore.db.nodeMainSuggestionId.lookup(selected.value)
  if (suggestionId == null) return Err('No documentation available for selected component')
  return Ok(suggestionId)
})
const displayedDocs = computed(() =>
  overrideDisplayedDocs.value ? Ok(overrideDisplayedDocs.value) : docsForSelection.value,
)

watchEffect(() => {
  rightPanel.setContext(
    { type: 'project', id: assetId.value },
    {
      item: assetId.value,
      openedProject: projectInfo.value,
      help: { item: displayedDocs.value },
    },
  )
})

function toggleRightDockHelpPanel() {
  rightPanel.setTab('help')
}

// === Component Browser ===

const { componentBrowserOpened } = provideGraphEditorState({
  componentBrowserOpened: ref(false),
})
const componentBrowserNodePosition = ref<Vec2>(Vec2.Zero)
const componentBrowserUsage = ref<Usage>({ type: 'newNode' })
/** Where the node being created in the component browser will be written: decided as it opens. */
const componentBrowserTarget = ref<CreationTarget>(METHOD_TARGET)

function openComponentBrowser(usage: Usage, position: Vec2) {
  componentBrowserUsage.value = usage
  componentBrowserNodePosition.value = position
  componentBrowserOpened.value = true
}

/**
 * Disconnect the edge whose end was lifted to open the component browser (`handleEdgeDrop`), when
 * the browser ends without creating a node from it: the drop let go of the connection, as it
 * always did. A node that is created disconnects it in its own edit instead
 * (`commitComponentBrowser`). Either way only an edge that is still the connection it was at the
 * drop is disconnected (`graphStore.liftedEdgeStands`): a port given another value since keeps it.
 */
function disconnectLiftedEdge() {
  const lifted = graphStore.takeLiftedEdge()
  if (lifted == null || !graphStore.liftedEdgeStands(lifted)) return
  module.value.edit((edit) => {
    graphStore.disconnectLiftedEdgeIn(lifted, edit)
    return Ok()
  })
}

function hideComponentBrowser() {
  disconnectLiftedEdge()
  graphStore.editedNodeInfo = undefined
  componentBrowserOpened.value = false
  componentBrowserTarget.value = METHOD_TARGET
  restoredComponentBrowserInput.value = undefined
  overrideDisplayedDocs.value = undefined
}

function editWithComponentBrowser(node: NodeId, cursorPos: number) {
  // Editing a node ends a browser that was creating one.
  disconnectLiftedEdge()
  openComponentBrowser(
    { type: 'editNode', node, cursorPos },
    graphStore.db.nodeIdToNode.get(node)?.position ?? Vec2.Zero,
  )
}

/**
 * Open the component browser for a new node. Where the node will be written (`options.target`: the
 * method, or a function frame's lambda) is decided here, once, and kept until the browser closes:
 * the browser is placed among the nodes of that block, names what is in scope there, and what it
 * commits is written there.
 */
function createWithComponentBrowser(options: NewNodeOptions) {
  const target = options.target ?? METHOD_TARGET
  // A browser opened while another is open ends that one.
  disconnectLiftedEdge()
  if (options.liftedEdge != null) graphStore.liftEdge(options.liftedEdge)
  componentBrowserTarget.value = target
  // A source with no name yet (the line a function frame returns) is given one when the node is
  // created: the browser writes the new node's code with that name.
  const sourceName = target.insertion?.kind === 'fromResult' ? target.insertion.binding : undefined
  openComponentBrowser(
    { type: 'newNode', sourcePort: options.sourcePort, sourceName, block: target.block },
    placeNode(options.placement, target.block),
  )
}

function commitComponentBrowser(
  content: string,
  requiredImports: RequiredImport[],
  type: Typename | undefined,
) {
  if (graphStore.editedNodeInfo) {
    // We finish editing a node.
    graphStore.setNodeContent(graphStore.editedNodeInfo.id, content, requiredImports)
  } else if (content != '') {
    // We finish creating a new node. An edge whose end was lifted to open the browser is
    // disconnected in the edit that creates the node: both are one undo step, and a creation that
    // is refused changes nothing, the connection included.
    const lifted = graphStore.takeLiftedEdge()
    scheduleCreateNode(
      {
        placement: { type: 'fixed', position: componentBrowserNodePosition.value },
        expression: content,
        type,
        requiredImports,
      },
      componentBrowserTarget.value,
      // Not when the port was given another value since the drop: the node is created all the same.
      lifted != null ? (edit) => void graphStore.disconnectLiftedEdgeIn(lifted, edit) : undefined,
    )
  }
  hideComponentBrowser()
}

// Watch the `editedNode` in the graph store and synchronize component browser display with it.
watch(
  () => graphStore.editedNodeInfo,
  (editedInfo) => {
    if (editedInfo) {
      editWithComponentBrowser(editedInfo.id, editedInfo.initialCursorPos)
    } else {
      hideComponentBrowser()
    }
  },
)

const root = useTemplateRef<HTMLElement>('root')

// === Session replacement ===

// When the project's ydoc server session is replaced, its stores are made again and this view with
// them (`reconnectProject` in `$/providers/openedProjects`). The view's own state is captured as
// the old stores go, and put back when the new view mounts (`viewCarryOver.ts`).

const openedProjects = useOpenedProjects()
const componentBrowser = useTemplateRef('componentBrowser')
const restoredComponentBrowserInput = ref<CarriedComponentBrowserInput>()

function captureView(): ViewCarryOver {
  const usage = componentBrowserUsage.value
  const input = componentBrowserOpened.value ? componentBrowser.value?.captureInput() : undefined
  const position = componentBrowserNodePosition.value
  return {
    selection: [...nodeSelection.selected],
    dockOpen: showCodeEditor.value,
    componentBrowser:
      input != null ?
        {
          usage:
            usage.type === 'editNode' ?
              { type: 'editNode', node: usage.node }
            : {
                type: 'newNode',
                target: carryCreationTarget(componentBrowserTarget.value, graphStore.db),
              },
          position: { x: position.x, y: position.y },
          input,
        }
      : undefined,
  }
}

function restoreView(carried: ViewCarryOver) {
  showCodeEditor.value = carried.dockOpen
  nodeSelection.setSelection(new Set(carried.selection))
  const browser = carried.componentBrowser
  if (browser == null) return
  if (browser.usage.type === 'editNode') {
    // A node that is gone with the session's changes has nothing to edit.
    if (!graphStore.db.nodeIdToNode.has(browser.usage.node)) return
    restoredComponentBrowserInput.value = browser.input
    graphStore.editedNodeInfo = { id: browser.usage.node, initialCursorPos: 0 }
  } else {
    // The node is written where it was being written, and made from what it was being made
    // from: in the function frame the browser was opened in, from the port it was opened from. A
    // frame that is gone, closed or holds another function with the session's changes has no place
    // for it, and a source that is gone leaves the draft reading nothing: the draft is dropped
    // (and the user told) rather than written into the method, or made from something else.
    const target = restoreCreationTarget(browser.usage.target, graphStore.db)
    if (target == null) {
      toasts.userActionFailed.show(
        'The component being added was dropped: the function it was written in, or the value it was made from, changed while the connection was restarted.',
      )
      return
    }
    restoredComponentBrowserInput.value = browser.input
    componentBrowserTarget.value = target
    const sourceName =
      target.insertion?.kind === 'fromResult' ? target.insertion.binding : undefined
    // With its port, the browser draws its edge from the source and is filtered by its type again.
    openComponentBrowser(
      { type: 'newNode', sourcePort: restoredSourcePort(target), sourceName, block: target.block },
      new Vec2(browser.position.x, browser.position.y),
    )
  }
}

onScopeDispose(openedProjects.registerViewCarryOver(assetId.value, captureView))
onMounted(() => {
  const carried = openedProjects.takeViewCarryOver(assetId.value)
  if (carried != null) restoreView(carried)
})

// === Node Creation ===

interface NewNodeOptions {
  placement: PlacementStrategy
  sourcePort?: Ast.AstId | undefined
  /** Where the node is written; the method when not given. */
  target?: CreationTarget | undefined
  /**
   * The connected edge whose end was dropped to ask for the node: it is disconnected when the
   * browser is done (see `GraphStore.liftedEdge`).
   */
  liftedEdge?: ConnectedEdge | undefined
}

function fromSelection(): NewNodeOptions | undefined {
  if (graphStore.editedNodeInfo != null) return undefined
  const firstSelectedNode = set.first(nodeSelection.selected)
  if (firstSelectedNode == null) return undefined
  const sourcePort = graphStore.db.getNodeFirstOutputPort(firstSelectedNode)
  return {
    placement: { type: 'source', node: firstSelectedNode },
    sourcePort,
    target: targetFrom(sourcePort, firstSelectedNode),
  }
}

function clearFocus() {
  if (
    document.activeElement instanceof HTMLElement ||
    document.activeElement instanceof SVGElement
  ) {
    document.activeElement.blur()
  }
}

function createNodesFromSource(sourceNode: NodeId, options: NodeCreationOptions[]) {
  const sourcePort = graphStore.db.getNodeFirstOutputPort(sourceNode)
  if (sourcePort == null) return
  // The new nodes are written in the source's block: a line of a function frame's names mean
  // nothing outside its function.
  const target = targetFrom(sourcePort, sourceNode)
  // A source with no name yet (the line a function frame returns) is used by the name it is given
  // as the nodes are created; its expression is not copied into them.
  const newName = target.insertion?.kind === 'fromResult' ? target.insertion.binding : undefined
  const sourcePortAst =
    newName != null ? Ast.parseExpression(newName) : module.value.ast?.get(sourcePort)
  assert(sourcePortAst?.isExpression() === true)
  const [toCommit, toEdit] = partition(options, (opts) => opts.commit)
  const expressions = toCommit.map((options: NodeCreationOptions) =>
    options.content!.instantiateCopied([sourcePortAst]).code(),
  )
  // A chain of calls becomes a component for each, one below another.
  const split = splitChains(expressions, sourcePortAst.code())
  if (split) {
    const step = DEFAULT_NODE_SIZE.add(new Vec2(theme.node.horizontal_gap, theme.node.vertical_gap))
    const columns = Math.max(...split.map((node) => node.column)) + 1
    const rows = Math.max(...split.map((node) => node.depth)) + 1
    const size = new Vec2(columns * step.x, rows * step.y)
    const origin = toCommit[0]?.position ?? placeGroup(sourceNode, size, target.block)
    createNodes(
      split.map(({ expression, placeholder, column, depth, end }) => ({
        placement: {
          type: 'fixed',
          position: origin.add(new Vec2(column * step.x, depth * step.y)),
        },
        expression,
        placeholder,
        select: end,
      })),
      undefined,
      target,
    )
  } else {
    createNodes(
      toCommit.map((options: NodeCreationOptions, index) => ({
        placement:
          options.position ?
            { type: 'fixed', position: options.position }
          : { type: 'source', node: sourceNode },
        expression: expressions[index]!,
      })),
      undefined,
      target,
    )
  }
  if (toEdit.length) {
    const placement: PlacementStrategy =
      toEdit[0]?.position ?
        { type: 'fixed', position: toEdit[0].position }
      : { type: 'source', node: sourceNode }
    createWithComponentBrowser({ placement, sourcePort, target })
  }
}

function createNodeFromPort(id: Ast.AstId) {
  // The node the port is of: by its pattern, or, for a node with no name (the line a function
  // frame returns, whose port is its expression), by its expression.
  const srcNode = graphStore.getSourceNodeId(id)
  if (srcNode == null) {
    console.error('Impossible happened: Double click on port not belonging to any node: ', id)
    return
  }
  createWithComponentBrowser({
    placement: { type: 'source', node: srcNode },
    sourcePort: id,
    target: targetFrom(id, srcNode),
  })
}

function handleEdgeDrop(source: Ast.AstId, position: Vec2, lifted?: PortId) {
  // A value of a function frame (a line's, a parameter's) dropped outside its frame makes no node
  // (`GraphEdges` asks the same before it lets go of the edge that was dragged there).
  if (!graphStore.canCreateFrom(source, position)) return
  const target = targetFrom(source)
  createWithComponentBrowser({
    placement: { type: 'fixed', position },
    sourcePort: source,
    target,
    liftedEdge: lifted != null ? { source, target: lifted } : undefined,
  })
}

// === Node Collapsing ===
const renameSchedule = provideRenameSchedule()

function collapseDeps(): CollapseDeps {
  return {
    module: module.value,
    graphStore,
    placeCollapsedNode: collapsedNodePlacement,
    // Below the moved nodes, with no other obstacles: what the action has always done (it
    // passed one generator as both, and the obstacles' copy came out empty).
    placeOutputNode: (movedNodeRects) =>
      usePlacement([], graphNavigator.viewport).place(movedNodeRects),
  }
}

function collapseNodes(nodes: Node[]) {
  // The lines of a function frame are part of their host's code: they are not collapsed.
  if (nodes.some((node) => node.frameHost != null)) return
  const selected = nodes.filter(({ type }) => type === 'component').map(nodeId)
  if (selected.length == 0) return
  try {
    const collapsed = collapseNodesIntoFunction(collapseDeps(), selected)
    if (!collapsed.ok) {
      toasts.userActionFailed.show(
        `Unable to create User Defined Component: ${collapsed.error.payload}.`,
      )
      return
    }
    if (graphStore.currentMethod.pointer.ok) {
      const currentPointer = graphStore.currentMethod.pointer.value
      renameSchedule?.scheduleFunctionRename({ ...currentPointer, name: collapsed.value.name })
    }
  } catch (err) {
    console.error('Error while creating User Defined Component, this is not normal.', err)
  }
}

// === Drag and drop ===

/**
 * A dropped file becomes `Data.read '<name>'` with `format` on `Auto_Detect`; its node also needs
 * the import of the library whose format reads it (#489), added in the node's own edit so that one
 * undo removes both. The format options' patterns come from the engine, which is asked in the
 * context of an existing node (or the current method): the new node has none yet. Any failure
 * means no import: the node is created as before.
 */
/** How long a dropped file's node waits for the engine to name the format options. */
const FORMAT_QUERY_TIMEOUT_MS = 1000

async function uploadedFormatImports(result: UploadResult): Promise<RequiredImport[] | undefined> {
  if (result.source !== 'FileSystemRoot') return undefined
  try {
    // The options a node in the graph has loaded are used as they are. Otherwise the engine is
    // asked in the method body's context, for at most `FORMAT_QUERY_TIMEOUT_MS`: the node's
    // creation waits for the answer, so that one undo removes the node and its import.
    const context =
      graphStore.currentMethod.ast.ok ?
        graphStore.currentMethod.ast.value.body?.externalId
      : undefined
    const formatType = await formatTypeForDrop(
      fileNameOf(result.name),
      projectStore.id,
      async () => {
        if (context == null) return undefined
        const answer = await projectStore.queuedExecuteExpression(
          context,
          DATA_READ_FORMAT_WIDGET_QUERY,
          FORMAT_QUERY_TIMEOUT_MS,
        )
        return answer?.ok ? answer.value : undefined
      },
    )
    if (formatType == null) return undefined
    return requiredImportsForTypeName(
      suggestionDb.entries,
      projectNames,
      suggestionDb.libraryPublicTypes,
      formatType,
    )
  } catch (error) {
    console.info('Could not find the format library of a dropped file', error)
    return undefined
  }
}

async function handleFileDrop(event: DragEvent) {
  // A vertical gap between created nodes when multiple files were dropped together.
  const MULTIPLE_FILES_GAP = 50

  if (!event.dataTransfer?.items) return
  ;[...event.dataTransfer.items].forEach(async (item, index) => {
    if (item.kind === 'file') {
      if (!graphStore.currentMethod.ast.ok) return
      const file = item.getAsFile()
      if (!file) return
      const clientPos = new Vec2(event.clientX, event.clientY)
      const offset = new Vec2(0, index * -MULTIPLE_FILES_GAP)
      const pos = graphNavigator.clientToScenePos(clientPos).add(offset)
      const uploader = Uploader.Create(
        projectStore,
        file,
        pos,
        projectStore.isOnLocalBackend,
        event.shiftKey,
        graphStore.currentMethod.ast.value.externalId,
      )
      const uploadResult = await uploader.upload()
      if (uploadResult.ok) {
        scheduleCreateNode({
          placement: { type: 'mouseEvent', position: pos },
          expression: uploadedExpression(uploadResult.value),
          requiredImports: await uploadedFormatImports(uploadResult.value),
        })
      } else {
        uploadResult.error.log(`Uploading file failed`)
      }
    }
  })
}

// === Color Picker ===

const { getNodeColor } = provideNodeColors(graphStore, (variable) =>
  viewportElem.value ? getComputedStyle(viewportElem.value).getPropertyValue(variable) : '',
)

// === Node Appearance Cache ===

useNodeAppearanceCache(graphStore, getNodeColor, () => suggestionDb.loaded)

const contextMenuActions: DisplayableActionName[] = [
  'graph.navigateUp',
  'graph.renameProject',
  'graph.refreshExecution',
  'graph.recomputeAll',
  'graph.undo',
  'graph.redo',
  'graph.addComponent',
  'graph.fitAll',
  'components.tidyUp',
  'graph.pasteNode',
  'graph.toggleCodeEditor',
  'graph.toggleLogs',
  'graph.toggleDocumentationEditor',
]
</script>

<template>
  <div
    ref="root"
    class="GraphEditor vertical"
    :class="{ draggingEdge: graphStore.mouseEditedEdge != null }"
    @dragover.prevent
    @drop.prevent="handleFileDrop($event)"
  >
    <PopoverRootProvider class="viewportPanel">
      <ContextMenuTrigger
        ref="viewportNode"
        class="viewport"
        :actions="contextMenuActions"
        @click="handleClick"
        @contextmenu.capture="handleBackgroundContextMenu"
      >
        <GraphMissingView v-if="graphMissing" />
        <template v-else>
          <!-- A parameter's button asks for a node as an edge dropped from its chip at the button. -->
          <GraphFrames @createNodeFromParameter="handleEdgeDrop" />
          <GraphNodes
            @enterNode="(id) => stackNavigator.enterNode(id)"
            @createNodes="createNodesFromSource"
            @popOut="popOutOf"
            @toggleDocPanel="toggleRightDockHelpPanel"
            @contextmenu.stop.prevent
          />
          <GraphEdges
            :navigator="graphNavigator"
            @createNodeFromEdge="handleEdgeDrop"
            @createNodeFromPort="createNodeFromPort"
          />
          <ComponentBrowser
            v-if="componentBrowserOpened"
            ref="componentBrowser"
            :navigator="graphNavigator"
            :nodePosition="componentBrowserNodePosition"
            :usage="componentBrowserUsage"
            :graphEditorRoot="root"
            :restoredInput="restoredComponentBrowserInput"
            @accepted="commitComponentBrowser"
            @canceled="hideComponentBrowser"
            @selectedSuggestionId="overrideDisplayedDocs = $event"
          />
        </template>
        <TopBar
          v-model:projectNameEdited="projectNameEdited"
          :zoomLevel="100.0 * graphNavigator.targetScale"
          :menuActions="contextMenuActions"
          @contextmenu.stop.prevent
        />
        <SceneScroller :navigator="graphNavigator" :scrollableArea="scrollBounds" />
        <GraphMouse />
      </ContextMenuTrigger>
    </PopoverRootProvider>
    <PopoverRootProvider>
      <BottomPanel
        v-model:show="showCodeEditor"
        v-model:tab="dockTab"
        :logsBadge="logsVisible ? 0 : engineLogs.state.unseenErrors"
        class="bottomPanel"
      >
        <template #code><CodeEditor /></template>
        <template #logs>
          <EngineLogPanel :key="assetId" :stream="engineLogs" :projectId="assetId" />
        </template>
      </BottomPanel>
    </PopoverRootProvider>
  </div>
</template>

<style scoped>
.GraphEditor {
  width: 100%;
  height: 100%;
  contain: layout;
  user-select: none;
  /* Prevent touchpad back gesture, which can be triggered while panning. */
  overscroll-behavior-x: none;
}

.vertical {
  display: flex;
  flex-direction: column;
  & :deep(.bottomPanel) {
    flex: none;
  }
  & .viewportPanel {
    flex: auto;
    min-height: 0;
  }
}

.viewport.viewport {
  position: relative; /* Needed for safari when using contain: layout */
  display: block;
  contain: layout;
  overflow: clip;
  touch-action: none;
  width: 100%;
  height: 100%;
  --node-color-no-type: #596b81;
  --output-node-color: #006b8a;
}
</style>

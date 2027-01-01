<script lang="ts">
export const EDGE_ARROW_MARKER_ID = 'edge-arrow'
/** The arrow head, three quarters of the size: the stub on a function frame's parameter chip. */
export const EDGE_ARROW_SMALL_MARKER_ID = 'edge-arrow-small'
export const EDGE_ARROW_PATH =
  'M10.9635 1.5547 L6.83205 7.75193 C6.43623 8.34566 5.56377 8.34566 5.16795 7.75192 L1.03647 1.5547 C0.593431 0.890146 1.06982 0 1.86852 0 L10.1315 0 C10.9302 0 11.4066 0.890147 10.9635 1.5547 Z'
</script>
<script setup lang="ts">
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph'
import { requiredImports } from '$/providers/openedProjects/module/imports'
import GraphEdge from '@/components/GraphEditor/GraphEdge.vue'
import GraphNodeOutputPorts from '@/components/GraphEditor/GraphNodeOutputPorts.vue'
import { useEventConditional } from '@/composables/events'
import type { GraphNavigator } from '@/providers/graphNavigator'
import { useGraphSelection } from '@/providers/graphSelection'
import { injectInteractionHandler, type Interaction } from '@/providers/interactionHandler'
import type { PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'
import { isAstId, type AstId } from '@/util/ast/abstract'
import { Vec2 } from '@/util/data/vec2'
import { ProjectPath } from '@/util/projectPath'
import { useToast } from '@/util/toast'
import { Err, Ok, unwrapOr, unwrapOrWithLog } from 'enso-common/src/utilities/data/result'
import { computed, onScopeDispose, watch } from 'vue'
import ContextMenuTrigger from '../ContextMenuTrigger.vue'

const { projectNames: projectNames, module, graph, suggestionDb } = useCurrentProject()
const selection = useGraphSelection(true)
const interaction = injectInteractionHandler()
const connectionToast = useToast.error()

const props = defineProps<{
  navigator: GraphNavigator
}>()

const emit = defineEmits<{
  /** `lifted`: the port the dropped end was lifted off, still connected (the listener's to disconnect). */
  createNodeFromEdge: [source: AstId, position: Vec2, lifted: PortId | undefined]
  createNodeFromPort: [portId: AstId]
}>()

const MIN_DRAG_MOVE = 10

const editingEdge: Interaction = {
  cancel: () => (graph.value.mouseEditedEdge = undefined),
  end: () => (graph.value.mouseEditedEdge = undefined),
  pointerdown: (e: PointerEvent) => {
    if (pressedAgainOnPort(e) || edgeInteractionClick()) {
      e.preventDefault()
      e.stopPropagation()
    }
  },
}

/**
 * A second press where the edge was started from a node's output port: a double click on the port
 * (this interaction takes the second press before the port sees it), or two clicks too far apart
 * to count as one. It asks for a node made from the port, placed as one made with Enter or the
 * port's "add component" button is (below its source, clear of the other nodes; in a function
 * frame, down the column of its lines). It is no drop of the edge at the pointer: that would put
 * the node on the port it was dragged from, over whatever stands below.
 *
 * The press must hit the port: the place of the scene the first press was at, not the place of the
 * screen. After the graph is panned or zoomed, the port is elsewhere on the screen, and a press
 * where it was is a drop of the edge like any other. (The port itself cannot be asked: its hover
 * area is hidden while an edge is dragged.)
 */
function pressedAgainOnPort(e: PointerEvent): boolean {
  const edge = graph.value.mouseEditedEdge
  if (edge?.createdFrom !== 'port' || edge.source == null || edge.target != null) return false
  if (edge.startScenePosition == null) return false
  const pressed = props.navigator.clientToScenePos(new Vec2(e.clientX, e.clientY))
  const moved = pressed.sub(edge.startScenePosition).scale(props.navigator.scale)
  if (moved.lengthSquared() >= MIN_DRAG_MOVE ** 2) return false
  // A function frame's parameter is no node's port: the edge from its chip is dropped as any.
  if (graph.value.getSourceNodeId(edge.source) == null) return false
  graph.value.mouseEditedEdge = undefined
  emit('createNodeFromPort', edge.source)
  return true
}

function startEdgeFromPort(event: PointerEvent, portId: AstId) {
  const pressed = props.navigator.clientToScenePos(new Vec2(event.clientX, event.clientY))
  graph.value.createEdgeFromOutput(portId, event, pressed)
}

useEventConditional(
  window,
  'pointerup',
  () => interaction.getCurrent() === editingEdge,
  (e: PointerEvent) => {
    const editedEdge = graph.value.mouseEditedEdge
    if (editedEdge == null) return
    const delta = new Vec2(e.screenX, e.screenY).sub(
      new Vec2(editedEdge.startPosition.x, editedEdge.startPosition.y),
    )
    if (delta.lengthSquared() >= MIN_DRAG_MOVE ** 2) {
      if (edgeInteractionClick()) e.stopPropagation()
    } else if (editedEdge.createdFrom === 'newNodeButton' && editedEdge.source != null) {
      // The distance of a drag is not important when dragging from the new node button.
      // The button will not initiate editedEdge if the drag is too short.
      createNewNodeFromPort(editedEdge.source)
    }
  },
  { capture: true },
)

function edgeInteractionClick() {
  if (graph.value.mouseEditedEdge == null) return false
  let source: AstId | undefined
  let sourceNode: NodeId | undefined
  if (graph.value.mouseEditedEdge.source) {
    source = graph.value.mouseEditedEdge.source
    sourceNode = graph.value.db.getPatternExpressionNodeId(source)
  } else if (selection?.hoveredNode) {
    sourceNode = selection.hoveredNode
    source = graph.value.db.getNodeFirstOutputPort(sourceNode)
  }
  const target = graph.value.mouseEditedEdge.target ?? selection?.hoveredPort
  const targetNode = target && graph.value.getPortNodeId(target)
  // A value that cannot be used where it is dropped (see `GraphStore.canConnect`: a value of a
  // function frame's body outside it or in another frame, a host's value in its own frame, a value
  // whose name means another binding there) changes nothing, dropped on a port that refuses it or
  // anywhere else on a node that cannot take it. Such a drop is never one on the empty graph: it
  // ends the drag, and an edge whose end was being moved keeps its connection.
  const refused = graph.value.mouseEditedEdge.target == null ? selection?.refusedPort : undefined
  const droppedOn = targetNode ?? selection?.hoveredNode
  if (
    source != null &&
    (refused != null || (droppedOn != null && !graph.value.canConnect(source, droppedOn, target)))
  ) {
    graph.value.mouseEditedEdge = undefined
    return true
  }
  // A source that is no node's (a function frame's parameter) has no node to differ from the
  // target's: dropped on no port, it is a drop on empty space like any other.
  if (source != null && (sourceNode != targetNode || target == null)) {
    if (target == null) {
      const position = props.navigator.sceneMousePos ?? Vec2.Zero
      // A drop where no node can be made from the value (a value of a function frame, outside its
      // frame) changes nothing: the edge whose end was dragged there keeps its connection, as it
      // does over a port that refuses the value. Where one can be made, the edge is not
      // disconnected here either: that is part of creating the node (a creation may be refused
      // when the browser is done), and the listener's to do.
      if (graph.value.canCreateFrom(source, position))
        emit(
          'createNodeFromEdge',
          source,
          position,
          graph.value.mouseEditedEdge?.disconnectedEdgeTarget,
        )
    } else {
      createEdge(source, target)
    }
  } else if (source == null && target != null) {
    disconnectEdge(target)
  }
  graph.value.mouseEditedEdge = undefined
  return true
}

interaction.setWhen(() => graph.value.mouseEditedEdge != null, editingEdge)

// The row under a dragged edge counts as connected: its lane is there before the drop.
watch(
  () => {
    const edge = graph.value.mouseEditedEdge
    return edge?.source != null && edge.target == null ? selection?.hoveredPort : undefined
  },
  (port) => (graph.value.draggedOverPort = port),
)
onScopeDispose(() => (graph.value.draggedOverPort = undefined))

async function disconnectEdge(target: PortId) {
  const result = await module.value.edit(async (edit) => {
    const updateResult = await graph.value.updatePortValue(target, undefined, edit, false)
    if (!updateResult.ok) {
      if (isAstId(target)) {
        console.warn(`Failed to disconnect edge from port ${target}, falling back to direct edit.`)
        edit.replaceValue(target, Ast.Wildcard.new(edit))
        return Ok()
      }
    }
    return updateResult
  })
  if (!result.ok) result.error.log(`Failed to disconnect edge from port ${target}`)
}

async function createEdge(source: AstId, target: PortId) {
  const graph_ = graph.value
  const ident = graph_.db.getOutputPortIdentifier(source)
  if (ident == null) return

  const sourceNode = graph_.getSourceNodeId(source)
  const targetNode = graph_.getPortNodeId(target)
  // A function frame's parameter is no node: it is defined before every line of the body, so
  // nothing is reordered for it.
  const isParameter = graph_.frameInputHosts.has(source)
  if ((sourceNode == null && !isParameter) || targetNode == null) {
    return console.error(`Failed to connect edge, source or target node not found.`)
  }
  // Also the direct edit below: a value is never connected where it is not in scope.
  if (!graph.value.canConnect(source, targetNode, target)) return

  const result = await module.value.edit(async (edit) => {
    const reorderResult =
      sourceNode != null ? graph_.ensureCorrectNodeOrder(edit, sourceNode, targetNode) : false
    const refusal =
      reorderResult === 'circular' ? 'Could not connect due to circular dependency'
      : reorderResult === 'rebinds' ?
        'Could not connect: the lines it needs moved would read a different value of a name'
      : reorderResult === 'changesResult' ?
        'Could not connect: the lines it needs moved would change what the function returns'
      : undefined
    if (refusal != null) {
      // No order of the lines makes this edge without changing what the code means. Prevent that
      // and display error.
      const err = Err(refusal)
      connectionToast.show(err.error.payload)
      return err
    } else {
      const identAst = Ast.parseExpression(ident, edit)!
      const expectedType = unwrapOr(
        projectNames.value.parseProjectPathRaw(graph_.getPortExpectedType(target) ?? ''),
        undefined,
      )
      const connectionType = graph_.db.getExpressionInfo(sourceNode ?? source)?.typeInfo
      // Check if type cast to the target type is both possible and necessary.
      const findCompatibleType = (
        list: ProjectPath[] | undefined,
        withType: ProjectPath | undefined,
      ) => {
        return list
          ?.flatMap((type) =>
            unwrapOrWithLog(suggestionDb.value.entries.getTypeAndItsParentsEntries(type), []),
          )
          .find((type) => withType?.equals(type.definitionPath))
      }
      const castNeeded = findCompatibleType(connectionType?.visibleTypes, expectedType) == null
      const targetType = castNeeded && findCompatibleType(connectionType?.hiddenTypes, expectedType)
      let portValueToSet = undefined
      if (targetType) {
        if (!Ast.isIdentifier(targetType.name)) {
          console.error(
            'SuggestionDB has a type which is not an identifier:',
            targetType.definitionPath,
          )
        } else {
          portValueToSet = Ast.TypeAnnotated.new(
            edit,
            identAst,
            Ast.Ident.new(edit, targetType.name),
          )
          module.value.addMissingImports(
            edit,
            requiredImports(suggestionDb.value.entries, targetType),
            portValueToSet,
          )
        }
      }
      portValueToSet = portValueToSet ?? identAst

      const updateResult = await graph_.updatePortValue(target, portValueToSet, edit)
      if (!updateResult.ok) {
        if (isAstId(target)) {
          console.warn(`Failed to connect edge to port ${target}, falling back to direct edit.`)
          edit.replaceValue(target, portValueToSet)
          return Ok()
        }
      }
      return updateResult
    }
  })
  if (!result.ok) result.error.log(`Failed to connect edge to port ${target}`)
}

// The edge into each open frame's `return`, from the value its function returns. As a connection
// whose end is being dragged is, it is not drawn while its loose end follows the pointer.
const frameOutputEdges = computed(() =>
  graph.value.frameOutputEdges.filter(
    (edge) => !graph.value.isDisconnected({ source: edge.source, target: edge.port }),
  ),
)

// A host with an open frame has its port on the frame's bottom edge (`GraphNodeOutputPorts` draws
// it there).
const nodeIdsWithOutputPorts = computed(() =>
  [...graph.value.db.nodeOutputPorts.allForward()].map(([id]) => id),
)

function createNewNodeFromPort(id: AstId) {
  const nodeId = graph.value.getOutputPortNodeId(id)
  if (nodeId != null) {
    selection?.setSelection(new Set([nodeId]))
  }
  emit('createNodeFromPort', id)
}
</script>
<template>
  <div>
    <ContextMenuTrigger :actions="['graph.deleteSelectedEdge']">
      <svg :viewBox="props.navigator.viewBox" class="overlay behindNodes">
        <marker
          :id="EDGE_ARROW_MARKER_ID"
          viewBox="0 0 12 9"
          refX="6"
          refY="1"
          markerWidth="12"
          markerHeight="9"
          markerUnits="userSpaceOnUse"
          orient="0"
          fill="context-stroke"
        >
          <path :d="EDGE_ARROW_PATH" />
        </marker>
        <marker
          :id="EDGE_ARROW_SMALL_MARKER_ID"
          viewBox="0 0 12 9"
          refX="6"
          refY="1"
          markerWidth="9"
          markerHeight="6.75"
          markerUnits="userSpaceOnUse"
          orient="0"
          fill="context-stroke"
        >
          <path :d="EDGE_ARROW_PATH" />
        </marker>

        <GraphEdge v-for="edge in graph.connectedEdges" :key="edge.target" :edge="edge" />
        <GraphEdge
          v-for="edge in frameOutputEdges"
          :key="`frame-output:${edge.hostId}`"
          :edge="{ source: edge.source, target: edge.port }"
          :sourceNodeId="edge.sourceNodeId"
          :arrow="false"
          data-testid="frame-return-edge"
        />
        <GraphEdge
          v-if="graph.cbEditedEdge"
          :edge="graph.cbEditedEdge"
          data-testid="browser-edge"
        />
        <GraphEdge
          v-if="graph.outputSuggestedEdge"
          :edge="graph.outputSuggestedEdge"
          animateFromSourceHover
          data-testid="output-suggested-edge"
        />
        <GraphEdge
          v-for="edge in graph.createNodeFromOutputPortButtonEdges"
          :key="edge.source"
          :edge="edge"
          :arrow="false"
          animateFromSourceHover
        />
        <template v-for="id in nodeIdsWithOutputPorts" :key="id">
          <GraphNodeOutputPorts
            v-show="id !== graph.editedNodeInfo?.id"
            :nodeId="id"
            @newNodeClick="(portId) => createNewNodeFromPort(portId)"
            @newNodeDrag="(portId) => graph.createEdgeFromNewButton(portId)"
            @portClick="startEdgeFromPort"
            @portDoubleClick="(_event, portId) => emit('createNodeFromPort', portId)"
          />
        </template>
      </svg>
    </ContextMenuTrigger>
    <svg v-if="graph.mouseEditedEdge" :viewBox="props.navigator.viewBox" class="overlay aboveNodes">
      <GraphEdge data-testid="mouse-edited-edge" :edge="graph.mouseEditedEdge" maskSource />
    </svg>
  </div>
</template>

<style scoped>
.overlay {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.overlay.behindNodes {
  z-index: -1;
}

.overlay.aboveNodes {
  z-index: 20;
}
</style>

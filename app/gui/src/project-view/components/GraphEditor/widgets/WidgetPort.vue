<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { PortViewInstance } from '$/providers/openedProjects/graph'
import {
  Score,
  WidgetInput,
  defineWidget,
  widgetProps,
} from '$/providers/openedProjects/widgetRegistry'
import { cachedGetter, proxyRefs } from '$/utils/reactivity'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import { canPopOut } from '@/components/GraphEditor/popOut/popOut'
import { usePortRect } from '@/composables/portRect'
import { useGraphSelection } from '@/providers/graphSelection'
import { injectKeyboard } from '@/providers/keyboard'
import { injectArgumentRow } from '@/providers/argumentRow'
import { injectListPopup } from '@/providers/listPopup'
import { injectPortInfo, providePortInfo, type PortId } from '@/providers/portInfo'
import { injectWidgetTree } from '@/providers/widgetTree'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { ArgumentInfoKey } from '@/util/callTree'
import { computed, shallowRef, toRef, watchEffect } from 'vue'
import { isUuid } from 'ydoc-shared/yjsModel'

const props = defineProps(widgetProps(widgetDefinition))

const graph = useGraphStore()

const tree = injectWidgetTree()
const selection = useGraphSelection(true)

const hasPersistedConnection = computed(() => graph.isConnectedTarget(portId.value))
const isBeingDraggedAwayFrom = computed(() => graph.isTargetBeingDraggedAwayFrom(portId.value))
const isCurrentEdgeHoverTarget = computed(() => {
  if (graph.mouseEditedEdge == null) return false
  const edgeSourceAtThisNode =
    graph.mouseEditedEdge.source != null &&
    tree.externalId != null &&
    graph.db.getPatternExpressionNodeId(graph.mouseEditedEdge.source) === tree.externalId
  return selection?.hoveredPort === portId.value && !edgeSourceAtThisNode
})
const showConnectedStyle = computed(
  () => hasPersistedConnection.value || isCurrentEdgeHoverTarget.value,
)
const isVisualTarget = computed(
  () =>
    (hasPersistedConnection.value && !isBeingDraggedAwayFrom.value) ||
    isCurrentEdgeHoverTarget.value,
)

const portRoot = shallowRef<HTMLElement>()
// Since the port ID computation has many dependencies but rarely changes its final output, store
// its result in an intermediate ref, and update it only when the value actually changes. That way
// effects depending on the port ID value will not be re-triggered unnecessarily.
const portId = cachedGetter<PortId>(
  () => {
    assert(!isUuid(props.input.portId))
    return props.input.portId
  },
  { flush: 'sync' },
)

// An argument that can be popped out: `GraphNode` routes a drag that starts here to pop out. The
// new node is named after the argument, so an argument the suggestion database does not describe
// is not marked.
const popOut = computed(() => {
  if (isInPopup || !canPopOut(props.input)) return undefined
  const name = props.input[ArgumentInfoKey]?.info?.name
  return name != null ?
      { port: props.input.portId, name, type: props.input.expectedType }
    : undefined
})

const innerWidget = computed(() => {
  return { ...props.input, forcePort: false }
})

providePortInfo(proxyRefs({ portId, hasPersistedConnection, isVisualTarget }))

/** The line of the open node the port is on. */
const argumentRow = injectArgumentRow(true)
const row = toRef(() => argumentRow?.row.value)
/** What is drawn in a list's pop-up takes no edges: the node has the ports. */
const isInPopup = injectListPopup(true) != null

watchEffect(
  (onCleanup) => {
    const externalId = tree.externalId
    if (isInPopup || externalId == null || !graph.db.isNodeId(externalId)) return
    const id = portId.value
    const expectedType = toRef(() => props.input.expectedType)
    const instance = new PortViewInstance(
      portRect,
      expectedType,
      externalId,
      props.updateCallback,
      row,
    )
    graph.addPortInstance(id, instance)
    onCleanup(() => graph.removePortInstance(id, instance))
  },
  { flush: 'post' },
)

const keyboard = injectKeyboard(true)

const enabled = computed(() => {
  const input = props.input.value
  const isConditional = input instanceof Ast.Ast && (tree.conditionalPorts?.has(input.id) ?? false)
  return !isConditional || (keyboard?.mod ?? false)
})

const portRect = usePortRect(portRoot, () => enabled.value)
</script>

<script lang="ts">
export const widgetDefinition = defineWidget(
  WidgetInput.isAstOrPlaceholder,
  {
    priority: 0,
    score: (props, _db) => {
      const portInfo = injectPortInfo(true)
      const value = props.input.value
      // This is a workaround to avoid automatic port around type annotated expressions
      // in argument positions. A port needs to be created with portId override, and it
      // will be handled by `WidgetTypeCastPort`. Without this check, the port will be
      // created with invalid portId because of `ArgumentInfoKey` being set on the input.
      if (value instanceof Ast.TypeAnnotated && value.id === props.input.portId) {
        return Score.Mismatch
      }
      if (portInfo != null && value instanceof Ast.Ast && portInfo.portId === value.id) {
        return Score.Mismatch
      }

      if (
        props.input.forcePort ||
        WidgetInput.isPlaceholder(props.input) ||
        props.input[ArgumentInfoKey] != undefined
      )
        return Score.Perfect

      if (
        props.input.value instanceof Ast.Invalid ||
        props.input.value instanceof Ast.BodyBlock ||
        props.input.value instanceof Ast.Group ||
        props.input.value instanceof Ast.NumericLiteral ||
        props.input.value instanceof Ast.OprApp ||
        props.input.value instanceof Ast.PropertyAccess ||
        props.input.value instanceof Ast.UnaryOprApp ||
        props.input.value instanceof Ast.Wildcard ||
        props.input.value instanceof Ast.TextLiteral
      )
        return Score.Perfect

      return Score.Mismatch
    },
  },
  import.meta.hot,
)
</script>

<template>
  <div
    ref="portRoot"
    class="WidgetPort widgetParent"
    :data-port="isInPopup ? undefined : props.input.portId"
    :data-pop-out-port="popOut?.port"
    :data-pop-out-name="popOut?.name"
    :data-pop-out-type="popOut?.type"
    :class="{
      enabled,
      connected: showConnectedStyle,
      isVisualTarget,
      widgetRounded: showConnectedStyle,
      newToConnect: !hasPersistedConnection && isCurrentEdgeHoverTarget,
      primary: props.nesting < 2,
    }"
  >
    <NodeWidget :input="innerWidget" />
  </div>
</template>

<style scoped>
.WidgetPort {
  position: relative;
  border-radius: var(--node-port-border-radius);
  min-width: var(--node-port-height);
  transition: background-color 0.2s ease;
}

.WidgetPort.connected {
  background: var(--color-widget);
  color: var(--color-node-text);
}

.GraphEditor.draggingEdge .WidgetPort {
  pointer-events: none;
  transition:
    margin 0.2s ease,
    padding 0.2s ease,
    background-color 0.2s ease;

  &::before {
    pointer-events: all;
    content: '';
    position: absolute;
    display: block;
    inset: calc(var(--widget-port-drag-inset) + var(--node-port-nonprimary-drag-shrink))
      var(--widget-token-pad-unit);
  }

  /* Expand hover area for primary ports. */
  &.primary::before {
    inset: var(--widget-port-drag-inset) var(--widget-token-pad-unit);
  }

  &.connected::before {
    left: 0;
    right: 0;
  }
}

/* Feature-flag controlled debug display for hover areas. */
.App.debugHoverAreas .GraphEditor.draggingEdge .WidgetPort::before {
  background: rgba(255, 174, 0, 0.1);
}
.App.debugHoverAreas .GraphEditor.draggingEdge .WidgetPort.enabled::before {
  background: rgba(128, 255, 0, 0.1);
}
</style>
<!-- Not scoped: the elements are other widgets'. -->
<style>
/*
 * The areas of `useGraphHover`: for a port they stand for, or taking no edge. As a port's hover area
 * above, each lies over those of the ports around it and under those of the ports in it.
 */
.GraphEditor.draggingEdge :is([data-port-area], [data-refuses-edges])::before {
  pointer-events: all;
  content: '';
  position: absolute;
  display: block;
  inset: var(--widget-port-drag-inset) 0;
}
.GraphEditor.draggingEdge [data-port-area] {
  position: relative;
}
</style>

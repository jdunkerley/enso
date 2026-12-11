<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { frameSummary } from '$/providers/openedProjects/graph/functionFrame'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  Score,
  WidgetInput,
  defineWidget,
  widgetProps,
} from '$/providers/openedProjects/widgetRegistry'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import SvgIcon from '@/components/SvgIcon.vue'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { computed, inject, provide } from 'vue'

const props = defineProps(widgetProps(widgetDefinition))
const graph = useGraphStore()
const tree = injectWidgetTree()

// The same lambda must not get a second arrow when the closed lambda is drawn again below this
// widget (its input is passed on to the widgets that draw the code, and a pair of parentheses
// around the lambda changes the port the usage tracking goes by).
provide(FRAMED_LAMBDA, () => props.input.value.id)

const hostId = computed(() => (tree.externalId ? asNodeId(tree.externalId) : undefined))
const host = computed(() => (hostId.value ? graph.db.nodeIdToNode.get(hostId.value) : undefined))
const frame = computed(() => (hostId.value ? graph.db.getNodeFrame(hostId.value) : undefined))
const open = computed(() => host.value?.frame?.open ?? false)
const summary = computed(() => (frame.value ? frameSummary(frame.value) : undefined))

function toggle() {
  if (!hostId.value) return
  graph.setNodeFrame(hostId.value, { open: !open.value, call: host.value?.frame?.call ?? 1 })
}
</script>

<script lang="ts">
/** The id of the lambda an ancestor {@link widgetDefinition} widget already shows an arrow for. */
const FRAMED_LAMBDA = Symbol('framedLambda')

/**
 * The lambda of a node's function frame (see `functionFrame.ts`): an arrow that opens the frame
 * below the node, and closes it. Closed, a block lambda shows its parameters and its number of
 * steps, and a one-line lambda its code; open, the frame shows the body, so the node shows only
 * the arrow.
 */
export const widgetDefinition = defineWidget(
  WidgetInput.astMatcher(Ast.OprApp),
  {
    priority: 103,
    score: (props, db) => {
      const tree = injectWidgetTree(true)
      if (!tree?.externalId) return Score.Mismatch
      if (
        inject<(() => unknown) | undefined>(FRAMED_LAMBDA, undefined)?.() === props.input.value.id
      )
        return Score.Mismatch
      const frame = db.getNodeFrame(asNodeId(tree.externalId))
      return frame?.lambda.id === props.input.value.id ? Score.Perfect : Score.Mismatch
    },
  },
  import.meta.hot,
)
</script>

<template>
  <div class="WidgetFunctionFrame widgetParent" :class="{ open }">
    <button
      class="toggle widgetApplyPadding"
      data-testid="frame-toggle"
      :aria-label="open ? 'Close the function' : 'Open the function'"
      :aria-expanded="open"
      @pointerdown.stop
      @click.stop="toggle"
    >
      <SvgIcon name="chevron_right" class="arrow" />
    </button>
    <template v-if="!open">
      <span
        v-if="summary"
        class="summary widgetSingleLine widgetApplyPadding"
        data-testid="frame-summary"
        v-text="summary"
      />
      <NodeWidget v-else :input="props.input" />
    </template>
  </div>
</template>

<style scoped>
.WidgetFunctionFrame {
  display: flex;
  align-items: center;
  border-radius: var(--node-port-border-radius, 12px);
  background: color-mix(in oklab, var(--color-node-primary) 70%, white 30%);
}

.toggle {
  display: flex;
  align-items: center;
  color: inherit;
  padding-right: 0;
  opacity: 0.8;
  &:hover {
    opacity: 1;
  }
}

.arrow {
  transition: transform 0.15s ease;
}

.open .arrow {
  transform: rotate(90deg);
}

.summary {
  white-space: nowrap;
}
</style>

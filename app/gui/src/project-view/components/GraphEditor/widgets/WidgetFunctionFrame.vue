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
import FrameInputChip from '@/components/GraphEditor/FrameInputChip.vue'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import SvgIcon from '@/components/SvgIcon.vue'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { ArgumentInfoKey } from '@/util/callTree'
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
// Open, the function argument reads in the node's row: its name, then the lambda's parameters.
const argumentName = computed(() => props.input[ArgumentInfoKey]?.info?.name)
const inputs = computed(() => frame.value?.inputs ?? [])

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
 * steps, and a one-line lambda its code. Open, the node spans its frame and the argument reads in
 * its row: the argument's name as a quiet label, then the lambda's parameters as chips (the body's
 * inputs); the arrow moves to the row's far right end (`GraphNode.vue`).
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
  <div v-if="open" class="WidgetFunctionFrame widgetParent open">
    <span v-if="argumentName" class="name widgetSingleLine" data-testid="frame-argument-name">
      <span class="widgetApplyPadding">{{ argumentName }}</span>
    </span>
    <span class="chips widgetSingleLine">
      <FrameInputChip
        v-for="(input, index) in inputs"
        :key="index"
        :name="input.name"
        :index="index"
      />
    </span>
  </div>
  <div v-else class="WidgetFunctionFrame widgetParent">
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
    <span
      v-if="summary"
      class="summary widgetSingleLine widgetApplyPadding"
      data-testid="frame-summary"
      v-text="summary"
    />
    <NodeWidget v-else :input="props.input" />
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

/* The name of the argument, as an argument's own name is drawn (`WidgetArgumentName.vue`). */
.name {
  align-self: center;
  padding-bottom: 2px;
  opacity: 0.6;
  font-family: var(--font-sans);
  font-size: 12px;
}

.chips {
  gap: 6px;
  padding: 0 4px;
}

.summary {
  white-space: nowrap;
}
</style>

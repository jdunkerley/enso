<script setup lang="ts">
import { isNodeClick, keepPressUnlessNodeClick } from '@/bindings'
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
import { computed, inject, onBeforeUnmount, provide, useTemplateRef } from 'vue'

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
// Open, the lambda's parameters are chips in the node's row, after the argument's name (drawn by
// the argument-name widget around this one, as for any argument).
const inputs = computed(() => frame.value?.inputs ?? [])
// Where the frame's layout has the chips' port bands: the chips draw them.
const bandTops = computed(() =>
  hostId.value ? graph.openFrames.get(hostId.value)?.layout.inputBandTops : undefined,
)

// The widgets of an argument are redrawn when the call's information arrives, and the old ones stay
// for a moment while they leave (`SizeTransition` in `WidgetApplication`). A leaving copy's own
// parts (the arrow, the parameter chips) are hidden from the moment it leaves, keeping their room, so
// the user never sees a second arrow or set of chips beside the new ones; and they are no longer
// found, reached or clicked.
const root = useTemplateRef<HTMLElement>('root')
onBeforeUnmount(() => {
  for (const element of root.value?.querySelectorAll('[data-testid]') ?? [])
    element.removeAttribute('data-testid')
  for (const part of root.value?.querySelectorAll('.toggle, .chips') ?? [])
    (part as HTMLElement).style.visibility = 'hidden'
  for (const button of root.value?.querySelectorAll('button') ?? []) {
    button.setAttribute('aria-hidden', 'true')
    button.tabIndex = -1
    button.style.pointerEvents = 'none'
  }
})

function toggle() {
  if (!hostId.value) return
  graph.setNodeFrame(hostId.value, { open: !open.value, call: host.value?.frame?.call ?? 1 })
}

function onToggleClick(event: MouseEvent) {
  if (isNodeClick(event)) return
  event.stopPropagation()
  toggle()
}
</script>

<script lang="ts">
/** The id of the lambda an ancestor {@link widgetDefinition} widget already shows an arrow for. */
const FRAMED_LAMBDA = Symbol('framedLambda')

/**
 * The lambda of a node's function frame (see `functionFrame.ts`): an arrow at the right end of the
 * argument that opens the frame below the node, and closes it. Closed, a block lambda shows its
 * parameters and its number of steps, and a one-line lambda its code. Open, the node spans its
 * frame and the lambda's parameters are chips in its row (the body's inputs), after the argument's
 * name, and the arrow, pointing up, follows the chips.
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
  <div v-if="open" ref="root" class="WidgetFunctionFrame widgetParent open">
    <span class="chips widgetSingleLine">
      <FrameInputChip
        v-for="(input, index) in inputs"
        :key="index"
        :name="input.name"
        :index="index"
        :source="input.source.id"
        :bandTop="bandTops?.[index]"
      />
    </span>
    <button
      class="toggle"
      data-testid="frame-toggle"
      aria-label="Close the function"
      aria-expanded="true"
      @pointerdown="keepPressUnlessNodeClick"
      @click="onToggleClick"
    >
      <SvgIcon name="chevron_right" class="arrow up" />
    </button>
  </div>
  <div v-else ref="root" class="WidgetFunctionFrame widgetParent">
    <span
      v-if="summary"
      class="summary widgetSingleLine widgetApplyPadding"
      data-testid="frame-summary"
      v-text="summary"
    />
    <NodeWidget v-else :input="props.input" />
    <button
      class="toggle widgetApplyPadding"
      data-testid="frame-toggle"
      aria-label="Open the function"
      aria-expanded="false"
      @pointerdown="keepPressUnlessNodeClick"
      @click="onToggleClick"
    >
      <SvgIcon name="chevron_right" class="arrow" />
    </button>
  </div>
</template>

<style scoped>
.WidgetFunctionFrame {
  display: flex;
  align-items: center;
  border-radius: var(--node-port-border-radius, 12px);
  background: color-mix(in oklab, var(--color-node-primary) 70%, white 30%);
}

/* Open, the chips stand on the node's row: no pill of their own. */
.WidgetFunctionFrame.open {
  background: none;
}

.toggle {
  display: flex;
  align-items: center;
  color: inherit;
  padding-left: 0;
  opacity: 0.8;
  &:hover {
    opacity: 1;
  }
}

/* Closed, the arrow points right (open the frame); open, it points up (fold it away). */
.arrow.up {
  transform: rotate(-90deg);
}

.chips {
  gap: 6px;
  padding: 0 4px;
}

.summary {
  white-space: nowrap;
}
</style>

<script setup lang="ts">
import { useGraphStore, useProjectStore } from '$/components/WithCurrentProject.vue'
import type { OpenFrame } from '$/providers/openedProjects/graph/frames'
import FrameFailedChip from '@/components/GraphEditor/FrameFailedChip.vue'
import FrameInputChip from '@/components/GraphEditor/FrameInputChip.vue'
import FrameStepper from '@/components/GraphEditor/FrameStepper.vue'
import { computed, onUnmounted, ref, watch, watchEffect } from 'vue'

/**
 * An open function frame, attached to its host node (the node sits on its top edge): its border, the stepper that picks the sampled call,
 * the lambda's parameters as input chips and the output port. The body nodes are ordinary graph
 * nodes, drawn by the node layer on the places this frame's layout gives them.
 */
const props = defineProps<{ openFrame: OpenFrame }>()

const graph = useGraphStore()
const project = useProjectStore()

const layout = computed(() => props.openFrame.layout)
const origin = computed(() => layout.value.rect.pos)
const hostColor = computed(() => graph.db.getNodeColorStyle(props.openFrame.hostId))
const selectedCall = computed(
  () => graph.db.nodeIdToNode.get(props.openFrame.hostId)?.frame?.call ?? 1,
)
const sample = computed(() =>
  project.executionContext.callSamples.get(props.openFrame.frame.lambdaId),
)
const notRun = computed(() => sample.value?.totalCalls === 0)
// The failed count, shown beside the stepper only while there is a stepper. While the answer to a
// step is awaited the last known count stays (dimmed), as the stepper keeps its last total.
const failedCalls = computed(() =>
  project.executionContext.knownFailedCalls(props.openFrame.frame.lambdaId),
)
// An engine without call sampling never answers: there are no calls to step through.
const samplingUnsupported = computed(() => project.executionContext.callSamplingUnsupported)
// The sample is dropped while the answer to a new selection is awaited: step within the last total.
const totalCalls = computed(() =>
  project.executionContext.knownTotalCalls(props.openFrame.frame.lambdaId),
)

// The call the stepper shows: the one chosen, within the calls the engine counted. A count cut
// short (a body that fails stops its `map`) leaves the chosen call where it is.
const call = computed(() =>
  totalCalls.value != null ? Math.min(selectedCall.value, totalCalls.value) : selectedCall.value,
)

function setCall(newCall: number) {
  graph.setNodeFrame(props.openFrame.hostId, { open: true, call: newCall })
}

const frameStyle = computed(() => ({
  transform: `translate(${origin.value.x}px, ${origin.value.y}px)`,
  width: `${layout.value.rect.width}px`,
  height: `${layout.value.rect.height}px`,
  '--node-group-color': hostColor.value,
}))

function relative(pos: { x: number; y: number }) {
  return { left: `${pos.x - origin.value.x}px`, top: `${pos.y - origin.value.y}px` }
}

const inputs = computed(() =>
  props.openFrame.frame.inputs.map((input, index) => {
    const rect = layout.value.inputs[index]
    // The chip is as wide as its name: it is measured, and the layout places the next one after it.
    return {
      name: input.name,
      style: rect && { ...relative(rect.pos), height: `${rect.height}px` },
    }
  }),
)

function setInputWidth(name: string, width: number | undefined) {
  graph.setFrameInputWidth(props.openFrame.hostId, name, width)
}
// A renamed parameter's chip is measured afresh; the old name's width is forgotten.
watch(
  () => props.openFrame.frame.inputs.map((input) => input.name),
  (names, before) => {
    for (const name of before ?? []) if (!names.includes(name)) setInputWidth(name, undefined)
  },
)
// === Output port ===

// The host's value leaves from this port, so it takes the interactions of the host's own output
// port: hover, and dragging an edge out of it. The body is read-only and offers no port of its own.
const sourceId = computed(() => {
  const [first] = graph.db.nodeOutputPorts.lookup(props.openFrame.hostId)
  return first ?? graph.db.idFromExternal(props.openFrame.hostId)
})
const pointerOverPort = ref(false)
// An edge being dragged is dropped on the node or port under it, not on this one.
const portHovered = computed(() => pointerOverPort.value && !graph.mouseEditedEdge)
watchEffect(() => graph.nodeOutputHovered.set(props.openFrame.hostId, portHovered.value))
onUnmounted(() => graph.nodeOutputHovered.delete(props.openFrame.hostId))
graph.suggestEdgeFromOutput(() => (portHovered.value ? sourceId.value : undefined))

function startEdge(event: PointerEvent) {
  if (sourceId.value) graph.createEdgeFromOutput(sourceId.value, event)
}

// Reopened, the chips are measured afresh.
onUnmounted(() =>
  props.openFrame.frame.inputs.forEach((input) => setInputWidth(input.name, undefined)),
)
</script>

<template>
  <div
    class="GraphFrame define-node-colors"
    :class="{ notRun }"
    :style="frameStyle"
    data-testid="function-frame"
    :data-frame-host="openFrame.hostId"
  >
    <div class="controls" :style="relative(layout.stepperPos)">
      <span
        v-if="samplingUnsupported"
        class="label"
        data-testid="frame-calls-not-reported"
        title="This engine does not report the calls of a function: the body shows the values it sends."
        v-text="'calls not reported'"
      />
      <span v-else-if="notRun" class="label" data-testid="frame-not-run" v-text="'not run'" />
      <template v-else>
        <FrameStepper :call="call" :totalCalls="totalCalls" @update:call="setCall" />
        <FrameFailedChip v-if="failedCalls > 0" :count="failedCalls" :pending="sample == null" />
      </template>
    </div>
    <FrameInputChip
      v-for="input in inputs"
      :key="input.name"
      :name="input.name"
      :style="input.style"
      @measured="setInputWidth(input.name, $event)"
    />
    <div
      class="outputPort"
      data-testid="frame-output-port"
      :data-hovered="portHovered"
      :style="relative(layout.outputPort)"
      @pointerenter="pointerOverPort = true"
      @pointerleave="pointerOverPort = false"
      @pointerdown.stop="startEdge"
    />
  </div>
</template>

<style scoped>
.GraphFrame {
  position: absolute;
  top: 0;
  left: 0;
  border: 2px solid color-mix(in oklab, var(--node-group-color) 55%, transparent);
  border-radius: 16px;
  background: color-mix(in oklab, var(--node-group-color) 6%, transparent);
  box-sizing: border-box;
  pointer-events: none;
}

.controls {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
}

.label {
  padding: 0 10px;
  height: 24px;
  line-height: 24px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.45);
  color: white;
  font-size: 12px;
  font-style: italic;
}

/* The dot is 10px; the area that takes the pointer is the 24px circle around it. */
.outputPort {
  position: absolute;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border-radius: 50%;
  background: var(--node-group-color);
  pointer-events: auto;
  cursor: pointer;
  transition: transform 0.1s ease;

  &::before {
    content: '';
    position: absolute;
    inset: -7px;
    border-radius: 50%;
  }

  &[data-hovered='true'] {
    transform: scale(1.6);
  }
}

.GraphEditor.draggingEdge .outputPort {
  pointer-events: none;
}

.notRun .outputPort {
  background: transparent;
  border: 2px solid var(--node-group-color);
}
</style>

<script setup lang="ts">
import { useGraphStore, useProjectStore } from '$/components/WithCurrentProject.vue'
import type { OpenFrame } from '$/providers/openedProjects/graph/frames'
import FrameFailedChip from '@/components/GraphEditor/FrameFailedChip.vue'
import FrameInputChip from '@/components/GraphEditor/FrameInputChip.vue'
import FrameStepper from '@/components/GraphEditor/FrameStepper.vue'
import { FRAME_PADDING_X, RETURN_LABEL } from '$/providers/openedProjects/graph/frameLayout'
import { useGraphSelection } from '@/providers/graphSelection'
import { computed, onUnmounted, watch } from 'vue'

/**
 * An open function frame, attached to its host node (the node sits in its top-left corner): its
 * border, the quiet call picker on the node's row at the right, the lambda's parameters as input
 * chips and the `return` chip under the body. The body nodes are ordinary graph nodes, drawn by the
 * node layer on the places this frame's layout gives them. The host's value leaves from the host
 * node's own output port, as when the frame is closed.
 */
const props = defineProps<{ openFrame: OpenFrame }>()

const graph = useGraphStore()
const project = useProjectStore()
const selection = useGraphSelection(true)
// Testing hook: an integration test makes the next frame fail to render once, to check that the
// error boundary's "Try again" brings the graph back.
if ((window as any)._mockFrameRenderError === true) {
  ;(window as any)._mockFrameRenderError = false
  throw new Error('A function frame failed to render (test).')
}

const layout = computed(() => props.openFrame.layout)
const origin = computed(() => layout.value.rect.pos)
const hostColor = computed(() => graph.db.getNodeColorStyle(props.openFrame.hostId))
const selectedCall = computed(
  () => graph.db.nodeIdToNode.get(props.openFrame.hostId)?.frame?.call ?? 1,
)
const sample = computed(() =>
  project.executionContext.frameSamples.get(props.openFrame.frame.lambdaId),
)
// The counts of the answer to the call chosen, or while it is awaited the last ones known: the
// stepper keeps its total and the failed chip its count (dimmed), so that the frame does not jump.
const counts = computed(() => sample.value?.entry ?? sample.value?.last)
// The lambda did not run: nothing to step through.
const notRun = computed(
  () =>
    sample.value?.state === 'notEvaluated' ||
    (sample.value?.state === 'notReached' && counts.value?.totalCalls === 0),
)
// The function the context runs has no such lambda (the metadata is stale, or the frame is closing).
const notFound = computed(() => sample.value?.state === 'notFound')
// The failed count, shown left of the stepper only while there is a stepper.
const failedCalls = computed(() => counts.value?.failedCalls ?? 0)
// An engine without call sampling never answers: there are no calls to step through.
const samplingUnsupported = computed(() => project.executionContext.callSamplingUnsupported)
// An engine that refused the selections, or kept failing to take them, does not report them either.
const notReportedReason = computed(() => project.executionContext.callSamplesNotReported)
const totalCalls = computed(() => {
  const total = counts.value?.totalCalls
  return total != null && total > 0 ? total : undefined
})

// The call the stepper shows is the one chosen, whatever the count: a count cut short (a body that
// fails stops its `map`) leaves the call where it is, and the label says so (`call 2 of 1`).
const call = selectedCall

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

// The picker row is centred on the host node and right-aligned to the frame's inner padding.
const controlsStyle = computed(() => ({
  top: `${layout.value.controlsTop - origin.value.y}px`,
  right: `${FRAME_PADDING_X}px`,
}))
// The `return` chip is centred on the place the edge from the body ends.
const returnStyle = computed(() => {
  const chip = layout.value.returnChip
  return {
    ...relative({ x: chip.center().x, y: chip.top }),
    height: `${chip.height}px`,
    transform: 'translateX(-50%)',
  }
})

const inputs = computed(() =>
  props.openFrame.frame.inputs.map((input, index) => {
    const rect = layout.value.inputs[index]
    // The chip is as wide as its name: it is measured, and the layout places the next one after it.
    return {
      index,
      name: input.name,
      style: rect && { ...relative(rect.pos), height: `${rect.height}px` },
    }
  }),
)

function setInputWidth(index: number, width: number | undefined) {
  graph.setFrameInputWidth(props.openFrame.hostId, index, width)
}
// A parameter that is gone leaves its place's width behind: forgotten. (A renamed one is measured
// afresh by its chip.)
watch(
  () => props.openFrame.frame.inputs.length,
  (count, before) => {
    for (let index = count; index < (before ?? 0); index++) setInputWidth(index, undefined)
  },
)
// Reopened, the chips are measured afresh.
onUnmounted(() =>
  props.openFrame.frame.inputs.forEach((_, index) => setInputWidth(index, undefined)),
)
</script>

<template>
  <div
    class="GraphFrame define-node-colors"
    :class="{ notRun: notRun || notFound }"
    :style="frameStyle"
    data-testid="function-frame"
    :data-frame-host="openFrame.hostId"
  >
    <!-- The call picker stops the pointer from reaching the canvas: the click clears the selection
         as a click on the canvas does, or Delete would act on a node selected before. -->
    <div class="controls" :style="controlsStyle" @pointerdown.capture="selection?.deselectAll()">
      <span
        v-if="samplingUnsupported || notReportedReason"
        class="label"
        data-testid="frame-calls-not-reported"
        :title="
          samplingUnsupported ?
            'This engine does not report the calls of a function: the body shows the values it sends.'
          : notReportedReason
        "
        v-text="'calls not reported'"
      />
      <span v-else-if="notRun" class="label" data-testid="frame-not-run" v-text="'not run'" />
      <span v-else-if="notFound" class="label" data-testid="frame-not-found" v-text="'not found'" />
      <template v-else>
        <FrameFailedChip
          v-if="failedCalls > 0"
          :count="failedCalls"
          :pending="sample?.state !== 'sampled'"
        />
        <FrameStepper :call="call" :totalCalls="totalCalls" @update:call="setCall" />
      </template>
    </div>
    <FrameInputChip
      v-for="input in inputs"
      :key="input.index"
      :name="input.name"
      :style="input.style"
      @measured="setInputWidth(input.index, $event)"
    />
    <FrameInputChip
      class="returnChip"
      :name="RETURN_LABEL"
      :style="returnStyle"
      testId="frame-return"
      @measured="() => {}"
    />
  </div>
</template>

<style scoped>
.GraphFrame {
  position: absolute;
  top: 0;
  left: 0;
  border: 2px solid color-mix(in oklab, var(--node-group-color) 55%, transparent);
  /* The node sits flush in the top-left corner: the two outlines coincide. */
  border-radius: var(--node-border-radius);
  background: color-mix(in oklab, var(--node-group-color) 6%, transparent);
  /* Secondary text: the border's grey family (the group colour), darker only while in use. */
  --frame-text-color: color-mix(in oklab, var(--node-group-color) 85%, transparent);
  --frame-text-color-active: color-mix(in oklab, var(--node-group-color) 60%, var(--color-text));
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

/* Quiet text in the frame's own colour: no background, so it reads as part of the frame. */
.label {
  padding: 0 4px;
  height: 24px;
  line-height: 24px;
  color: var(--frame-text-color);
  font-size: 12px;
  font-style: italic;
  white-space: nowrap;
}

/* The chip is display only. */
.returnChip {
  pointer-events: none;
}

.notRun .returnChip {
  opacity: 0.55;
}
</style>

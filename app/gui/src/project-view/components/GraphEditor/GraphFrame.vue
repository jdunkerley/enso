<script setup lang="ts">
import {
  useCurrentProject,
  useGraphStore,
  useProjectStore,
} from '$/components/WithCurrentProject.vue'
import { frameReturnPort, type OpenFrame } from '$/providers/openedProjects/graph/frames'
import { PortViewInstance } from '$/providers/openedProjects/graph'
import FrameFailedChip from '@/components/GraphEditor/FrameFailedChip.vue'
import FrameInputButton from '@/components/GraphEditor/FrameInputButton.vue'
import FrameInputChip from '@/components/GraphEditor/FrameInputChip.vue'
import FrameStepper from '@/components/GraphEditor/FrameStepper.vue'
import { useFrameResize } from '@/components/GraphEditor/frameResize'
import {
  FRAME_BORDER_WIDTH,
  INPUT_BUTTON_RADIUS,
  FRAME_RETURN_INSET,
  RETURN_LABEL,
} from '$/providers/openedProjects/graph/frameLayout'
import { useResizeHandles } from '@/components/resizeHandles'
import ResizeHandles from '@/components/ResizeHandles.vue'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { useGraphEditorState } from '@/providers/graphEditorState'
import { useGraphSelection } from '@/providers/graphSelection'
import type { UpdateResult } from '$/providers/openedProjects/widgetRegistry'
import type { AstId } from '@/util/ast/abstract'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { computed, onBeforeUnmount, ref, shallowRef, watchEffect } from 'vue'

/**
 * An open function frame, attached to its host node (the node spans the frame and is its header,
 * with the lambda's parameters as chips in its row): the frame's border, and docked on its bottom
 * edge the quiet call picker and, at the right end, the `return` chip, which is a port: a value of
 * the function dropped on it becomes what the function returns. It is resized as a visualization
 * is, by dragging its right or bottom edge or the corner between them. The body nodes are
 * ordinary graph nodes, drawn by the node layer on the places this frame's layout gives them. The
 * host's value leaves from the host node's own output port, at the bottom left, as when the frame
 * is closed. The host's visualization (drawn by the node) is attached under the frame's bottom
 * edge: the frame's bottom corners are square then, and its bottom border is the line between the
 * two. Each parameter's chip is an output port, as a node's: an "add component" button hangs
 * straight down from it, shown while the pointer is over the chip, its port band or the way down to
 * the button, and the pointer on the port band (along the chip's bottom edge) shows an arrow stub
 * under it, from which an edge is dragged.
 */
const props = defineProps<{ openFrame: OpenFrame }>()
const emit = defineEmits<{
  /** A node made from a parameter is asked for, placed at `position` (the scene) in the frame. */
  createNodeFromParameter: [source: AstId, position: Vec2]
}>()

const graph = useGraphStore()
const project = useProjectStore()
const { module } = useCurrentProject()
const selection = useGraphSelection(true)
const navigator = injectGraphNavigator(true)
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

// === `return` ===

// `return` is a port, registered like a node's (`WidgetPort`), so that an edge is dropped on it,
// refused by it and drawn into it by the code that does so for any port. It stands at no
// expression: a value written to it becomes the function's last line (`graph.setFrameResult`).
// Taking the value away (an edge pulled off it and dropped on nothing) leaves it as it was.
const returnPort = frameReturnPort(props.openFrame.hostId)
// Where the chip is, from the host node's position: as a node's ports are.
const returnRect = shallowRef(layout.value.returnChip.offsetBy(origin.value.scale(-1)))
watchEffect(() => {
  const rect = layout.value.returnChip.offsetBy(origin.value.scale(-1))
  if (!rect.equals(returnRect.value)) returnRect.value = rect
})
const returnInstance = new PortViewInstance(
  returnRect,
  ref(undefined),
  props.openFrame.hostId,
  ({ edit, portUpdate }) => {
    const value = portUpdate && 'value' in portUpdate ? portUpdate.value : undefined
    if (value == null) return Ok()
    const name = typeof value === 'string' ? value : value.code()
    const write = (inEdit: Parameters<typeof graph.setFrameResult>[2]): UpdateResult => {
      const result = graph.setFrameResult(props.openFrame.hostId, name, inEdit)
      return result.ok ? Ok() : Err(`${result.error.payload}`)
    }
    return edit ? write(edit) : module.value.edit(write)
  },
)
graph.addPortInstance(returnPort, returnInstance)
onBeforeUnmount(() => graph.removePortInstance(returnPort, returnInstance))
// The chip shows that it takes the value being dragged over it.
const returnHovered = computed(() => selection?.hoveredPort === returnPort)

const frameStyle = computed(() => ({
  transform: `translate(${origin.value.x}px, ${origin.value.y}px)`,
  width: `${layout.value.rect.width}px`,
  height: `${layout.value.rect.height}px`,
  '--node-group-color': hostColor.value,
}))
/** The host's visualization is attached under the frame: one box, square corners where they meet. */
const attached = computed(() => layout.value.hostVisualization != null)

// === The parameters' "add component" buttons ===

/** A point of the scene in the frame's coordinates, from its padding edge (inside the border). */
const inFrame = (point: Vec2) =>
  point.sub(origin.value).sub(new Vec2(FRAME_BORDER_WIDTH, FRAME_BORDER_WIDTH))

const { componentBrowserOpened } = useGraphEditorState()
const inputs = computed(() =>
  props.openFrame.frame.inputs.map((input, index) => {
    const chip = layout.value.inputChips[index]!
    const start = layout.value.inputs[index]!.pos
    const button = layout.value.inputButtons[index]!
    const buttonRect = Rect.FromCenterSize(
      button,
      new Vec2(INPUT_BUTTON_RADIUS * 2, INPUT_BUTTON_RADIUS * 2),
    ).expand(4)
    return {
      source: input.source.id,
      button,
      // The stem starts on the row's bottom edge, where the chip's edges start, above the button.
      stemTop: new Vec2(button.x, start.y),
      band: layout.value.inputBands[index]!,
      // Where the pointer shows the button, as a component's port hover area and the approach zone
      // down to its button do: the chip's column in the row, its port band, the stem and the
      // button. Each is under its own chip only, so two chips' zones never overlap.
      zone: Rect.Bounding(chip, layout.value.inputBands[index]!, buttonRect),
    }
  }),
)
/**
 * The pointer in the scene, for the parameters' buttons and stubs: none while an edge is dragged or
 * the component browser is open, when a component shows neither.
 */
const pointer = computed(() =>
  graph.mouseEditedEdge != null || componentBrowserOpened.value ?
    undefined
  : (navigator?.sceneMousePos ?? undefined),
)
/** The parameter whose button is shown: the one whose zone the pointer is in, or whose button. */
const overButton = ref<number>()
const activeInput = computed(() => {
  const at = pointer.value
  if (at == null) return undefined
  const index = inputs.value.findIndex(({ zone }) => zone.contains(at))
  if (index >= 0) return index
  return overButton.value != null && overButton.value < inputs.value.length ?
      overButton.value
    : undefined
})
/**
 * The parameter whose port band the pointer is on: a stub of its edge is drawn under the pointer
 * (the suggested edge of a node's output port, `graph.suggestEdgeFromOutput`). A press there is a
 * press on the chip (the band is part of it, `FrameInputChip`): a drag draws the edge.
 */
const bandSource = computed(() => {
  const at = pointer.value
  return at && inputs.value.find(({ band }) => band.contains(at))?.source
})
graph.suggestEdgeFromOutput(bandSource)
function createFromParameter(source: AstId, index: number) {
  const button = layout.value.inputButtons[index]
  overButton.value = undefined
  if (button) emit('createNodeFromParameter', source, button)
}

// The dock is on the bottom edge at the right end: its bottom edge is the frame's, and its right
// edge is clear of the rounded corner (`FRAME_RETURN_INSET` from the frame's right edge). Offsets
// are from the padding edge, inside the border.
const dockStyle = {
  right: `${FRAME_RETURN_INSET - FRAME_BORDER_WIDTH}px`,
  bottom: `${-FRAME_BORDER_WIDTH}px`,
}

// === Resizing ===

// As a visualization is resized: by the right edge, the bottom edge and the corner between them
// (`ResizeHandles`), never by the left edge, which is the host's. With the visualization attached,
// its right edge continues the frame's (`GraphNode` gives its right handle the frame's width), and
// the frame's bottom edge is the line between the two.
const resize = useFrameResize(() => props.openFrame.hostId)
const handles = useResizeHandles({
  size: () => layout.value.rect.size,
  scale: () => navigator?.scale ?? 1,
})
handles.onResizingChange((sides) => (sides.right || sides.bottom ? resize.begin() : resize.end()))
handles.onBoundsChange((bounds, sides) =>
  resize.step({
    width: sides.right ? bounds.width : undefined,
    height: sides.bottom ? bounds.height : undefined,
  }),
)
// A frame closed mid-drag (another client, an undo) removes the handles without a pointer event:
// the draft and the held step go with it. (This runs before the handles report the drag's end as
// they unmount, which then finds no drag.)
onBeforeUnmount(resize.abort)
// A double-click on an edge makes the frame automatic again: the size that fits its content.
function resetSize() {
  graph.setNodeFrameSize(props.openFrame.hostId, undefined)
}
// While an edge is dragged, a press on the frame's edge is a drop there, not a resize.
const edgeDragged = computed(() => graph.mouseEditedEdge != null)
</script>

<template>
  <div
    class="GraphFrame define-node-colors"
    :class="{ notRun: notRun || notFound, attached }"
    :style="frameStyle"
    data-testid="function-frame"
    :data-frame-host="openFrame.hostId"
  >
    <!-- The edges that resize it, first: everything else in the frame is over them. They are not
         the host's: the pointer does not reach the canvas, and the host is not selected or
         dragged. -->
    <div
      class="resizeHandles"
      :class="{ edgeDragged }"
      data-testid="frame-resize-handles"
      @pointerdown.capture="selection?.deselectAll()"
      @dblclick.stop="resetSize"
    >
      <ResizeHandles right bottom v-on="handles.events" />
    </div>
    <!-- The call picker stops the pointer from reaching the canvas: the click clears the selection
         as a click on the canvas does, or Delete would act on a node selected before. -->
    <FrameInputButton
      v-for="(input, index) in inputs"
      :key="index"
      :source="input.source"
      :index="index"
      :stemTop="inFrame(input.stemTop)"
      :center="inFrame(input.button)"
      :visible="activeInput === index"
      @update:hovered="
        overButton =
          $event ? index
          : overButton === index ? undefined
          : overButton
      "
      @create="createFromParameter($event, index)"
    />
    <!-- The bottom edge's dock: the picker (or the labels and the failed chip that take its place),
         then the `return` chip, left to right, from the frame's bottom-right corner. -->
    <div class="dock" :style="dockStyle">
      <div class="controls" @pointerdown.capture="selection?.deselectAll()">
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
        <span
          v-else-if="notFound"
          class="label"
          data-testid="frame-not-found"
          v-text="'not found'"
        />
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
        class="returnChip"
        :class="{ dropTarget: returnHovered }"
        :name="RETURN_LABEL"
        :port="returnPort"
        testId="frame-return"
      />
    </div>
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

/* The host's visualization hangs under the bottom edge: the corners there are square, and the
   bottom border is the line between the frame and the visualization. */
.GraphFrame.attached {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}

.dock {
  position: absolute;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  pointer-events: none;
}

.controls {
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

/* The chip is docked on the frame's bottom edge: flat bottom, rounded top. It takes the pointer so
   that a dragged edge finds it (a port is found by what is under the pointer). */
.returnChip {
  pointer-events: all;
  border-radius: 12px 12px 0 0;
  border-bottom: none;
}

/* A value that may be returned is over the chip: lit, as a port that takes a connection is. */
.returnChip.dropTarget {
  background: var(--node-group-color, var(--color-node-primary));
}

.resizeHandles {
  /* The frame's border box: the handles are measured from its outline. */
  position: absolute;
  inset: -2px;
  z-index: 0;
  pointer-events: none;
  /* As wide as a visualization's handles, but all inside the outline: below the frame's bottom
     edge is the host's output port, whose line and "add component" button must stay pressable. */
  --resize-handle-inside: calc(
    var(--visualization-resize-handle-inside) + var(--visualization-resize-handle-outside)
  );
  --resize-handle-outside: 0px;
  /* The corner's handle follows the rounded corner; with the corners square, it fills the corner. */
  --resize-handle-radius: var(--node-border-radius);
  &.edgeDragged {
    display: none;
  }
}

/* The frame takes no pointer events itself: its handles do (the corner's only on its ring). */
.resizeHandles :deep(.ResizeHandle:not(.corner)) {
  pointer-events: auto;
}

.attached .resizeHandles {
  --resize-handle-radius: var(--resize-handle-inside);
}

.notRun .returnChip {
  opacity: 0.55;
}
</style>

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
import {
  ADD_BUTTON_RADIUS,
  FRAME_BORDER_WIDTH,
  FRAME_GRIP_SIZE,
  FRAME_RETURN_INSET,
  RETURN_LABEL,
} from '$/providers/openedProjects/graph/frameLayout'
import { usePointer } from '@/composables/events'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { useGraphEditorState } from '@/providers/graphEditorState'
import { useGraphSelection } from '@/providers/graphSelection'
import { useEvent } from '@/composables/events'
import type { UpdateResult } from '$/providers/openedProjects/widgetRegistry'
import type { AstId } from '@/util/ast/abstract'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watchEffect } from 'vue'

/**
 * An open function frame, attached to its host node (the node spans the frame and is its header,
 * with the lambda's parameters as chips in its row): the frame's border, and docked on its bottom
 * edge the quiet call picker and, at the right end, the `return` chip, which is a port: a value of
 * the function dropped on it becomes what the function returns; a grip in the bottom-right
 * corner resizes it. The body nodes are ordinary graph nodes, drawn by the node layer on the places
 * this frame's layout gives them. The host's value leaves from the host node's own output port, at
 * the bottom left, as when the frame is closed. The host's visualization (drawn by the node) is
 * attached under the frame's bottom edge: the frame's bottom corners are square then, and its
 * bottom border is the line between the two. Under each parameter's chip hangs an "add component"
 * button, shown while the pointer is over the chip or just below it.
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
      new Vec2(ADD_BUTTON_RADIUS * 2, ADD_BUTTON_RADIUS * 2),
    ).expand(4)
    return {
      source: input.source.id,
      chip,
      start,
      button,
      // Just below the chip: the pointer leaving the chip downwards towards its button.
      below: new Rect(
        new Vec2(chip.left, chip.bottom),
        new Vec2(chip.width, buttonRect.top - chip.bottom),
      ),
      // Where the pointer keeps a shown button: the chip, the room below it and the button.
      keep: Rect.Bounding(chip, buttonRect),
    }
  }),
)
/**
 * The parameter whose button is shown: the one whose chip, or the room just below it, the pointer
 * is over; it stays while the pointer travels to the button and is over it. Never while an edge is
 * dragged or the component browser is open, as a component's.
 */
const activeInput = ref<number>()
const overButton = ref<number>()
watchEffect(() => {
  const pointer = navigator?.sceneMousePos
  if (graph.mouseEditedEdge != null || componentBrowserOpened.value || pointer == null) {
    activeInput.value = undefined
    return
  }
  // A chip under the pointer always takes over. The room below another chip does not while the
  // pointer is still on its way to the shown button (the button of one chip may hang under the
  // next chip's column).
  const onChip = inputs.value.findIndex(({ chip }) => chip.contains(pointer))
  if (onChip >= 0) {
    activeInput.value = onChip
    return
  }
  const active = activeInput.value
  const kept =
    active != null && (inputs.value[active]?.keep.contains(pointer) || overButton.value === active)
  if (kept) return
  const entered = inputs.value.findIndex(({ below }) => below.contains(pointer))
  activeInput.value = entered >= 0 ? entered : undefined
})
function createFromParameter(source: AstId, index: number) {
  const button = layout.value.inputButtons[index]
  activeInput.value = undefined
  if (button) emit('createNodeFromParameter', source, button)
}

// The dock is on the bottom edge at the right end: its bottom edge is the frame's, and its right
// edge is the node-icon inset from the frame's right edge. Offsets are from the padding edge, inside
// the border.
const dockStyle = {
  right: `${FRAME_RETURN_INSET - FRAME_BORDER_WIDTH}px`,
  bottom: `${-FRAME_BORDER_WIDTH}px`,
}

// === Resizing ===

// The grip's hit area is at least `FRAME_GRIP_SIZE` on the screen, whatever the zoom: in scene px it
// grows as the graph is zoomed out. Only the return chip's inset of it is inside the frame.
const gripSize = computed(() =>
  Math.max(FRAME_GRIP_SIZE, FRAME_GRIP_SIZE / (navigator?.scale ?? 1)),
)

// Out of the bottom-right corner; with the visualization attached under the frame, out of the
// right edge at the bottom corner instead, beside the visualization (which is drawn over the frame
// layer and would cover the part below the edge).
const gripStyle = computed(() => {
  const size = gripSize.value
  const outside = -(size - FRAME_RETURN_INSET + FRAME_BORDER_WIDTH)
  return {
    width: `${size}px`,
    height: `${size}px`,
    right: `${outside}px`,
    bottom: attached.value ? `${-(size / 2 + FRAME_BORDER_WIDTH)}px` : `${outside}px`,
  }
})

// The grip is faint at rest, and clear while the pointer is over the frame or the grip (the frame
// takes no pointer events itself, so the pointer is followed here).
const root = useTemplateRef<HTMLElement>('root')
const pointerOver = ref(false)
useEvent(window, 'pointermove', (event) => {
  const rect = root.value?.getBoundingClientRect()
  if (!rect) return
  const reach = gripSize.value
  pointerOver.value =
    event.clientX >= rect.left &&
    event.clientX <= rect.right + reach &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom + reach
})

const MIN_DRAG_EPSILON = 0.5
let dragBase: { width: number; height: number } | undefined
// A resize is one undo step of its own, apart from the one before and after it (the manager merges
// changes within its capture window): held from the drag's start to its end.
let releaseUndoStep: (() => void) | undefined
function endResize() {
  dragBase = undefined
  releaseUndoStep?.()
  releaseUndoStep = undefined
}
// A frame closed mid-drag (another client, an undo) removes the grip without a pointer event: the
// draft and the held step go with it.
onBeforeUnmount(() => {
  if (dragBase) graph.setFrameDraftSize(props.openFrame.hostId, undefined)
  endResize()
})
const grip = usePointer((pos, _event, type) => {
  const host = props.openFrame.hostId
  const scale = navigator?.scale ?? 1
  switch (type) {
    case 'start':
      releaseUndoStep = module.value.undoManager.holdStep()
      dragBase = { width: layout.value.rect.width, height: layout.value.rect.height }
      return
    case 'move': {
      if (!dragBase) return
      const content = layout.value.contentSize
      graph.setFrameDraftSize(host, {
        width: Math.max(content.x, dragBase.width + pos.relative.x / scale),
        height: Math.max(content.y, dragBase.height + pos.relative.y / scale),
      })
      return
    }
    case 'stop': {
      const content = layout.value.contentSize
      const size = layout.value.rect
      // Back at the content-fit size: automatic again, rather than a user size equal to it.
      const automatic =
        Math.abs(size.width - content.x) < MIN_DRAG_EPSILON &&
        Math.abs(size.height - content.y) < MIN_DRAG_EPSILON
      graph.setNodeFrameSize(
        host,
        automatic ? undefined : { width: size.width, height: size.height },
      )
      endResize()
      return
    }
    case 'cancel':
      graph.setFrameDraftSize(host, undefined)
      endResize()
  }
})
function resetSize() {
  graph.setNodeFrameSize(props.openFrame.hostId, undefined)
}
</script>

<template>
  <div
    ref="root"
    class="GraphFrame define-node-colors"
    :class="{ notRun: notRun || notFound, attached }"
    :style="frameStyle"
    data-testid="function-frame"
    :data-frame-host="openFrame.hostId"
  >
    <!-- The call picker stops the pointer from reaching the canvas: the click clears the selection
         as a click on the canvas does, or Delete would act on a node selected before. -->
    <FrameInputButton
      v-for="(input, index) in inputs"
      :key="index"
      :source="input.source"
      :chipBottom="inFrame(input.start)"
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
    <!-- The grip is in the corner, outside the `return` chip's inset. It is not the host's: the
         pointer does not reach the canvas, and the host is not selected or dragged. -->
    <div
      class="grip"
      :class="{ over: pointerOver }"
      data-testid="frame-resize-grip"
      :style="gripStyle"
      @pointerdown.capture="selection?.deselectAll()"
      @dblclick.stop="resetSize"
      v-on="grip.events"
    >
      <!-- Three short diagonal strokes, outside the corner (the part of the grip inside the frame is
           only the return chip's inset). -->
      <svg
        class="gripStrokes"
        viewBox="0 0 20 20"
        preserveAspectRatio="xMaxYMax meet"
        aria-hidden="true"
      >
        <path d="M6 17 L17 6 M10 17 L17 10 M14 17 L17 14" />
      </svg>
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

.grip {
  position: absolute;
  pointer-events: all;
  cursor: nwse-resize;
  z-index: 1;
  color: var(--frame-text-color);
  opacity: 0.4;
  transition: opacity 0.15s ease;
  &.over,
  &:hover {
    opacity: 1;
    color: var(--frame-text-color-active);
  }
}

.gripStrokes {
  display: block;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5px;
  stroke-linecap: round;
}

.notRun .returnChip {
  opacity: 0.55;
}
</style>

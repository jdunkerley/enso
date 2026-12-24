<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { ADD_BUTTON_RADIUS } from '$/providers/openedProjects/graph/frameLayout'
import { chipEdgePath } from '@/components/GraphEditor/GraphEdge/layout'
import { useApproach } from '@/composables/animation'
import { useGraphSelection } from '@/providers/graphSelection'
import type { AstId } from '@/util/ast/abstract'
import { Vec2 } from '@/util/data/vec2'
import { computed, ref } from 'vue'

/**
 * The "add component" button of a function frame's parameter: a component's button
 * (`CreateNodeFromPortButton.vue`, same look and appear animation) hanging under the parameter's
 * chip, inside the frame, joined to the bottom of the chip by a short pale curve. A click asks for a
 * node made from the parameter, as dropping an edge from the chip on the frame at the button does;
 * pressing and dragging off it draws an edge from the parameter, as dragging from the chip does.
 * Positions are in the frame's coordinates (from its padding edge).
 */
const props = defineProps<{
  /** What the edges from the parameter start at (see `FrameInput.source`). */
  source: AstId
  /** The bottom centre of the chip, where the connector starts. */
  chipBottom: Vec2
  /** The button's centre once shown. */
  center: Vec2
  /** Whether the button is shown: it appears and goes with the animation of a component's. */
  visible: boolean
}>()

const emit = defineEmits<{
  /** The button was clicked: a node made from the parameter is asked for. */
  create: [source: AstId]
  /** The pointer is over the button (it keeps it shown). */
  'update:hovered': [hovered: boolean]
}>()

const graph = useGraphStore()
const selection = useGraphSelection(true)

// The same approach as a component's port and button (`GraphNodeOutputPorts`).
const progress = useApproach(() => (props.visible ? 1 : 0), 50, 0.01)
const shown = computed(() => progress.value > 0)

// The button slides down from the row as it appears, as a component's slides from the node.
const center = computed(
  () =>
    new Vec2(
      props.center.x,
      props.chipBottom.y + (props.center.y - props.chipBottom.y) * progress.value,
    ),
)
const radius = computed(() => ADD_BUTTON_RADIUS * progress.value)
const connector = computed(
  () => chipEdgePath(props.chipBottom, props.center.sub(new Vec2(0, ADD_BUTTON_RADIUS)))?.path,
)
// The drawing's own box: from the chip's bottom to the button's far side, all of it inside.
const origin = computed(
  () =>
    new Vec2(
      Math.min(props.chipBottom.x, props.center.x) - ADD_BUTTON_RADIUS - 4,
      props.chipBottom.y - 4,
    ),
)
const svgStyle = computed(() => ({
  left: `${origin.value.x}px`,
  top: `${origin.value.y}px`,
}))
const viewBox = computed(() => {
  const size = props.center
    .add(new Vec2(ADD_BUTTON_RADIUS + 4, ADD_BUTTON_RADIUS + 4))
    .sub(origin.value)
  return { width: Math.max(0, size.x), height: Math.max(0, size.y) }
})

const hovered = ref(false)
function setHovered(value: boolean) {
  hovered.value = value
  emit('update:hovered', value)
}

/** How far, in screen px, a press moves before it is a drag that draws an edge. */
const DRAG_THRESHOLD = 4
/** The press that may become an edge or a click, until it moves or is released. */
let press: PointerEvent | undefined

function pointerdown(event: PointerEvent) {
  selection?.deselectAll()
  if (!(event.currentTarget instanceof Element)) return
  press = event
  event.currentTarget.setPointerCapture(event.pointerId)
}

function pointermove(event: PointerEvent) {
  if (press == null) return
  const moved = Math.hypot(event.screenX - press.screenX, event.screenY - press.screenY)
  if (moved < DRAG_THRESHOLD) return
  if (event.currentTarget instanceof Element)
    event.currentTarget.releasePointerCapture(event.pointerId)
  // Started where the press was, so that the release is judged as the end of a drag.
  graph.createEdgeFromOutput(props.source, press)
  press = undefined
  setHovered(false)
}

function pointerup() {
  if (press == null) return
  press = undefined
  emit('create', props.source)
}

function lostCapture() {
  press = undefined
}

const maskId = computed(() => `frame-input-add-${props.source}`)
</script>

<template>
  <svg
    v-if="shown"
    class="FrameInputButton"
    :style="svgStyle"
    :width="viewBox.width"
    :height="viewBox.height"
    :viewBox="`${origin.x} ${origin.y} ${viewBox.width} ${viewBox.height}`"
  >
    <path
      v-if="connector"
      class="connector"
      :d="connector"
      pathLength="1"
      :style="{ strokeDasharray: `${progress} 2` }"
    />
    <g
      class="clickable button"
      :class="{ hovered }"
      data-testid="frame-input-add"
      @pointerdown.stop="pointerdown"
      @pointermove="pointermove"
      @pointerup.stop="pointerup"
      @lostpointercapture="lostCapture"
      @pointerenter="setHovered(true)"
      @pointerleave="setHovered(false)"
      @mousedown.stop
      @click.stop
    >
      <mask :id="maskId">
        <rect
          :x="center.x - ADD_BUTTON_RADIUS"
          :y="center.y - ADD_BUTTON_RADIUS"
          :width="ADD_BUTTON_RADIUS * 2"
          :height="ADD_BUTTON_RADIUS * 2"
          fill="white"
        />
        <rect
          :x="center.x - 1"
          :y="center.y - ADD_BUTTON_RADIUS / 2"
          width="2"
          :height="ADD_BUTTON_RADIUS"
          fill="black"
        />
        <rect
          :x="center.x - ADD_BUTTON_RADIUS / 2"
          :y="center.y - 1"
          :width="ADD_BUTTON_RADIUS"
          height="2"
          fill="black"
        />
      </mask>
      <circle
        :cx="center.x"
        :cy="center.y"
        :r="radius"
        :mask="`url(#${maskId})`"
        fill="currentColor"
      />
    </g>
  </svg>
</template>

<style scoped>
.FrameInputButton {
  position: absolute;
  overflow: visible;
  pointer-events: none;
}

/* A component's button edge: a dimmed edge. */
.connector {
  fill: none;
  stroke: color-mix(in oklab, var(--color-edge-from-node) 60%, white 40%);
  stroke-width: 4;
  stroke-linecap: round;
}

/* A component's button (`CreateNodeFromPortButton.vue`). */
.button {
  pointer-events: all;
  color: color-mix(in oklab, var(--color-node-primary) 60%, white 40%);
  transition: color 0.2s ease;
  &.hovered {
    color: var(--color-node-primary);
  }
}
</style>

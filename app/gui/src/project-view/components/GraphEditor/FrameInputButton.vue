<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { INPUT_BUTTON_RADIUS } from '$/providers/openedProjects/graph/frameLayout'
import { useApproach } from '@/composables/animation'
import { useGraphSelection } from '@/providers/graphSelection'
import type { AstId } from '@/util/ast/abstract'
import { Vec2 } from '@/util/data/vec2'
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'

/**
 * The "add component" button of a function frame's parameter: a component's button
 * (`CreateNodeFromPortButton.vue`: the same look, colours and appear animation), smaller, hanging
 * straight down from the parameter's chip on a short straight stem, as a component's hangs from the
 * component. A click asks for a node made from the parameter, as dropping an edge from the chip on
 * the frame at the button does; pressing and dragging off it draws an edge from the parameter, as
 * dragging from the chip does. Positions are in the frame's coordinates (from its padding edge).
 *
 * Its appearing is the parameter's port appearing: it reports it (`graph.frameInputAnimations`), and
 * the arrow stub on the chip's port band grows with it, as a node's stub grows with its port.
 */
const props = defineProps<{
  /** What the edges from the parameter start at (see `FrameInput.source`). */
  source: AstId
  /** The parameter's place among the function's parameters, as its chip's `data-input-index`. */
  index: number
  /** Where the stem starts: on the bottom edge of the node's row, straight above the button. */
  stemTop: Vec2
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
watchEffect(() => graph.frameInputAnimations.set(props.source, progress.value))
// The parameter's source changes with the code: its old entry goes.
watch(
  () => props.source,
  (_source, old) => graph.frameInputAnimations.delete(old),
)
// Before unmount, as `showCreateNodeButtonEdge` cleans up, so that a hot reload of this module
// does not delete what the new version registered.
onBeforeUnmount(() => graph.frameInputAnimations.delete(props.source))

const R = INPUT_BUTTON_RADIUS
// The button slides down from the row as it appears, as a component's slides from the node, and
// grows from nothing; the stem reaches its top.
const center = computed(
  () =>
    new Vec2(props.center.x, props.stemTop.y + (props.center.y - props.stemTop.y) * progress.value),
)
const radius = computed(() => R * progress.value)
const stem = computed(
  () => `M ${props.stemTop.x} ${props.stemTop.y} V ${center.value.y - radius.value}`,
)
// The drawing's own box: from the stem's top to the button's bottom, all of it inside.
const origin = computed(() => new Vec2(props.center.x - R - 4, props.stemTop.y - 4))
const svgStyle = computed(() => ({
  left: `${origin.value.x}px`,
  top: `${origin.value.y}px`,
}))
const viewBox = computed(() => {
  const size = props.center.add(new Vec2(R + 4, R + 4)).sub(origin.value)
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
    <path class="stem" :class="{ hovered }" :d="stem" data-testid="frame-input-stem" />
    <g
      class="clickable button"
      :class="{ hovered }"
      data-testid="frame-input-add"
      :data-input-index="index"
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
        <rect :x="center.x - R" :y="center.y - R" :width="R * 2" :height="R * 2" fill="white" />
        <!-- The plus: arms as long as the radius, as on a component's button, a little thinner. -->
        <rect :x="center.x - 0.8" :y="center.y - R / 2" width="1.6" :height="R" fill="black" />
        <rect :x="center.x - R / 2" :y="center.y - 0.8" :width="R" height="1.6" fill="black" />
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

/* A component's button edge (`GraphEdge`, a suggestion until the button is hovered), a little
   thinner: a dimmed edge, the edge's own colour while the button is hovered. */
.stem {
  fill: none;
  stroke: color-mix(in oklab, var(--color-edge-from-node) 60%, white 40%);
  stroke-width: 3;
  stroke-linecap: round;
  transition: stroke 0.2s ease;
  &.hovered {
    stroke: var(--color-edge-from-node);
  }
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

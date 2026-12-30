<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import {
  INPUT_PORT_BAND_DEPTH,
  INPUT_PORT_BAND_RISE,
} from '$/providers/openedProjects/graph/frameLayout'
import { useGraphEditorState } from '@/providers/graphEditorState'
import { useGraphSelection } from '@/providers/graphSelection'
import type { PortId } from '@/providers/portInfo'
import type { AstId } from '@/util/ast/abstract'
import { computed, ref } from 'vue'

/**
 * A chip of a function frame: one of the lambda's parameters, in the host node's row (the
 * parameters are the body's inputs), or the `return` chip docked on the frame's bottom edge, which
 * is styled like them. It is as wide as its name; where it sits is up to its container. A parameter
 * is the function's input, not the node: a click on a chip is not a click on the node (it does not
 * select it, nor start dragging it), and clears the selection, as a click in the frame does. A
 * parameter's chip is its value's output port: dragging from it draws an edge from the parameter,
 * as dragging from a node's output port does. Like a node's port it has a band along the bottom edge
 * of the node's row (the frame layout's `inputBands`). The band is part of the chip, though in a row
 * of several lines it may be well below it: the pointer there shows an arrow stub under it
 * (`GraphFrame`), and a press there is a press on the chip. The `return` chip is a port a value is
 * dropped on (`port`): the hover tracking finds it by its `data-port`, as it finds a node's ports.
 */
const selection = useGraphSelection(true)
const graph = useGraphStore()
const props = withDefaults(
  defineProps<{
    name: string
    testId?: string
    index?: number | undefined
    /** What the edges from the parameter start at (see `FrameInput.source`). */
    source?: AstId | undefined
    /** The port the chip is, when values are dropped on it (`return`). */
    port?: PortId | undefined
    /** The top of the parameter's port band from the chip's top; no band until it is known. */
    bandTop?: number | undefined
  }>(),
  {
    testId: 'frame-input',
    index: undefined,
    source: undefined,
    port: undefined,
    bandTop: undefined,
  },
)

/** How far, in screen px, a press moves before it is a drag that draws an edge. */
const DRAG_THRESHOLD = 4
/** The press that may become an edge, until it moves or is released. */
let press: PointerEvent | undefined

function pointerdown(event: PointerEvent) {
  selection?.deselectAll()
  if (props.source == null || !(event.currentTarget instanceof Element)) return
  press = event
  event.currentTarget.setPointerCapture(event.pointerId)
}

function pointermove(event: PointerEvent) {
  if (press == null || props.source == null) return
  const moved = Math.hypot(event.screenX - press.screenX, event.screenY - press.screenY)
  if (moved < DRAG_THRESHOLD) return
  if (event.currentTarget instanceof Element)
    event.currentTarget.releasePointerCapture(event.pointerId)
  // Started where the press was, so that the release is judged as the end of a drag.
  graph.createEdgeFromOutput(props.source, press)
  press = undefined
}

function release() {
  press = undefined
}

/**
 * The pointer is on the port band: a stub of the parameter's edge is drawn under it (the suggested
 * edge of a node's output port), not while an edge is dragged or the component browser is open. The
 * band is an element of the chip, so the stub is shown exactly where a press starts an edge.
 */
const bandHovered = ref(false)
const { componentBrowserOpened } = useGraphEditorState()
graph.suggestEdgeFromOutput(() =>
  bandHovered.value && graph.mouseEditedEdge == null && !componentBrowserOpened.value ?
    props.source
  : undefined,
)

// The port band, for the band drawn as part of a parameter's chip.
const bandStyle = computed(() =>
  props.source != null && props.bandTop != null ?
    {
      // It is placed from inside the chip's border.
      top: `calc(${props.bandTop}px - var(--chip-border))`,
      height: `${INPUT_PORT_BAND_RISE + INPUT_PORT_BAND_DEPTH}px`,
    }
  : undefined,
)
</script>

<template>
  <div
    class="FrameInputChip"
    :data-testid="testId"
    :data-input-index="index"
    :data-port="port"
    @pointerdown.stop="pointerdown"
    @pointermove="pointermove"
    @pointerup="release"
    @lostpointercapture="release"
    @mousedown.stop
    @click.stop
  >
    {{ name
    }}<span
      v-if="bandStyle"
      class="band"
      :style="bandStyle"
      @pointerenter="bandHovered = true"
      @pointerleave="bandHovered = false"
    />
  </div>
</template>

<style scoped>
.FrameInputChip {
  position: relative;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  min-width: 48px;
  height: 24px;
  padding: 0 10px;
  border-radius: 12px;
  background: color-mix(
    in oklab,
    var(--node-group-color, var(--color-node-primary)) 30%,
    rgb(16, 24, 32)
  );
  --chip-border: 1px;
  border: var(--chip-border) solid var(--node-group-color, var(--color-node-primary));
  color: white;
  font-family: var(--font-code);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

/* A parameter's port band, as a node's output port band. It takes the pointer as the chip does; what
   is between the two in a tall row is the node's. */
.band {
  position: absolute;
  left: 0;
  right: 0;
}
</style>

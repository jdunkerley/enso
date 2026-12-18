<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { useGraphSelection } from '@/providers/graphSelection'
import type { PortId } from '@/providers/portInfo'
import type { AstId } from '@/util/ast/abstract'

/**
 * A chip of a function frame: one of the lambda's parameters, in the host node's row (the
 * parameters are the body's inputs), or the `return` chip docked on the frame's bottom edge, which
 * is styled like them. It is as wide as its name; where it sits is up to its container. A parameter
 * is the function's input, not the node: a click on a chip is not a click on the node (it does not
 * select it, nor start dragging it), and clears the selection, as a click in the frame does. A
 * parameter's chip is its value's output port: dragging from it draws an edge from the parameter,
 * as dragging from a node's output port does. The `return` chip is a port a value is dropped on
 * (`port`): the hover tracking finds it by its `data-port`, as it finds a node's ports.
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
  }>(),
  { testId: 'frame-input', index: undefined, source: undefined, port: undefined },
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
    v-text="name"
  />
</template>

<style scoped>
.FrameInputChip {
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
  border: 1px solid var(--node-group-color, var(--color-node-primary));
  color: white;
  font-family: var(--font-code);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
</style>

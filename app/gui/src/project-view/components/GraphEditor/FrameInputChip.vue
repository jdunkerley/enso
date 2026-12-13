<script setup lang="ts">
import { useGraphSelection } from '@/providers/graphSelection'

/**
 * A chip of a function frame: one of the lambda's parameters, in the host node's row (the
 * parameters are the body's inputs), or the `return` chip docked on the frame's bottom edge, which
 * is styled like them. It is as wide as its name; where it sits is up to its container. A parameter
 * is the function's input, not the node: a click on a chip is not a click on the node (it does not
 * select it, nor start dragging it), and clears the selection, as a click in the frame does.
 */
const selection = useGraphSelection(true)
withDefaults(defineProps<{ name: string; testId?: string; index?: number | undefined }>(), {
  testId: 'frame-input',
  index: undefined,
})
</script>

<template>
  <div
    class="FrameInputChip"
    :data-testid="testId"
    :data-input-index="index"
    @pointerdown.stop="selection?.deselectAll()"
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

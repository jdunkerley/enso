<script setup lang="ts">
import { isNodeClick, keepPressUnlessNodeClick } from '@/bindings'
/**
 * @file The arrow that puts a call's arguments in rows and back on one line: the function frame's
 * arrow, with its meaning (pointing right it opens, pointing up it closes). It keeps its presses and
 * keys to itself: it neither drags nor selects the node, and Enter and Space press it. A click does
 * not focus it, so that the graph's keys (Space shows the visualization) still work after one.
 */
import SvgIcon from '@/components/SvgIcon.vue'

defineProps<{
  /** The arguments are in rows. */
  open: boolean
  /** The called function. */
  callName: string
  /** Stands at the right end of the open node's first line, however wide the node is. */
  atNodeEnd?: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()

function onClick(event: MouseEvent) {
  if (isNodeClick(event)) return
  event.stopPropagation()
  emit('toggle')
}
</script>

<template>
  <button
    type="button"
    class="ArgumentRowsToggle clickable"
    :class="{ atNodeEnd }"
    data-testid="toggle-argument-rows"
    :aria-label="`Arguments of ${callName} in rows`"
    :aria-expanded="open"
    @pointerdown="keepPressUnlessNodeClick"
    @mousedown.prevent
    @keydown.enter.stop
    @keydown.space.stop
    @click="onClick"
  >
    <SvgIcon name="chevron_right" class="arrow" :class="{ up: open }" />
  </button>
</template>

<style scoped>
.ArgumentRowsToggle {
  flex: none;
  display: grid;
  place-items: center;
  align-self: center;
  width: var(--node-port-height);
  height: var(--node-port-height);
  border-radius: var(--node-port-border-radius);
  color: inherit;
  opacity: 0.8;

  &:hover {
    opacity: 1;
  }

  /* From the node's content box (`GraphNode.vue`'s `.content`), which is as wide as the node. */
  &.atNodeEnd {
    position: absolute;
    top: 4px;
    right: 4px;
  }
}

.arrow.up {
  transform: rotate(-90deg);
}
</style>

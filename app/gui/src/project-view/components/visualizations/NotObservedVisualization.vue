<script setup lang="ts">
import '#/tailwind.css'

/**
 * What a visualization of an expression in a function frame's body shows when the sampled call did
 * not observe the expression (it did not run in the call, or left the body by a tail call): the
 * reason, quietly, in place of a spinner that would never end.
 */
defineProps<{ data: { reason: string } }>()
</script>

<template>
  <div class="NotObservedVisualization" data-testid="not-observed" v-text="data.reason" />
</template>

<style scoped>
.NotObservedVisualization {
  display: flex;
  height: 100%;
  place-content: center;
  place-items: center;
  overflow: clip;
  font-style: italic;
  font-size: 12px;
  opacity: 0.6;
}
</style>

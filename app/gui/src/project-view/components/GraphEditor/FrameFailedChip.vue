<script setup lang="ts">
/**
 * How many calls of a function frame's body failed, as a small chip beside the stepper. Display
 * only: the calls are found with the stepper.
 */
defineProps<{
  count: number
  /** The count is the last known one: the answer to a step is awaited. It is dimmed meanwhile. */
  pending?: boolean
}>()
</script>

<template>
  <span
    class="FrameFailedChip"
    :class="{ pending }"
    data-testid="frame-failed"
    :title="`${count} of the calls of this function failed`"
    v-text="`${count} failed`"
  />
</template>

<style scoped>
.FrameFailedChip {
  flex: none;
  padding: 0 8px;
  height: 24px;
  line-height: 24px;
  border-radius: var(--radius-full);
  background: var(--color-error);
  color: var(--color-text-inversed);
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
  /* Display only: it neither takes the pointer nor looks like a button. */
  pointer-events: none;
  user-select: none;
  transition: opacity 0.15s;
  &.pending {
    opacity: 0.55;
  }
}
</style>

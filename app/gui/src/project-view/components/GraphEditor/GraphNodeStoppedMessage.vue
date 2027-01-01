<script setup lang="ts">
/**
 * @file The message under a component that a Stop left without a value, with the button that
 * starts it again. A pill like `GraphNodeMessage`, in its own colour.
 */
import SvgButton from '@/components/SvgButton.vue'
import SvgIcon from '@/components/SvgIcon.vue'

defineProps<{ message: string; action?: 'Run' | 'Write' | undefined }>()
const emit = defineEmits<{ start: [] }>()
</script>

<template>
  <div class="GraphNodeStoppedMessage">
    <SvgIcon class="icon" name="workflow_stop" />
    <div class="message" v-text="message" />
    <SvgButton
      v-if="action"
      class="startButton"
      name="workflow_play"
      :label="action"
      :title="
        action === 'Run' ?
          'Run the stopped components, writing nothing'
        : 'Write: run this component with its outputs'
      "
      @activate="emit('start')"
      @keydown.space.stop
    />
  </div>
</template>

<style scoped>
.GraphNodeStoppedMessage {
  display: flex;
  height: 24px;
  padding: 0 8px;
  align-items: center;
  gap: 6px;
  font-weight: 800;
  white-space: nowrap;
  border-radius: var(--radius-full);
  color: var(--color-text-inversed);
  background-color: var(--color-stopped);
  line-height: 20px;
  pointer-events: none;
}

.GraphNodeStoppedMessage .startButton {
  --button-padding: 0 8px 0 4px;
  height: 18px;
  margin: 0 -4px 0 2px;
  background-color: color-mix(in oklab, currentColor, transparent 80%);
  pointer-events: auto;

  &:hover,
  &:focus-visible,
  &:active {
    background-color: color-mix(in oklab, currentColor, transparent 65%);
  }
}
</style>

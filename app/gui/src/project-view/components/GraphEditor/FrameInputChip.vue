<script setup lang="ts">
import { useResizeObserver } from '@/composables/events'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { ref, watch } from 'vue'

/**
 * An input chip of a function frame: one of the lambda's parameters (or the `return` chip, which
 * is styled like them). It is as wide as its name, and reports its width (in scene px) so the
 * frame is laid out around it.
 */
withDefaults(defineProps<{ name: string; testId?: string }>(), { testId: 'frame-input' })
const emit = defineEmits<{ measured: [width: number] }>()

const navigator = injectGraphNavigator(true)
const root = ref<HTMLElement>()
const sizeClientPx = useResizeObserver(root, false)
// The observer reports client px; a change of scale alone does not resize the element, so the scale
// is sampled when a resize is observed (as `GraphNode` does).
watch(
  sizeClientPx,
  (size) => {
    if (!size.isZero()) emit('measured', size.x / (navigator?.scale ?? 1))
  },
  { immediate: true },
)
</script>

<template>
  <div ref="root" class="FrameInputChip" :data-testid="testId" v-text="name" />
</template>

<style scoped>
.FrameInputChip {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 48px;
  padding: 0 10px;
  border-radius: 12px;
  background: color-mix(in oklab, var(--node-group-color) 30%, rgb(16, 24, 32));
  border: 1px solid var(--node-group-color);
  color: white;
  font-family: var(--font-code);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
</style>

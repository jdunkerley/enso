<script setup lang="ts">
/** @file "Write All", which is "Stop" while something runs, and "Stopping…" until it has ended. */
import { useNodeExecution } from '$/providers/openedProjects/project/nodeExecution'
import { useRunButton } from '@/components/RunButton/useRunButton'
import LoadingSpinner from '@/components/shared/LoadingSpinner.vue'
import SvgButton from '@/components/SvgButton.vue'
import SvgIcon from '@/components/SvgIcon.vue'
import { resolveAction } from '@/providers/action'
import { computed, ref, watch } from 'vue'

const { runs } = useNodeExecution()
const writeAll = resolveAction('graph.recomputeAll')
const { shown, clock } = useRunButton(() => runs.phase)

const label = computed(() => {
  if (shown.value === 'idle') return 'Write All'
  if (shown.value === 'running') return 'Stop'
  return clock.value ? `Stopping… ${clock.value}` : 'Stopping…'
})
// Without the clock, which would be read out every second.
const name = computed(() => {
  if (shown.value === 'stopping') return 'Stopping… Waiting for code that cannot be interrupted'
  return label.value
})

/** What a screen reader is told of a Stop, which the button's changing name does not announce. */
const announcement = ref('')
watch(shown, (state, before) => {
  if (state === 'stopping') announcement.value = 'Stopping'
  else announcement.value = before === 'stopping' ? 'Stopped' : ''
})

function activate() {
  if (shown.value === 'running') runs.stop()
  // A second press before the button has changed does nothing.
  else if (shown.value === 'idle' && runs.phase === 'idle') writeAll.action()
}
</script>

<template>
  <SvgButton
    class="RunButton redButton"
    :class="shown"
    :title="name"
    :aria-disabled="shown === 'stopping'"
    data-testid="action:graph.recomputeAll"
    @activate="activate"
    @keydown.space.stop
  >
    <LoadingSpinner v-if="shown === 'stopping'" :size="16" phase="loading-medium" />
    <SvgIcon v-else :name="shown === 'running' ? 'workflow_stop' : 'workflow_play'" />
    <span class="labels">
      <span v-text="label" />
      <!-- The button is always as wide as its widest state, so that nothing beside it moves. -->
      <span class="widest" aria-hidden="true">Stopping… 00:00</span>
    </span>
  </SvgButton>
  <span class="announcement" role="status" v-text="announcement" />
</template>

<style scoped>
.RunButton {
  justify-content: flex-start;
  padding: 4px 8px;
  margin: -4px;
  gap: 6px;
  font-variant-numeric: tabular-nums;
}

.labels {
  display: grid;
  text-align: left;

  > * {
    grid-area: 1 / 1;
  }
}

.widest {
  visibility: hidden;
}

.running > .SvgIcon {
  color: #ba4c40;
}

.stopping {
  opacity: 0.65;
  cursor: default;
}

.announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

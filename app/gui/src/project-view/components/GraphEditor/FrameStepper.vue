<script setup lang="ts">
import { nextTick, ref } from 'vue'

/**
 * Picks which call of a function frame's body is sampled: previous, next, or a typed number. The
 * calls are numbered from 1.
 */
const props = defineProps<{
  call: number
  /**
   * How many calls the engine counted: the last count it reported, kept while the answer to a new
   * selection is awaited. Undefined when it never reported one: there is nothing to step through.
   */
  totalCalls: number | undefined
}>()
const emit = defineEmits<{ 'update:call': [call: number] }>()

const typing = ref(false)
// A number input's `v-model` gives a number, or '' when it is empty.
const typed = ref<number | string>('')
const input = ref<HTMLInputElement>()

function clamp(call: number) {
  return Math.max(1, Math.min(props.totalCalls ?? 1, Math.round(call)))
}

function select(call: number) {
  const next = clamp(call)
  if (next !== props.call) emit('update:call', next)
}

async function startTyping() {
  typed.value = props.call
  typing.value = true
  await nextTick()
  input.value?.focus()
  input.value?.select()
}

function commitTyped() {
  if (!typing.value) return
  typing.value = false
  const text = String(typed.value).trim()
  const call = Number(text)
  if (text !== '' && Number.isFinite(call)) select(call)
}
</script>

<template>
  <!-- Enter and Space on a button activate it, and go no further: the graph's shortcuts (Enter opens
       the component browser) are not for a key pressed here. -->
  <div
    class="FrameStepper"
    data-testid="frame-stepper"
    @pointerdown.stop
    @click.stop
    @keydown.enter.stop
    @keydown.space.stop
  >
    <button
      class="step"
      aria-label="Previous call"
      :disabled="totalCalls == null || call <= 1"
      @click="select(call - 1)"
      v-text="'‹'"
    />
    <input
      v-if="typing"
      ref="input"
      v-model="typed"
      class="callInput"
      type="number"
      min="1"
      :max="totalCalls"
      aria-label="Call number"
      @keydown.enter.stop="commitTyped"
      @keydown.escape.stop="typing = false"
      @blur="commitTyped"
    />
    <span
      v-else-if="totalCalls == null"
      class="callText"
      data-testid="frame-call"
      v-text="'no samples'"
    />
    <button
      v-else
      class="callText"
      data-testid="frame-call"
      title="Type a call number"
      @click="startTyping"
      v-text="call > totalCalls ? `call ${call} not run` : `call ${call} of ${totalCalls}`"
    />
    <button
      class="step"
      aria-label="Next call"
      :disabled="totalCalls == null || call >= totalCalls"
      @click="select(call + 1)"
      v-text="'›'"
    />
  </div>
</template>

<style scoped>
.FrameStepper {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 2px;
  border-radius: 12px;
  /* Quiet: plain text in the frame's own colour, no background of its own. */
  color: var(--frame-text-color);
  font-size: 12px;
  pointer-events: auto;
  transition: color 0.1s;
  &:hover,
  &:focus-within {
    color: var(--frame-text-color-active);
  }
  white-space: nowrap;
}

button {
  color: inherit;
  padding: 0 4px;
  border-radius: 8px;
  &:disabled {
    opacity: 0.4;
  }
  &:not(:disabled):hover {
    background: color-mix(in oklab, var(--node-group-color) 18%, transparent);
  }
}

.callText {
  padding: 0 4px;
  border-radius: 8px;
}

span.callText {
  font-style: italic;
}

.step {
  font-size: 14px;
  line-height: 1;
}

.callInput {
  width: 48px;
  height: 18px;
  border-radius: 6px;
  border: none;
  padding: 0 4px;
  background: white;
  color: black;
  font-size: 12px;
}
</style>

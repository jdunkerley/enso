/** @file The timing of what the Write All button shows of a run. */
import type { RunPhase } from '$/providers/openedProjects/project/runs'
import { onScopeDispose, readonly, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'

/** A run shorter than this changes nothing, so that the button cannot flicker. */
export const SHOW_STOP_AFTER_MS = 400
/** Once the button has changed, it stays so for at least this long. */
export const KEEP_STOP_FOR_MS = 500
/** A Stop that takes longer than this shows how long it has taken. */
export const SHOW_CLOCK_AFTER_MS = 10_000

/**
 * What the Write All button shows of the runs: `shown` follows the phase late enough not to
 * flicker, and `clock` is the time a long Stop has taken, as `m:ss`.
 */
export function useRunButton(phase: MaybeRefOrGetter<RunPhase>) {
  const shown = ref<RunPhase>('idle')
  const clock = ref<string>()
  let shownSince = 0
  let showTimer: ReturnType<typeof setTimeout> | undefined
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let clockTimer: ReturnType<typeof setInterval> | undefined

  function show(state: RunPhase) {
    if (shown.value === 'idle') shownSince = Date.now()
    shown.value = state
  }

  function startClock() {
    const since = Date.now()
    clockTimer = setInterval(() => {
      const elapsed = Date.now() - since
      if (elapsed < SHOW_CLOCK_AFTER_MS) return
      const seconds = Math.floor(elapsed / 1000)
      clock.value = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    }, 1000)
  }

  function stopClock() {
    clearInterval(clockTimer)
    clockTimer = undefined
    clock.value = undefined
  }

  watch(
    () => toValue(phase),
    (phase) => {
      clearTimeout(hideTimer)
      if (phase === 'stopping') {
        clearTimeout(showTimer)
        showTimer = undefined
        show('stopping')
        startClock()
        return
      }
      stopClock()
      if (phase === 'running') {
        if (shown.value !== 'idle') show('running')
        else showTimer ??= setTimeout(() => show('running'), SHOW_STOP_AFTER_MS)
        return
      }
      clearTimeout(showTimer)
      showTimer = undefined
      if (shown.value === 'idle') return
      const left = shownSince + KEEP_STOP_FOR_MS - Date.now()
      if (left <= 0) shown.value = 'idle'
      else hideTimer = setTimeout(() => (shown.value = 'idle'), left)
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    clearTimeout(showTimer)
    clearTimeout(hideTimer)
    stopClock()
  })

  return { shown: readonly(shown), clock: readonly(clock) }
}

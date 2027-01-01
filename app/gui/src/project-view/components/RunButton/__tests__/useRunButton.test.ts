/**
 * @file What the button shows of a run: "Stop" only for a run longer than 0.4 s, then for at least
 * 0.5 s, and a clock when stopping takes more than 10 s.
 */
import { createRunModel } from '$/providers/openedProjects/project/runs'
import { useRunButton } from '@/components/RunButton/useRunButton'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

async function button() {
  const runs = createRunModel(async () => true)
  const state = effectScope().run(() => useRunButton(() => runs.phase))!
  /** Let the watchers see the model, then let `ms` go by. */
  const after = async (ms: number) => {
    await nextTick()
    await vi.advanceTimersByTimeAsync(ms)
  }
  return { runs, state, after }
}

test('a run that ends within 0.4 s changes nothing', async () => {
  const { runs, state, after } = await button()
  runs.engineStarted()
  await after(399)
  expect(state.shown.value).toBe('idle')
  runs.engineEnded({ wasStopped: false })
  await after(1000)
  expect(state.shown.value).toBe('idle')
})

test('a longer run shows Stop after 0.4 s, and for at least 0.5 s', async () => {
  const { runs, state, after } = await button()
  runs.engineStarted()
  await after(400)
  expect(state.shown.value).toBe('running')
  await after(50)
  runs.engineEnded({ wasStopped: false })
  await after(449)
  expect(state.shown.value).toBe('running')
  await after(1)
  expect(state.shown.value).toBe('idle')
})

test('a run that ends after Stop was shown long enough goes back at once', async () => {
  const { runs, state, after } = await button()
  runs.engineStarted()
  await after(2000)
  runs.engineEnded({ wasStopped: false })
  await after(0)
  expect(state.shown.value).toBe('idle')
})

test('a new run right after an end keeps Stop, without a blink', async () => {
  const { runs, state, after } = await button()
  runs.engineStarted()
  await after(450)
  runs.engineEnded({ wasStopped: false })
  await after(100)
  runs.engineStarted()
  await after(1000)
  expect(state.shown.value).toBe('running')
})

test('stopping shows at once, with a clock after 10 s that stops with the run', async () => {
  const { runs, state, after } = await button()
  runs.engineStarted()
  // A Stop from a component's menu, before the button showed it.
  await after(100)
  runs.stop()
  await after(0)
  expect(state.shown.value).toBe('stopping')
  await after(9_999)
  expect(state.clock.value).toBeUndefined()
  await after(1)
  expect(state.clock.value).toBe('0:10')
  await after(54_000)
  expect(state.clock.value).toBe('1:04')
  runs.engineEnded({ wasStopped: false })
  await after(0)
  expect(state.shown.value).toBe('idle')
  expect(state.clock.value).toBeUndefined()
})

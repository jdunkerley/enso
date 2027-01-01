/** @file The Write All button: what it says and does as something runs, and as it is stopped. */
import { provideNodeExecution } from '$/providers/openedProjects/project/nodeExecution'
import { createRunModel } from '$/providers/openedProjects/project/runs'
import { mountWithProviders } from '$/utils/testing/mountWithProviders'
import RunButton from '@/components/RunButton/RunButton.vue'
import { initializeActions, registerHandlers } from '@/providers/action'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: false }))
afterEach(() => void vi.useRealTimers())

async function mount() {
  const requestStop = vi.fn(async () => true)
  const write = vi.fn()
  const runs = createRunModel(requestStop)
  const Host = defineComponent(() => {
    provideNodeExecution({ runs } as never)
    registerHandlers({ 'graph.recomputeAll': { action: write } }, initializeActions())
    return () => h(RunButton)
  })
  await mountWithProviders(Host)
  const button = () => document.querySelector<HTMLButtonElement>('button')!
  const announced = () => document.querySelector('[role="status"]')!.textContent
  const after = async (ms: number) => {
    await nextTick()
    await vi.advanceTimersByTimeAsync(ms)
  }
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync })
  return { runs, write, requestStop, button, announced, after, user }
}

const label = (button: HTMLButtonElement) =>
  button.querySelector('.labels > :first-child')!.textContent

test('is "Write All", and writes when pressed or entered from the keyboard', async () => {
  const { write, button, user } = await mount()
  expect(label(button())).toBe('Write All')
  expect(button().getAttribute('aria-label')).toBe('Write All')
  button().click()
  button().focus()
  await user.keyboard('{Enter}')
  expect(write).toHaveBeenCalledTimes(2)
})

test('a second press before it changed does nothing; after, it stops', async () => {
  const { runs, write, requestStop, button, after } = await mount()
  runs.engineStarted()
  await after(100)
  button().click()
  expect(write).not.toHaveBeenCalled()
  expect(requestStop).not.toHaveBeenCalled()
  await after(300)
  expect(label(button())).toBe('Stop')
  button().click()
  expect(requestStop).toHaveBeenCalledOnce()
})

test('says it is stopping until the run ended, and tells a screen reader', async () => {
  const { runs, requestStop, button, announced, after } = await mount()
  runs.engineStarted()
  await after(400)
  button().click()
  await after(0)
  expect(label(button())).toBe('Stopping…')
  expect(button().getAttribute('aria-disabled')).toBe('true')
  expect(button().getAttribute('aria-label')).toContain('cannot be interrupted')
  expect(announced()).toBe('Stopping')
  // It can be focused still, and a press does nothing.
  button().click()
  expect(requestStop).toHaveBeenCalledOnce()
  await after(64_000)
  expect(label(button())).toBe('Stopping… 1:04')
  runs.engineEnded({ wasStopped: false })
  await after(0)
  expect(label(button())).toBe('Write All')
  expect(announced()).toBe('Stopped')
})

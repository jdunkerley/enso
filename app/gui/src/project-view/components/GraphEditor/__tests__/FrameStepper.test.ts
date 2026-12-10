import FrameStepper from '@/components/GraphEditor/FrameStepper.vue'
import { mount } from '@vue/test-utils'
import { expect, test } from 'vitest'

function stepper(call: number, totalCalls: number | undefined) {
  return mount(FrameStepper, { props: { call, totalCalls } })
}

const previous = (wrapper: ReturnType<typeof stepper>) =>
  wrapper.get('button[aria-label="Previous call"]')
const next = (wrapper: ReturnType<typeof stepper>) => wrapper.get('button[aria-label="Next call"]')

test('shows the call and the total', () => {
  expect(stepper(2, 3).text()).toContain('call 2 of 3')
  expect(stepper(1, undefined).text()).toContain('call 1 of …')
})

test('previous and next step by one, and are disabled at the ends', async () => {
  const middle = stepper(2, 3)
  await previous(middle).trigger('click')
  await next(middle).trigger('click')
  expect(middle.emitted('update:call')).toEqual([[1], [3]])

  expect(previous(stepper(1, 3)).attributes('disabled')).toBeDefined()
  expect(next(stepper(3, 3)).attributes('disabled')).toBeDefined()
  // Until the engine reports a total, there is no last call.
  expect(next(stepper(3, undefined)).attributes('disabled')).toBeUndefined()
})

test('a typed number picks the call, clamped to the calls there are', async () => {
  const wrapper = stepper(1, 5)
  const type = async (text: string) => {
    await wrapper.get('[data-testid="frame-call"]').trigger('click')
    const input = wrapper.get('input[aria-label="Call number"]')
    await input.setValue(text)
    await input.trigger('keydown', { key: 'Enter' })
  }
  await type('4')
  await type('9')
  await type('0')
  expect(wrapper.emitted('update:call')).toEqual([[4], [5]])
  expect(wrapper.find('input').exists()).toBe(false)
})

test('Escape leaves the call as it was', async () => {
  const wrapper = stepper(2, 5)
  await wrapper.get('[data-testid="frame-call"]').trigger('click')
  const input = wrapper.get('input[aria-label="Call number"]')
  await input.setValue('4')
  await input.trigger('keydown', { key: 'Escape' })
  expect(wrapper.emitted('update:call')).toBeUndefined()
})

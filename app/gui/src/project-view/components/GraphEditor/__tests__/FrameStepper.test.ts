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
})

test('with no total known there are no samples to step through', async () => {
  const wrapper = stepper(2, undefined)
  expect(wrapper.text()).toContain('no samples')
  expect(wrapper.text()).not.toContain('call 2')
  expect(previous(wrapper).attributes('disabled')).toBeDefined()
  expect(next(wrapper).attributes('disabled')).toBeDefined()
  // The label takes no typed call number either.
  await wrapper.get('[data-testid="frame-call"]').trigger('click')
  expect(wrapper.find('input').exists()).toBe(false)
  expect(wrapper.emitted('update:call')).toBeUndefined()
})

test('previous and next step by one, and are disabled at the ends', async () => {
  const middle = stepper(2, 3)
  await previous(middle).trigger('click')
  await next(middle).trigger('click')
  expect(middle.emitted('update:call')).toEqual([[1], [3]])

  expect(previous(stepper(1, 3)).attributes('disabled')).toBeDefined()
  expect(next(stepper(3, 3)).attributes('disabled')).toBeDefined()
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

test('a call beyond the count (a count cut short by a failure) is said not to have run, and can be left', async () => {
  const wrapper = stepper(5, 2)
  // The selection is what the label says, not the nearest call there is: that it did not run.
  expect(wrapper.text()).toContain('call 5 not run')
  // There is no next call; the previous one is a change of the selection (to the last counted).
  expect(next(wrapper).attributes('disabled')).toBeDefined()
  expect(previous(wrapper).attributes('disabled')).toBeUndefined()
  await previous(wrapper).trigger('click')
  expect(wrapper.emitted('update:call')).toEqual([[2]])
  // Typing the last counted call picks it, though it is the call the label's clamp would show.
  await wrapper.get('[data-testid="frame-call"]').trigger('click')
  const input = wrapper.get('input[aria-label="Call number"]')
  await input.setValue('2')
  await input.trigger('keydown', { key: 'Enter' })
  expect(wrapper.emitted('update:call')).toEqual([[2], [2]])
})

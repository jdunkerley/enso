import FrameFailedChip from '@/components/GraphEditor/FrameFailedChip.vue'
import { mount } from '@vue/test-utils'
import { expect, test } from 'vitest'

const chip = (count: number) => mount(FrameFailedChip, { props: { count } })

test('reads `1 failed` for one failed call and `2 failed` for two', () => {
  expect(chip(1).text()).toBe('1 failed')
  expect(chip(2).text()).toBe('2 failed')
  expect(chip(14).text()).toBe('14 failed')
})

test('is display only: it has no button and takes no pointer input', () => {
  const wrapper = chip(3)
  expect(wrapper.find('button').exists()).toBe(false)
  expect(wrapper.attributes('data-testid')).toBe('frame-failed')
  expect(wrapper.attributes('title')).toContain('3')
})

test('a count kept while the answer to a step is awaited is dimmed', () => {
  const wrapper = mount(FrameFailedChip, { props: { count: 2, pending: true } })
  expect(wrapper.text()).toBe('2 failed')
  expect(wrapper.classes()).toContain('pending')
  expect(chip(2).classes()).not.toContain('pending')
})

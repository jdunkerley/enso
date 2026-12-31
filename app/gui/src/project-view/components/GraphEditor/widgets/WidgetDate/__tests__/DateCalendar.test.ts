/** @file The calendar alone: it opens on the shown month, marks the selected day and emits picks. */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ConfigProvider } from 'reka-ui'
import { afterEach, describe, expect, test } from 'vitest'
import { h } from 'vue'
import DateCalendar from '../DateCalendar.vue'

let mounted: VueWrapper | undefined
afterEach(() => mounted?.unmount())

const day = (n: number) =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-reka-calendar-cell-trigger]')).find(
    (el) => el.textContent?.trim() === String(n) && !el.hasAttribute('data-outside-view'),
  )!

const props = {
  selected: { year: 2020, month: 1, day: 15 },
  shown: { year: 2020, month: 1, day: 15 },
}

describe('the calendar', () => {
  test('opens on the shown month and marks the selected day', async () => {
    mounted = mount(DateCalendar, { props, attachTo: document.body })
    await flushPromises()
    expect(document.querySelector('.heading')?.textContent).toContain('2020')
    expect(day(15).hasAttribute('data-selected')).toBe(true)
  })

  test('its weeks start on Sunday, in a locale whose weeks start on Monday too', async () => {
    mounted = mount(
      () => h(ConfigProvider, { locale: 'en-GB' }, { default: () => h(DateCalendar, props) }),
      { attachTo: document.body },
    )
    await flushPromises()
    const firstDays = Array.from(document.querySelectorAll('tbody tr'), (week) =>
      week.querySelector('[data-value]')?.getAttribute('data-value'),
    )
    expect(firstDays.slice(0, 2)).toEqual(['2019-12-29', '2020-01-05'])
  })

  test('a click emits the day, the selected one included', async () => {
    mounted = mount(DateCalendar, { props, attachTo: document.body })
    await flushPromises()
    day(20).click()
    await flushPromises()
    day(15).click()
    await flushPromises()
    expect(mounted.emitted('pick')).toEqual([
      [{ year: 2020, month: 1, day: 20 }],
      [{ year: 2020, month: 1, day: 15 }],
    ])
  })

  test('focusDay puts the keyboard on the selected day', async () => {
    mounted = mount(DateCalendar, { props, attachTo: document.body })
    await flushPromises()
    ;(mounted.vm as unknown as { focusDay(): void }).focusDay()
    expect(document.activeElement).toBe(day(15))
  })
})

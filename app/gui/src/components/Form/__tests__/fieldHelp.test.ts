/**
 * @file A field's `help`: an (i) beside the label that opens on hover, keyboard focus and click,
 * and a hidden text the control names in `aria-describedby`.
 */
import {
  mountWithProviders,
  usePrimitiveTestEnvironment,
} from '$/components/__tests__/mountWithProviders'
import Form from '$/components/Form/Form.vue'
import { provideHelpSearch } from '$/components/Form/helpSearch'
import Input from '$/components/Inputs/Input.vue'
import Password from '$/components/Inputs/Password.vue'
import Switch from '$/components/Switch/Switch.vue'
import { useText } from '$/providers/text'
import userEvent from '@testing-library/user-event'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, test, vi } from 'vitest'
import { defineComponent, h, type VNodeChild } from 'vue'
import { z } from 'zod'

usePrimitiveTestEnvironment()
const { getText } = useText()

const HELP = 'Join operators into single symbols.'

function mountInForm(fields: () => VNodeChild, search?: (help: string) => boolean) {
  const Host = defineComponent(() => {
    if (search) provideHelpSearch(() => search)
    return () =>
      h(
        Form,
        {
          schema: z.object({ toggle: z.boolean(), token: z.string() }),
          defaultValues: { toggle: false, token: '' },
        },
        { default: fields },
      )
  })
  mountWithProviders(() => h(Host))
}

const element = <T extends Element>(selector: string) => {
  const found = document.querySelector<T>(selector)
  expect(found, selector).not.toBeNull()
  return found!
}
const helpButton = (subject: string) =>
  element<HTMLButtonElement>(`button[aria-label="${getText('aboutSetting', subject)}"]`)
const describedTexts = (control: Element) =>
  (control.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim())
const popover = () => document.querySelector('[role="dialog"]')

const switchWithHelp = () =>
  h(Switch, { name: 'toggle', label: 'Ligatures', help: HELP, description: 'Read-only code.' })

describe('a switch with help', () => {
  test('is described by the help and the visible text, and named by its label alone', async () => {
    mountInForm(switchWithHelp)
    await flushPromises()
    const input = element<HTMLInputElement>('input[role="switch"]')
    expect(describedTexts(input)).toEqual(['Read-only code.', HELP])
    // The (i) is in no label, so neither its name nor its press reaches the switch.
    expect([...(input.labels ?? [])].map((label) => label.textContent?.trim())).toEqual([
      'Ligatures',
    ])
    expect(helpButton('Ligatures').closest('label')).toBeNull()
  })

  test('keeps the help hidden until the (i) is pressed, which leaves the switch alone', async () => {
    mountInForm(switchWithHelp)
    const user = userEvent.setup()
    await flushPromises()
    const hidden = () => document.getElementById(helpId())
    const helpId = () =>
      element('input[role="switch"]').getAttribute('aria-describedby')!.split(' ').at(-1)!
    expect(hidden()?.hidden).toBe(true)
    expect(popover()).toBeNull()

    await user.click(helpButton('Ligatures'))
    await flushPromises()
    expect(popover()?.textContent).toContain(HELP)
    expect(helpButton('Ligatures').getAttribute('aria-expanded')).toBe('true')
    expect(element<HTMLInputElement>('input[role="switch"]').checked).toBe(false)

    await user.click(helpButton('Ligatures'))
    await vi.waitFor(() => expect(popover()).toBeNull())
  })

  test('opens the (i) on hover, and closes it when the pointer leaves', async () => {
    mountInForm(switchWithHelp)
    const user = userEvent.setup()
    await flushPromises()
    await user.hover(helpButton('Ligatures'))
    await vi.waitFor(() => expect(popover()?.textContent).toContain(HELP))
    await user.unhover(helpButton('Ligatures'))
    await vi.waitFor(() => expect(popover()).toBeNull())
  })

  test('keeps a pressed (i) open when the pointer leaves, until Escape', async () => {
    mountInForm(switchWithHelp)
    const user = userEvent.setup()
    await flushPromises()
    await user.click(helpButton('Ligatures'))
    await user.unhover(helpButton('Ligatures'))
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(popover()?.textContent).toContain(HELP)
    await user.keyboard('{Escape}')
    await vi.waitFor(() => expect(popover()).toBeNull())
  })

  test('opens the (i) when the keyboard reaches it, and Escape closes it there', async () => {
    mountInForm(switchWithHelp)
    const user = userEvent.setup()
    await flushPromises()
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(helpButton('Ligatures'))
    await vi.waitFor(() => expect(popover()?.textContent).toContain(HELP))
    await user.keyboard('{Escape}')
    await vi.waitFor(() => expect(popover()).toBeNull())
    expect(document.activeElement).toBe(helpButton('Ligatures'))
  })
})

describe.each([
  ['a text field', Input],
  ['a password field', Password],
])('%s with help', (_, Field) => {
  const field = () => h(Field, { name: 'token', label: 'Token', help: HELP })

  test('is described by the help, and named and focused by its label', async () => {
    mountInForm(field)
    const user = userEvent.setup()
    await flushPromises()
    const input = element<HTMLInputElement>('input[name="token"]')
    expect(describedTexts(input)).toEqual([HELP])
    const labels = [...(input.labels ?? [])]
    expect(labels.map((label) => label.textContent?.trim())).toEqual(['Token'])
    await user.click(labels[0]!)
    expect(document.activeElement).toBe(input)
  })

  test('does not draw the help inside the field', async () => {
    mountInForm(field)
    await flushPromises()
    const input = element('input[name="token"]')
    expect(input.closest('[data-testid="input"]')?.parentElement?.textContent ?? '').not.toContain(
      HELP,
    )
  })
})

test('a help the search is after shows in place', async () => {
  mountInForm(switchWithHelp, (help) => help === HELP)
  await flushPromises()
  const input = element('input[role="switch"]')
  const help = document.getElementById(input.getAttribute('aria-describedby')!.split(' ').at(-1)!)
  expect(help?.hidden).toBe(false)
  expect(help?.textContent?.trim()).toBe(HELP)
})

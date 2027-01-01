import ToolbarOverflowMenu from '@/components/GraphEditor/GraphVisualization/ToolbarOverflowMenu.vue'
import type { ToolbarItem } from '@/components/visualizations/toolbar'
import userEvent from '@testing-library/user-event'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ref } from 'vue'

const onClick = vi.fn()
const toggle = ref(true)
const selected = ref('plain')
const ITEMS: ToolbarItem[] = [
  { icon: 'select', title: 'Enable Selection', toggle },
  { icon: 'add', title: 'Make a component', onClick },
  { icon: 'zoom', title: 'Zoom', onClick, disabled: () => true },
  {
    selected,
    title: 'Text Display Options',
    options: {
      plain: { icon: 'paragraph', label: 'Plain' },
      wrap: { icon: 'paragraph', label: 'Wrapped' },
      gone: { icon: 'paragraph', label: 'Never listed', hidden: true },
    },
  },
]

let portalRoot: HTMLElement
beforeEach(() => {
  portalRoot = document.createElement('div')
  portalRoot.id = 'enso-portal-root'
  document.body.appendChild(portalRoot)
})
enableAutoUnmount(afterEach)
afterEach(() => portalRoot.remove())

const byRole = (role: string) => [...portalRoot.querySelectorAll<HTMLElement>(`[role="${role}"]`)]
const texts = (elements: HTMLElement[]) => elements.map((element) => element.textContent?.trim())

test('a menu shows each item in the state its button has, and works it', async () => {
  const documentClicked = vi.fn()
  document.addEventListener('click', documentClicked)
  const wrapper = mount(ToolbarOverflowMenu, { props: { items: ITEMS }, attachTo: document.body })
  const user = userEvent.setup()
  const open = async () => {
    wrapper.find('button').element.focus()
    await user.keyboard('{Enter}')
    await flushPromises()
  }

  expect(wrapper.find('button').attributes('aria-label')).toBe('More visualization tools')
  await open()
  const [checkbox] = byRole('menuitemcheckbox')
  expect(checkbox!.getAttribute('aria-checked')).toBe('true')
  const [make, zoom, picker] = byRole('menuitem')
  expect(zoom!.getAttribute('aria-disabled')).toBe('true')
  expect(picker!.getAttribute('aria-label')).toBe('Text Display Options')

  await user.click(checkbox!)
  expect(toggle.value).toBe(false)
  await open()
  await user.click(byRole('menuitem')[0]!)
  expect(make!.textContent).toContain('Make a component')
  expect(onClick).toHaveBeenCalledOnce()

  await open()
  byRole('menuitem')[2]!.focus()
  await user.keyboard('{ArrowRight}')
  await flushPromises()
  expect(texts(byRole('menuitemradio'))).toEqual(['Plain', 'Wrapped'])
  expect(byRole('menuitemradio')[0]!.getAttribute('aria-checked')).toBe('true')
  await user.keyboard('{ArrowDown}{Enter}')
  expect(selected.value).toBe('wrap')

  // A visualization drops its selection on a click of the document: the menu's must not reach it.
  expect(documentClicked).not.toHaveBeenCalled()
  document.removeEventListener('click', documentClicked)
})

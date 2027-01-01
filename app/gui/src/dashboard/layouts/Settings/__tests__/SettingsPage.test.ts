/**
 * @file The Vue settings page's shell: the sidebar, the `SettingsTab` query parameter (deep links,
 * invalid values), the search and the contributed sections; the cloud's tabs are gone.
 */
import SettingsTabType from '$/configurations/settingsTabs'
import type * as QueryParamsModule from '$/providers/queryParams'
import { useSettingsContext } from '$/providers/settingsContext'
import {
  contributeSettingsSections,
  loadSettingsContributions,
  resetSettingsContributions,
} from '$/providers/settingsContributions'
import { useText } from '$/providers/text'
import LocalStorage from '$/utils/LocalStorage'
import { mountWithProviders } from '$/utils/testing/mountWithProviders'
import userEvent from '@testing-library/user-event'
import { flushPromises } from '@vue/test-utils'
import { EmailAddress, Path, UserId, type User } from 'enso-common/src/services/Backend'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { h } from 'vue'
import { z } from 'zod'
import SettingsPage from '../SettingsPage.vue'
import { required } from './dom'

const USER: User = {
  userId: UserId('user-1'),
  name: 'user name',
  email: EmailAddress('user@example.com'),
}

const auth = vi.hoisted(() => {
  const value: { session: unknown } = {
    session: {
      email: 'local@enso.localhost',
      user: { userId: 'user-local', name: 'Offline', email: 'local@enso.localhost' },
    },
  }
  return value
})
const backends = vi.hoisted(() => ({ hasLocalBackend: true }))

vi.mock('$/providers/auth', () => ({ useAuth: () => auth }))
// The global store keeps the first router it sees; each test has its own.
vi.mock('$/providers/queryParams', async (importOriginal) => {
  const original = await importOriginal<typeof QueryParamsModule>()
  return { ...original, useQueryParams: () => original.createQueryParams() }
})
vi.mock('$/providers/backends', async () => {
  const { mockBackends } = await import('$/utils/testing/mountWithProviders')
  return {
    useBackends: () =>
      mockBackends({
        localBackend: backends.hasLocalBackend ? { rootPath: () => Path('/projects') } : null,
      }),
  }
})
// Each test draws the whole page, the keyboard shortcuts tab included, so it takes seconds, and more
// on a busy machine: the same limit as `KeyboardShortcutsSettingsSection.test.ts`.
vi.setConfig({ testTimeout: 30_000 })

const { getText } = useText()
const TAB_PARAM = 'cloud-ide_SettingsTab'

/** A contributed entry, showing what it reads from the settings context. */
const ContributedEntry = () =>
  h('p', { 'data-testid': 'contributed' }, `hello ${useSettingsContext().value.user.name}`)

beforeAll(() => {
  // `App.vue` registers it, which every page of the app loads first.
  LocalStorage.registerKey('preferredTimeZone', { schema: z.string() })
})

beforeEach(async () => {
  // The local session: the only one there is.
  auth.session = { user: USER, email: USER.email }
  backends.hasLocalBackend = true
  contributeSettingsSections(SettingsTabType.local, () =>
    Promise.resolve([
      {
        nameId: 'userAccountSettingsSection',
        entries: [
          {
            type: 'custom',
            aliasesId: 'profilePictureSettingsCustomEntryAliases',
            component: ContributedEntry,
          },
        ],
      },
    ]),
  )
  await loadSettingsContributions()
})

afterEach(() => {
  resetSettingsContributions()
})

const sidebar = () =>
  required(document.querySelectorAll(`[aria-label="${getText('settingsSidebarLabel')}"]`)[0])
const sidebarTabs = () =>
  [...sidebar().querySelectorAll('button')].map((button) => button.textContent.trim())
const sidebarButton = (name: string) =>
  required(
    [...sidebar().querySelectorAll<HTMLElement>('button')].find(
      (button) => button.textContent.trim() === name,
    ),
  )
const headings = () =>
  [...document.querySelectorAll('[data-testid="settings-panel"] main h2')].map((heading) =>
    heading.textContent.trim(),
  )
const searchBox = () => required(document.querySelector<HTMLInputElement>('input[type="search"]'))

describe('SettingsPage', () => {
  test('lists the visible tabs in their groups, and opens the Local tab', async () => {
    await mountWithProviders(SettingsPage)
    expect(sidebarTabs()).toEqual([
      getText('localSettingsTab'),
      getText('appearanceSettingsTab'),
      getText('keyboardShortcutsSettingsTab'),
    ])
    expect([...sidebar().querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual([
      getText('generalSettingsTabSection'),
      getText('lookAndFeelSettingsTabSection'),
    ])
    expect(document.querySelector('h1.flex')?.textContent).toContain(getText('settingsPageTitle'))
    expect(sidebarButton(getText('localSettingsTab')).className).toContain('bg-white')
    expect(document.querySelector('[data-testid="contributed"]')?.textContent).toBe(
      'hello user name',
    )
    // There is no Account tab: the local user has no account settings.
    expect(headings()[0]).toBe(getText('localSettingsSection'))
  })

  test('hides the Local tab without a local backend, and opens the first tab left', async () => {
    backends.hasLocalBackend = false
    await mountWithProviders(SettingsPage)
    expect(sidebarTabs()).not.toContain(getText('localSettingsTab'))
    expect(sidebarButton(getText('appearanceSettingsTab')).className).toContain('bg-white')
  })

  test('opens the tab a link names', async () => {
    await mountWithProviders(SettingsPage, {
      route: `/settings?${TAB_PARAM}=${encodeURIComponent('"keyboard-shortcuts"')}`,
    })
    expect(sidebarButton(getText('keyboardShortcutsSettingsTab')).className).toContain('bg-white')
    expect(headings()).toEqual([getText('keyboardShortcutsSettingsSection')])
  })

  test('keeps the current tab in the query, without it for the Local tab', async () => {
    const { router } = await mountWithProviders(SettingsPage, { route: '/settings' })
    const user = userEvent.setup()
    await user.click(sidebarButton(getText('appearanceSettingsTab')))
    await flushPromises()
    expect(router.currentRoute.value.query[TAB_PARAM]).toBe('"appearance"')
    expect(headings()).toEqual([getText('codeSettingsSection')])
    await user.click(sidebarButton(getText('localSettingsTab')))
    await flushPromises()
    expect(router.currentRoute.value.query[TAB_PARAM]).toBeUndefined()
  })

  test('drops an invalid tab from the query, and shows the Local tab', async () => {
    const { router } = await mountWithProviders(SettingsPage, {
      route: `/settings?${TAB_PARAM}=${encodeURIComponent('"no-such-tab"')}`,
    })
    await flushPromises()
    expect(router.currentRoute.value.query[TAB_PARAM]).toBeUndefined()
    expect(sidebarButton(getText('localSettingsTab')).className).toContain('bg-white')
  })

  test('the search finds the words of an explanation, and shows that explanation', async () => {
    await mountWithProviders(SettingsPage)
    const user = userEvent.setup()
    // Only in the explanation of the code ligatures setting.
    await user.type(searchBox(), 'operators')
    await flushPromises()
    expect(sidebarTabs()).toEqual([getText('appearanceSettingsTab')])
    expect(document.body.textContent).toContain(getText('codeLigaturesSetting'))
    const explanation = () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="help-text"]')].find(
        (text) => text.textContent.trim() === getText('codeLigaturesSettingDescription'),
      )
    expect(explanation()?.hidden).toBe(false)
    // A match on the setting's own name needs no explanation shown.
    await user.clear(searchBox())
    await user.type(searchBox(), 'ligatures')
    await flushPromises()
    expect(explanation()?.hidden).toBe(true)
  })

  test('the search narrows the tabs, sections and entries', async () => {
    await mountWithProviders(SettingsPage)
    const user = userEvent.setup()
    // Each query goes in at once: typed letter by letter, the page renders for every letter, which
    // took most of the test's time and more than its limit on a busy machine.
    async function search(query: string) {
      await user.clear(searchBox())
      await user.paste(query)
      await flushPromises()
    }
    // By an entry's aliases.
    await search('ligatures')
    expect(sidebarTabs()).toEqual([getText('appearanceSettingsTab')])
    expect(headings()).toEqual([getText('codeSettingsSection')])
    expect(document.body.textContent).toContain(getText('codeLigaturesSetting'))
    expect(document.body.textContent).not.toContain(getText('handwrittenCommentsSetting'))
    // By a form input's label.
    await search('root folder')
    expect(sidebarTabs()).toEqual([getText('localSettingsTab')])
    // By a rebindable action's name.
    await search(getText('duplicateShortcut'))
    expect(sidebarTabs()).toContain(getText('keyboardShortcutsSettingsTab'))
    // By a contributed entry's aliases, keeping only that section.
    await search('profile picture')
    expect(sidebarTabs()).toEqual([getText('localSettingsTab')])
    expect(document.querySelector('[data-testid="contributed"]')).not.toBeNull()
    // Nothing.
    await search('zzzz')
    expect(sidebarTabs()).toEqual([])
    expect(document.body.textContent).toContain(getText('noResultsFound'))
  })
})

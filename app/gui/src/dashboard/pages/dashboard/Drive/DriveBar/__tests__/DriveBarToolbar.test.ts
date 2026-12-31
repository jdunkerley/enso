/**
 * @file The Drive bar's New secret button: there with the desktop app's secrets API and a local
 * backend, absent without; it opens the secret dialog, and a created secret's `secret://` path is
 * shown in a toast with a Copy action. And its Update All button, shown in the `Samples` folder.
 */
import type { useUpdateAllButton } from '#/layouts/Drive/samples'
import ModalHost from '$/components/ModalHost/ModalHost.vue'
import { useModals } from '$/providers/modals'
import { useText } from '$/providers/text'
import AssetQuery from '$/utils/AssetQuery'
import { mountWithProviders } from '$/utils/testing/mountWithProviders'
import userEvent from '@testing-library/user-event'
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, h, ref, type ComputedRef, type Ref } from 'vue'
import DriveBarToolbar from '../DriveBarToolbar.vue'

type UpdateAllButton = ReturnType<typeof useUpdateAllButton>
/** The button's state as refs the tests can set; the same names, so a change there shows here. */
type FakeUpdateAll = {
  [Key in keyof UpdateAllButton]: UpdateAllButton[Key] extends ComputedRef<infer Value> ? Ref<Value>
  : UpdateAllButton[Key]
}

const fake = vi.hoisted(() => ({
  createSecret: vi.fn(),
  show: vi.fn(),
  hasBackend: true,
  updateAll: null as FakeUpdateAll | null,
}))

vi.mock('$/providers/backends', async () => {
  const { mockBackends } = await import('$/utils/testing/mountWithProviders')
  return {
    useBackends: () =>
      mockBackends({
        localBackend: fake.hasBackend ? { createSecret: fake.createSecret } : null,
      }),
  }
})
vi.mock('$/providers/toasts', () => ({ useToasts: () => ({ show: fake.show }) }))
vi.mock('#/layouts/Drive/driveView', () => ({
  useDriveView: () => ({
    location: {
      category: { type: 'local' },
      backend: { type: 'local' },
      currentDirectoryId: 'directory-%2Froot',
    },
  }),
}))
vi.mock('$/providers/driveStore', () => ({
  useDriveStore: () => ({ pasteData: null, canDownload: false, state: { selectedAssets: [] } }),
}))
vi.mock('#/layouts/Drive/driveActions', () => ({
  useExportArchive: () => vi.fn(),
  useMutationCallback: () => vi.fn(),
  useNewFolder: () => vi.fn(),
  useNewProject: () => vi.fn(),
  useUploadFiles: () => vi.fn(),
}))
vi.mock('#/layouts/Drive/datalinkActions', () => ({ useNewDatalink: () => vi.fn() }))
vi.mock('#/layouts/AssetSearchBar.vue', () => ({ default: { render: () => null } }))
vi.mock('#/layouts/Drive/samples', () => ({ useUpdateAllButton: () => fake.updateAll }))

const updateAllShown = ref(false)
const updateAllDisabled = ref(false)
const runUpdateAll = vi.fn()

const { getText } = useText()

beforeEach(() => {
  updateAllShown.value = false
  updateAllDisabled.value = false
  fake.updateAll = {
    isShown: updateAllShown,
    isDisabled: updateAllDisabled,
    tooltip: computed(() => (updateAllDisabled.value ? 'Every sample is up to date' : 'Update')),
    run: runUpdateAll,
  }
  fake.hasBackend = true
  fake.createSecret.mockResolvedValue('local:x')
  vi.stubGlobal('api', { ...window.api, secrets: {} })
  useModals().closeAll()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function mountToolbar() {
  await mountWithProviders(() =>
    h('div', [
      h(DriveBarToolbar, { query: AssetQuery.fromString(''), setQuery: () => {} }),
      h(ModalHost),
    ]),
  )
  await flushPromises()
}

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Missing element.')
  return value
}
const newSecretButton = () =>
  document.querySelector<HTMLElement>(`button[aria-label="${getText('newSecret')}"]`)
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const dialogInput = (placeholder: string) =>
  dialog()?.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)
const createButton = () =>
  required(
    [...(dialog()?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent.trim() === getText('create'),
    ),
  )

/** Fill in the open dialog and press Create. */
async function createSecretInDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(required(newSecretButton()))
  await vi.waitFor(() => expect(dialogInput(getText('secretNamePlaceholder'))).toBeTruthy())
  await user.type(required(dialogInput(getText('secretNamePlaceholder'))), 'x')
  await user.type(required(dialogInput(getText('secretValuePlaceholder'))), 'v')
  await user.click(createButton())
  await flushPromises()
}

describe('DriveBarToolbar New secret', () => {
  test('is there with the secrets API', async () => {
    await mountToolbar()
    expect(newSecretButton()).not.toBeNull()
  })

  test('is absent without the secrets API (the browser build)', async () => {
    vi.stubGlobal('api', undefined)
    await mountToolbar()
    expect(newSecretButton()).toBeNull()
  })

  test('is absent without a local backend', async () => {
    fake.hasBackend = false
    await mountToolbar()
    expect(newSecretButton()).toBeNull()
  })

  test('opens the secret dialog', async () => {
    await mountToolbar()
    expect(dialog()).toBeNull()
    await userEvent.setup().click(required(newSecretButton()))
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
  })

  test('creating a secret shows its path in a toast', async () => {
    await mountToolbar()
    await createSecretInDialog(userEvent.setup())
    expect(fake.createSecret).toHaveBeenCalledExactlyOnceWith({
      name: 'x',
      value: 'v',
      parentDirectoryId: null,
    })
    await vi.waitFor(() => expect(fake.show).toHaveBeenCalled())
    expect(fake.show).toHaveBeenCalledWith(
      expect.objectContaining({ props: { path: 'secret://x' } }),
      expect.objectContaining({ type: 'success' }),
    )
  })

  test('a failure is shown as an error toast', async () => {
    fake.createSecret.mockRejectedValue(new Error('no key'))
    await mountToolbar()
    await createSecretInDialog(userEvent.setup())
    await vi.waitFor(() =>
      expect(fake.show).toHaveBeenCalledExactlyOnceWith('no key', { type: 'error' }),
    )
  })
})

describe('DriveBarToolbar Update All', () => {
  const updateAllButton = () =>
    document.querySelector<HTMLElement>('[data-testid="update-all-samples"]')

  test('is absent outside the Samples folder', async () => {
    await mountToolbar()
    expect(updateAllButton()).toBeNull()
  })

  test('is there in the Samples folder, and runs the update', async () => {
    updateAllShown.value = true
    await mountToolbar()
    expect(updateAllButton()?.textContent.trim()).toBe(getText('updateAllSamples'))
    await userEvent.setup().click(required(updateAllButton()))
    expect(runUpdateAll).toHaveBeenCalledOnce()
  })

  test('is disabled when no sample has an update', async () => {
    updateAllShown.value = true
    updateAllDisabled.value = true
    await mountToolbar()
    expect(required(updateAllButton()).hasAttribute('disabled')).toBe(true)
  })
})

/**
 * @file The Local tab's Secrets section: the names (never a value), creating, changing and
 * deleting a secret, copying the key, resetting when the key is missing or wrong, and no reset when
 * the keychain could not be read.
 */
import ModalHost from '$/components/ModalHost/ModalHost.vue'
import { useModals } from '$/providers/modals'
import { useText } from '$/providers/text'
import { mountWithProviders } from '$/utils/testing/mountWithProviders'
import userEvent from '@testing-library/user-event'
import { flushPromises } from '@vue/test-utils'
import { SecretId } from 'enso-common/src/services/Backend'
import type { LocalSecretsStatus } from 'enso-common/src/services/ProjectManager/types'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { h, ref } from 'vue'
import SecretsSettingsSection from '../SecretsSettingsSection.vue'
import { required } from './dom'

const fake = vi.hoisted(() => ({
  names: [] as string[],
  // Typed by a return type, so that a test may set any state, not only this one.
  status: ((): LocalSecretsStatus => ({
    state: 'ready',
    keyCreated: '2026-10-18T14:02:11Z',
    keyFromEnvironment: false,
  }))(),
  listSecrets: vi.fn(),
  createSecret: vi.fn(),
  updateSecret: vi.fn(),
  deleteLocalSecret: vi.fn(),
  secretsStatus: vi.fn(),
  copyKey: vi.fn(),
  reset: vi.fn(),
  rotate: vi.fn(),
  retry: vi.fn(),
  projects: [] as { state: { status: string }; nextTask: undefined }[],
  show: vi.fn(),
}))

vi.mock('$/providers/openedProjects', () => ({
  useOpenedProjects: () => ({ listProjects: () => fake.projects.values() }),
}))
vi.mock('$/providers/toasts', () => ({ useToasts: () => ({ show: fake.show }) }))

const { getText } = useText()

const localBackend = {
  listSecrets: fake.listSecrets,
  createSecret: fake.createSecret,
  updateSecret: fake.updateSecret,
  deleteLocalSecret: fake.deleteLocalSecret,
  secretsStatus: fake.secretsStatus,
}

beforeEach(() => {
  fake.names = ['x', 'y']
  fake.status = { state: 'ready', keyCreated: '2026-10-18T14:02:11Z', keyFromEnvironment: false }
  fake.listSecrets.mockImplementation(() =>
    Promise.resolve(
      fake.names.map((name) => ({ name, id: `local:${name}`, path: `secret://${name}` })),
    ),
  )
  fake.secretsStatus.mockImplementation(() => Promise.resolve(fake.status))
  fake.createSecret.mockResolvedValue(SecretId('local:x'))
  fake.updateSecret.mockResolvedValue(undefined)
  fake.deleteLocalSecret.mockResolvedValue(undefined)
  fake.copyKey.mockResolvedValue(true)
  fake.reset.mockResolvedValue(undefined)
  fake.rotate.mockResolvedValue(undefined)
  fake.retry.mockResolvedValue(undefined)
  fake.projects = []
  vi.stubGlobal('api', {
    ...window.api,
    secrets: { copyKey: fake.copyKey, reset: fake.reset, rotate: fake.rotate, retry: fake.retry },
  })
  useModals().closeAll()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function mountSection() {
  const context = ref({ localBackend })
  await mountWithProviders(() => h('div', [h(SecretsSettingsSection), h(ModalHost)]), {
    stores: { settingsContext: context },
  })
  await flushPromises()
}

const button = (name: string, container: ParentNode = document) =>
  required(
    [...container.querySelectorAll<HTMLElement>('button')].find(
      (element) => element.textContent.trim() === name,
    ),
    `the ${name} button`,
  )
const findButton = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find(
    (element) => element.textContent.trim() === name,
  )
const row = (name: string) =>
  required(document.querySelector<HTMLElement>(`[data-secret-name="${name}"]`), `the ${name} row`)
const dialog = () =>
  required(document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]'))
const dialogInput = (placeholder: string) =>
  required(dialog().querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`))

describe('SecretsSettingsSection', () => {
  test('lists the names, and no value', async () => {
    // Even a backend that sent values with the names would not have them shown.
    fake.listSecrets.mockResolvedValue([
      { name: 'x', id: 'local:x', path: 'secret://x', value: 'hunter2' },
      { name: 'y', id: 'local:y', path: 'secret://y', value: 'hunter2' },
    ])
    await mountSection()
    expect(row('x').textContent).toContain('x')
    expect(row('y').textContent).toContain('y')
    expect(document.body.innerHTML).not.toContain('hunter2')
  })

  test.each([
    ['newSecret', 'create', fake.createSecret],
    ['secretsChangeValue', 'update', fake.updateSecret],
  ] as const)(
    'a value typed for %s is nowhere in the page afterwards',
    async (open, submit, sent) => {
      await mountSection()
      const user = userEvent.setup()
      await user.click(button(getText(open), open === 'newSecret' ? document : row('x')))
      await vi.waitFor(dialog)
      if (open === 'newSecret') {
        await user.type(dialogInput(getText('secretNamePlaceholder')), 'z')
        await user.type(dialogInput(getText('secretValuePlaceholder')), 'hunter2')
      } else {
        await user.type(dialogInput(getText('secretValueHidden')), 'hunter2')
      }
      await user.click(button(getText(submit), dialog()))
      await flushPromises()
      expect(sent).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
      expect(document.body.innerHTML).not.toContain('hunter2')
      expect([...document.querySelectorAll('input')].map((input) => input.value)).not.toContain(
        'hunter2',
      )
      expect(JSON.stringify(fake.show.mock.calls)).not.toContain('hunter2')
    },
  )

  test.each([
    ['newSecret', 'create', fake.createSecret],
    ['secretsChangeValue', 'update', fake.updateSecret],
    ['delete', 'delete', fake.deleteLocalSecret],
  ] as const)('a failed %s is shown as a toast, once', async (open, submit, sent) => {
    sent.mockRejectedValue(new Error('The local secrets file could not be written.'))
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText(open), open === 'newSecret' ? document : row('x')))
    await vi.waitFor(dialog)
    if (open === 'newSecret') {
      await user.type(dialogInput(getText('secretNamePlaceholder')), 'z')
      await user.type(dialogInput(getText('secretValuePlaceholder')), 'v')
    } else if (open === 'secretsChangeValue') {
      await user.type(dialogInput(getText('secretValueHidden')), 'v')
    }
    await user.click(button(getText(submit), dialog()))
    await flushPromises()
    await vi.waitFor(() =>
      expect(fake.show).toHaveBeenCalledExactlyOnceWith(
        'The local secrets file could not be written.',
        { type: 'error' },
      ),
    )
  })

  test('says so when there are no secrets', async () => {
    fake.names = []
    await mountSection()
    expect(document.body.textContent).toContain(getText('secretsNone'))
  })

  test('New secret creates one and refetches the list', async () => {
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText('newSecret')))
    await vi.waitFor(() => dialogInput(getText('secretNamePlaceholder')))
    await user.type(dialogInput(getText('secretNamePlaceholder')), 'x')
    await user.type(dialogInput(getText('secretValuePlaceholder')), 'v')
    const calls = fake.listSecrets.mock.calls.length
    await user.click(button(getText('create'), dialog()))
    await flushPromises()
    expect(fake.createSecret).toHaveBeenCalledExactlyOnceWith({
      name: 'x',
      value: 'v',
      parentDirectoryId: null,
    })
    await vi.waitFor(() => expect(fake.listSecrets.mock.calls.length).toBeGreaterThan(calls))
  })

  test('Change value updates the secret', async () => {
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText('secretsChangeValue'), row('x')))
    await vi.waitFor(dialog)
    await user.type(dialogInput(getText('secretValueHidden')), 'w')
    await user.click(button(getText('update'), dialog()))
    await flushPromises()
    expect(fake.updateSecret).toHaveBeenCalledExactlyOnceWith(
      SecretId('local:x'),
      { title: null, value: 'w' },
      'x',
    )
  })

  test('Delete asks first, then deletes', async () => {
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText('delete'), row('x')))
    await vi.waitFor(dialog)
    expect(dialog().textContent).toContain(getText('secretsDeleteActionText', 'x'))
    // The value is lost for good, so Enter must not be enough.
    expect(document.activeElement).toBe(button(getText('cancel'), dialog()))
    expect(fake.deleteLocalSecret).not.toHaveBeenCalled()
    await user.click(button(getText('delete'), dialog()))
    await flushPromises()
    expect(fake.deleteLocalSecret).toHaveBeenCalledExactlyOnceWith('x')
  })

  test('Copy secrets key warns first, then copies and says so', async () => {
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText('secretsCopyKey')))
    await vi.waitFor(dialog)
    expect(dialog().textContent).toContain(getText('secretsCopyKeyWarning'))
    expect(dialog().textContent).toContain(
      getText('confirmPrompt', getText('secretsCopyKeyActionText')),
    )
    // A plain confirm: copying deletes nothing.
    const confirm = required(dialog().querySelector('[data-alert-dialog-confirm]'))
    expect(confirm.className).not.toContain('bg-danger')
    expect(fake.copyKey).not.toHaveBeenCalled()
    await user.click(button(getText('secretsCopyKey'), dialog()))
    await flushPromises()
    expect(fake.copyKey).toHaveBeenCalledOnce()
    expect(fake.show).toHaveBeenCalledWith(getText('secretsKeyCopied'), expect.anything())
  })

  test('Copy secrets key with no key to copy says so', async () => {
    fake.copyKey.mockResolvedValue(false)
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText('secretsCopyKey')))
    await vi.waitFor(dialog)
    await user.click(button(getText('secretsCopyKey'), dialog()))
    await flushPromises()
    expect(fake.copyKey).toHaveBeenCalledOnce()
    expect(fake.show).toHaveBeenCalledExactlyOnceWith(getText('secretsNoKeyToCopy'), {
      type: 'error',
    })
  })

  test.each([
    ['list', fake.listSecrets],
    ['status', fake.secretsStatus],
  ])('a failed %s query shows an error, not "no secrets"', async (_, query) => {
    fake.names = []
    query.mockImplementation(() => Promise.reject(new Error('secrets/x failed: unreadable file')))
    await mountSection()
    const error = required(document.querySelector('[data-testid="local-secrets-error"]'))
    expect(error.textContent).toContain(
      getText('secretsLoadFailed', 'secrets/x failed: unreadable file'),
    )
    expect(document.body.textContent).not.toContain(getText('secretsNone'))
  })

  test('no error is shown when both queries succeed', async () => {
    await mountSection()
    expect(document.querySelector('[data-testid="local-secrets-error"]')).toBeNull()
  })

  test.each([
    ['missing', 'secretsKeyMissing'],
    ['wrong', 'secretsKeyWrong'],
  ] as const)('a %s key shows a message and Reset secrets', async (state, messageId) => {
    fake.status = { state, keyFromEnvironment: false }
    await mountSection()
    expect(document.body.textContent).toContain(getText(messageId))
    const user = userEvent.setup()
    await user.click(button(getText('secretsReset')))
    await vi.waitFor(dialog)
    expect(document.activeElement).toBe(button(getText('cancel'), dialog()))
    expect(fake.reset).not.toHaveBeenCalled()
    await user.click(button(getText('secretsReset'), dialog()))
    await flushPromises()
    expect(fake.reset).toHaveBeenCalledOnce()
  })

  test('a reset refused because a project is open says so', async () => {
    fake.status = { state: 'wrong', keyFromEnvironment: false }
    // As Electron delivers main's rejection to the renderer.
    fake.reset.mockRejectedValue(
      new Error(
        "Error invoking remote method 'secrets-reset': Error: Close open projects to reset your secrets.",
      ),
    )
    await mountSection()
    const user = userEvent.setup()
    await user.click(button(getText('secretsReset')))
    await vi.waitFor(dialog)
    await user.click(button(getText('secretsReset'), dialog()))
    await flushPromises()
    expect(fake.show).toHaveBeenCalledWith(getText('secretsResetCloseProjects'), { type: 'error' })
  })

  test('a keychain that could not be read says so, and offers no Reset', async () => {
    fake.status = { state: 'unavailable', keyFromEnvironment: false }
    await mountSection()
    expect(
      document.querySelector('[data-testid="local-secrets-keychain-unavailable"]')?.textContent,
    ).toContain(getText('secretsKeychainUnavailable'))
    expect(document.body.textContent).not.toContain(getText('secretsKeyMissing'))
    expect(findButton(getText('secretsReset'))).toBeUndefined()
    expect(findButton(getText('newSecret'))).toBeUndefined()
    expect(findButton(getText('secretsCopyKey'))).toBeUndefined()
  })

  test('Try again reads the keychain again and shows the secrets once it can', async () => {
    fake.status = { state: 'unavailable', keyFromEnvironment: false }
    fake.retry.mockImplementation(() => {
      fake.status = {
        state: 'ready',
        keyCreated: '2026-10-18T14:02:11Z',
        keyFromEnvironment: false,
      }
      return Promise.resolve()
    })
    await mountSection()
    expect(findButton(getText('newSecret'))).toBeUndefined()
    const user = userEvent.setup()
    await user.click(button(getText('tryAgain')))
    await flushPromises()
    expect(fake.retry).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(findButton(getText('newSecret'))).toBeDefined())
    expect(row('x').textContent).toContain('x')
    expect(findButton(getText('tryAgain'))).toBeUndefined()
  })

  test('a ready key has no Reset button', async () => {
    await mountSection()
    expect(findButton(getText('secretsReset'))).toBeUndefined()
  })

  test('says when the key comes from the environment', async () => {
    fake.status = { state: 'ready', keyCreated: '2026-10-18T14:02:11Z', keyFromEnvironment: true }
    await mountSection()
    expect(document.body.textContent).toContain(getText('secretsKeyFromEnvironment'))
  })

  /* Which state offers what. Reset deletes every secret, so only a key that is lost offers it. */
  test.each([
    ['ready', ['newSecret', 'secretsCopyKey', 'secretsRotateKey']],
    ['empty', ['newSecret', 'secretsCopyKey']],
    ['missing', ['secretsReset']],
    ['wrong', ['secretsReset']],
    ['damaged', ['secretsReset']],
    // The variable may only be mistyped: nothing offers to delete the secrets.
    ['invalidVariable', []],
    ['wrongVariable', []],
    ['emptyVariable', []],
    ['unavailable', ['tryAgain']],
  ] as const)('a %s key offers only its own buttons', async (state, offered) => {
    fake.status = { state, keyCreated: '2026-10-18T14:02:11Z', keyFromEnvironment: false }
    await mountSection()
    const all = [
      'newSecret',
      'secretsCopyKey',
      'secretsRotateKey',
      'secretsReset',
      'tryAgain',
    ] as const
    expect(all.filter((id) => findButton(getText(id)) != null)).toEqual(offered)
  })

  async function openReset() {
    const user = userEvent.setup()
    await user.click(button(getText('secretsReset')))
    await vi.waitFor(dialog)
    return user
  }

  test.each([
    ['invalidVariable', 'secretsKeyVariableInvalid'],
    ['wrongVariable', 'secretsKeyVariableWrong'],
  ] as const)('%s names the variable, and says to correct it', async (state, messageId) => {
    fake.status = { state, keyFromEnvironment: true }
    await mountSection()
    expect(document.body.textContent).toContain(getText(messageId))
    expect(getText(messageId)).toContain('ENSO_SECRETS_KEY')
    // Said once, by the message.
    expect(document.body.textContent).not.toContain(getText('secretsKeyFromEnvironment'))
  })

  test('an empty variable is said to be empty, and the key to be the keychain one', async () => {
    fake.status = { state: 'emptyVariable', keyFromEnvironment: false }
    await mountSection()
    expect(document.body.textContent).toContain(getText('secretsKeyVariableEmpty'))
    expect(getText('secretsKeyVariableEmpty')).toContain('set but empty')
    expect(getText('secretsKeyVariableEmpty')).toContain('keychain')
  })

  test('a damaged key says so, and its confirmation says to repair it first', async () => {
    fake.status = { state: 'damaged', keyFromEnvironment: false }
    await mountSection()
    expect(document.body.textContent).toContain(getText('secretsKeyDamaged'))
    const user = await openReset()
    expect(dialog().textContent).toContain(
      getText('confirmPrompt', getText('secretsResetDamagedActionText')),
    )
    expect(dialog().textContent).toContain(getText('secretsResetDamagedWarning'))
    expect(dialog().textContent).toContain(getText('thisOperationCannotBeUndone'))
    expect(fake.reset).not.toHaveBeenCalled()
    await user.click(button(getText('secretsReset'), dialog()))
    await flushPromises()
    expect(fake.reset).toHaveBeenCalledOnce()
  })

  test.each(['missing', 'wrong'] as const)(
    'a %s key does not speak of a damaged one',
    async (state) => {
      fake.status = { state, keyFromEnvironment: false }
      await mountSection()
      await openReset()
      expect(dialog().textContent).toContain(
        getText('confirmPrompt', getText('secretsResetActionText')),
      )
      expect(dialog().textContent).not.toContain(getText('secretsResetDamagedWarning'))
    },
  )

  test('a reset refused because the key has changed says so and shows the new state', async () => {
    fake.status = { state: 'damaged', keyFromEnvironment: false }
    fake.reset.mockImplementation(() => {
      fake.status = {
        state: 'ready',
        keyCreated: '2026-10-18T14:02:11Z',
        keyFromEnvironment: false,
      }
      // As Electron delivers main's rejection to the renderer.
      return Promise.reject(
        new Error(
          "Error invoking remote method 'secrets-reset': Error: The key in your keychain has changed, so nothing was reset.",
        ),
      )
    })
    await mountSection()
    const user = await openReset()
    await user.click(button(getText('secretsReset'), dialog()))
    await flushPromises()
    expect(fake.show).toHaveBeenCalledExactlyOnceWith(getText('secretsResetKeyChanged'), {
      type: 'error',
    })
    await vi.waitFor(() => expect(findButton(getText('newSecret'))).toBeDefined())
  })

  describe('rotating the key', () => {
    const YEAR_OLD = '2020-01-01T00:00:00Z'

    test('a young key shows no banner', async () => {
      fake.status = {
        state: 'ready',
        keyCreated: new Date().toISOString(),
        keyFromEnvironment: false,
      }
      await mountSection()
      expect(document.body.textContent).not.toContain(getText('secretsKeyOld'))
    })

    test('a key over a year old shows the banner', async () => {
      fake.status = { state: 'ready', keyCreated: YEAR_OLD, keyFromEnvironment: false }
      await mountSection()
      expect(document.body.textContent).toContain(getText('secretsKeyOld'))
    })

    test('the banner appears when the key turns a year old while the page is open', async () => {
      vi.useFakeTimers({
        toFake: ['Date', 'setInterval', 'clearInterval'],
        now: new Date('2027-10-18T14:00:00Z'),
      })
      try {
        fake.status = {
          state: 'ready',
          keyCreated: '2026-10-18T14:02:11Z',
          keyFromEnvironment: false,
        }
        await mountSection()
        expect(document.body.textContent).not.toContain(getText('secretsKeyOld'))
        vi.advanceTimersByTime(60 * 60 * 1000)
        await flushPromises()
        expect(document.body.textContent).toContain(getText('secretsKeyOld'))
      } finally {
        vi.useRealTimers()
      }
    })

    test('Rotate key asks first, then rotates and refetches the status', async () => {
      await mountSection()
      const user = userEvent.setup()
      await user.click(button(getText('secretsRotateKey')))
      await vi.waitFor(dialog)
      expect(dialog().textContent).toContain(getText('secretsRotateActionText'))
      // Rotating loses nothing, so the confirm button keeps the focus.
      expect(document.activeElement).toBe(button(getText('secretsRotateKey'), dialog()))
      expect(fake.rotate).not.toHaveBeenCalled()
      const calls = fake.secretsStatus.mock.calls.length
      await user.click(button(getText('secretsRotateKey'), dialog()))
      await flushPromises()
      expect(fake.rotate).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(fake.secretsStatus.mock.calls.length).toBeGreaterThan(calls))
      expect(fake.show).toHaveBeenCalledWith(getText('secretsKeyRotated'), { type: 'success' })
    })

    test('the old-key note goes once the key is rotated', async () => {
      fake.status = { state: 'ready', keyCreated: YEAR_OLD, keyFromEnvironment: false }
      fake.rotate.mockImplementation(async () => {
        // Made after the page read the time, as a real rotation is.
        await new Promise((resolve) => setTimeout(resolve, 20))
        fake.status = {
          state: 'ready',
          keyCreated: new Date().toISOString(),
          keyFromEnvironment: false,
        }
      })
      await mountSection()
      expect(document.body.textContent).toContain(getText('secretsKeyOld'))
      const user = userEvent.setup()
      await user.click(button(getText('secretsRotateKey')))
      await vi.waitFor(dialog)
      await user.click(button(getText('secretsRotateKey'), dialog()))
      await vi.waitFor(() =>
        expect(document.body.textContent).not.toContain(getText('secretsKeyOld')),
      )
    })

    test('Rotate key is disabled, and says why, while a project is open', async () => {
      fake.projects = [{ state: { status: 'initialized' }, nextTask: undefined }]
      await mountSection()
      const rotate = button(getText('secretsRotateKey')) as HTMLButtonElement
      expect(rotate.disabled).toBe(true)
      expect(document.body.textContent).toContain(getText('secretsRotateCloseProjects'))
    })

    test('a closed project does not disable Rotate key', async () => {
      fake.projects = [{ state: { status: 'not-opened' }, nextTask: undefined }]
      await mountSection()
      expect((button(getText('secretsRotateKey')) as HTMLButtonElement).disabled).toBe(false)
    })

    test('has no Rotate key when the key comes from the environment', async () => {
      fake.status = { state: 'ready', keyCreated: YEAR_OLD, keyFromEnvironment: true }
      await mountSection()
      expect(findButton(getText('secretsRotateKey'))).toBeUndefined()
      expect(document.body.textContent).not.toContain(getText('secretsKeyOld'))
    })

    test('has no Rotate key when the key is unusable', async () => {
      fake.status = { state: 'missing', keyFromEnvironment: false }
      await mountSection()
      expect(findButton(getText('secretsRotateKey'))).toBeUndefined()
    })

    test('a rotation refused because a project is open says so', async () => {
      fake.rotate.mockRejectedValue(
        new Error(
          "Error invoking remote method 'secrets-rotate': Error: Close open projects to rotate the key.",
        ),
      )
      await mountSection()
      const user = userEvent.setup()
      await user.click(button(getText('secretsRotateKey')))
      await vi.waitFor(dialog)
      await user.click(button(getText('secretsRotateKey'), dialog()))
      await flushPromises()
      expect(fake.show).toHaveBeenCalledWith(getText('secretsRotateCloseProjects'), {
        type: 'error',
      })
    })

    test('any other failure to rotate is shown as it is', async () => {
      fake.rotate.mockRejectedValue(
        new Error('The secrets key cannot be rotated now. Restart Enso and try again.'),
      )
      await mountSection()
      const user = userEvent.setup()
      await user.click(button(getText('secretsRotateKey')))
      await vi.waitFor(dialog)
      await user.click(button(getText('secretsRotateKey'), dialog()))
      await flushPromises()
      expect(fake.show).toHaveBeenCalledWith(
        'The secrets key cannot be rotated now. Restart Enso and try again.',
        { type: 'error' },
      )
    })
  })
})

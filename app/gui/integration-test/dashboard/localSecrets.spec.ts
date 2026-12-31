/**
 * @file Settings → Local → Secrets against the mocked secrets routes and key calls: rotating a key
 * over a year old from the start-up reminder, reading the keychain again, and resetting a damaged
 * key. With `PR_SCREENSHOT_DIR` set, the two key messages and the reset's confirmation are also
 * saved for the PR.
 */
import { expect, test, type Page } from 'integration-test/base'
import { TEXT } from '../actions'

const section = (page: Page) => page.getByTestId('local-secrets-section')

// As in the desktop app, which has the key.
test.use({ secretsApi: true })

async function screenshot(page: Page, name: string, of = section(page)) {
  const dir = process.env.PR_SCREENSHOT_DIR
  if (!dir) return
  await of.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' })
}

test.describe('a key over a year old', () => {
  test.use({
    setupApi: {
      local: (api) => {
        api.secrets.names = ['db-password']
        api.secrets.keyCreated = '2020-01-01T00:00:00Z'
      },
    },
  })

  test('is rotated from the start-up reminder', async ({ drivePage, page }) => {
    await drivePage
    await page.getByRole('button', { name: TEXT.secretsRotateNow }).click()
    await expect(section(page).getByText(TEXT.secretsKeyOld)).toBeVisible()

    await section(page).getByRole('button', { name: TEXT.secretsRotateKey }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: TEXT.secretsRotateKey }).click()

    await expect(page.getByTestId('toast-host').getByText(TEXT.secretsKeyRotated)).toBeVisible()
    await expect(section(page).getByText(TEXT.secretsKeyOld)).toHaveCount(0)
    await expect(section(page).getByText('db-password')).toBeVisible()
  })
})

test.describe('a key that is not there', () => {
  test.use({
    setupApi: {
      local: (api) => {
        api.secrets.names = ['db-password']
        api.secrets.keyMissing = true
      },
    },
  })

  test('is not reset by Enter on the confirmation', async ({ drivePage, page }) => {
    await drivePage
    await page.keyboard.press('ControlOrMeta+,')
    await section(page).getByRole('button', { name: TEXT.secretsReset }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('button', { name: TEXT.cancel })).toBeFocused()
    await screenshot(page, 'reset-confirm', dialog)

    await page.keyboard.press('Enter')

    await expect(dialog).toHaveCount(0)
    await expect(section(page).getByText(TEXT.secretsKeyMissing)).toBeVisible()
  })
})

test.describe('a keychain that cannot be read', () => {
  test.use({
    setupApi: {
      local: (api) => {
        api.secrets.names = ['db-password']
        api.secrets.keychainUnavailable = true
      },
    },
  })

  test('is read again on Try again', async ({ drivePage, page }) => {
    await drivePage
    await page.keyboard.press('ControlOrMeta+,')
    await expect(section(page).getByText(TEXT.secretsKeychainUnavailable)).toBeVisible()
    // The secrets are fine: nothing here may offer to delete them.
    await expect(section(page).getByRole('button', { name: TEXT.secretsReset })).toHaveCount(0)
    await screenshot(page, 'keychain-unavailable')

    await section(page).getByRole('button', { name: TEXT.tryAgain }).click()

    await expect(section(page).getByText('db-password')).toBeVisible()
    await expect(section(page).getByText(TEXT.secretsKeychainUnavailable)).toHaveCount(0)
  })
})

test.describe('a damaged key', () => {
  test.use({
    setupApi: {
      local: (api) => {
        api.secrets.names = ['db-password']
        api.secrets.keyDamaged = true
      },
    },
  })

  test('offers Reset behind a warning to repair the key first', async ({ drivePage, page }) => {
    await drivePage
    await page.keyboard.press('ControlOrMeta+,')
    await expect(section(page).getByText(TEXT.secretsKeyDamaged)).toBeVisible()
    await expect(section(page).getByRole('button', { name: TEXT.tryAgain })).toHaveCount(0)
    await screenshot(page, 'key-damaged')

    await section(page).getByRole('button', { name: TEXT.secretsReset }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByText(TEXT.secretsResetDamagedWarning)).toBeVisible()
    await screenshot(page, 'key-damaged-confirm', dialog)
    await dialog.getByRole('button', { name: TEXT.secretsReset }).click()

    await expect(section(page).getByText(TEXT.secretsNone)).toBeVisible()
    await expect(section(page).getByText(TEXT.secretsKeyDamaged)).toHaveCount(0)
  })
})

test.describe('an ENSO_SECRETS_KEY that does not fit', () => {
  test.use({
    setupApi: {
      local: (api) => {
        api.secrets.names = ['db-password']
        api.secrets.variableState = 'wrongVariable'
      },
    },
  })

  test('says to correct the variable, and offers no Reset', async ({ drivePage, page }) => {
    await drivePage
    await page.keyboard.press('ControlOrMeta+,')
    await expect(section(page).getByText(TEXT.secretsKeyVariableWrong)).toBeVisible()
    await expect(section(page).getByRole('button', { name: TEXT.secretsReset })).toHaveCount(0)
    await screenshot(page, 'env-wrong')
  })
})

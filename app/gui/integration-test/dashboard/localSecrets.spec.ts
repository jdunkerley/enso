/**
 * @file Settings → Local → Secrets against the mocked secrets routes and key calls: rotating a key
 * over a year old from the start-up reminder, and reading the keychain again. With
 * `PR_SCREENSHOT_DIR` set, the keychain message is also saved for the PR.
 */
import { expect, test, type Page } from 'integration-test/base'
import { TEXT } from '../actions'

const section = (page: Page) => page.getByTestId('local-secrets-section')

// As in the desktop app, which has the key.
test.use({ secretsApi: true })

async function screenshot(page: Page, name: string) {
  const dir = process.env.PR_SCREENSHOT_DIR
  if (!dir) return
  await section(page).screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' })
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
    await screenshot(page, 'keychain-unavailable')

    await section(page).getByRole('button', { name: TEXT.tryAgain }).click()

    await expect(section(page).getByText('db-password')).toBeVisible()
    await expect(section(page).getByText(TEXT.secretsKeychainUnavailable)).toHaveCount(0)
  })
})

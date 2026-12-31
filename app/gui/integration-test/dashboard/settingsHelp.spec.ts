/**
 * @file Settings' explanations behind an (i): opening it, what a control is described by, finding a
 * setting by its explanation, and a narrow window.
 */
import { expect, test, type Page } from 'integration-test/base'
import { TEXT } from '../actions'

const about = (subject: string) => TEXT.aboutSetting.replace('$0', subject)

async function openAppearance(page: Page) {
  await page.keyboard.press('ControlOrMeta+,')
  await page
    .getByRole('button', { name: TEXT.appearanceSettingsTab, exact: true })
    .getByText(TEXT.appearanceSettingsTab, { exact: true })
    .click()
}

test('the (i) opens on hover and on press, and leaves the switch alone', async ({
  page,
  drivePage,
}) => {
  await drivePage
  await openAppearance(page)
  const toggle = page.getByRole('switch', { name: TEXT.codeLigaturesSetting, exact: true })
  await expect(toggle).toHaveAccessibleDescription(TEXT.codeLigaturesSettingDescription)
  const button = page.getByRole('button', { name: about(TEXT.codeLigaturesSetting) })
  const popover = page.getByRole('dialog', { name: about(TEXT.codeLigaturesSetting) })
  await expect(popover).toHaveCount(0)

  await button.hover()
  await expect(popover).toContainText(TEXT.codeLigaturesSettingDescription)
  await page.mouse.move(0, 0)
  await expect(popover).toHaveCount(0)

  await button.click()
  await page.mouse.move(0, 0)
  await expect(popover).toContainText(TEXT.codeLigaturesSettingDescription)
  await expect(toggle).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
})

test('the search finds a setting by its explanation, and shows it', async ({ page, drivePage }) => {
  await drivePage
  await openAppearance(page)
  const explanation = page.getByText(TEXT.codeLigaturesSettingDescription)
  await expect(explanation).toBeHidden()
  await page.getByPlaceholder(TEXT.settingsSearchBarPlaceholder).fill('operators')
  await expect(explanation).toBeVisible()
  await expect(page.getByText(TEXT.handwrittenCommentsSetting, { exact: true })).toHaveCount(0)
})

test.describe('a narrow window', () => {
  test.use({ viewport: { width: 420, height: 900 } })

  test('keeps the (i) and its popover on screen', async ({ page, drivePage }) => {
    await drivePage
    await page.keyboard.press('ControlOrMeta+,')
    const button = page.getByRole('button', { name: about(TEXT.logSqlQueriesSetting) })
    await button.click()
    const popover = page.getByRole('dialog', { name: about(TEXT.logSqlQueriesSetting) })
    await expect(popover).toBeVisible()
    await expect(popover).toBeInViewport({ ratio: 1 })
    await expect(button).toBeInViewport({ ratio: 1 })
  })
})

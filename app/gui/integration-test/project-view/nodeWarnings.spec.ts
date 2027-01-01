/** @file The number of a node's warnings beside its warning icon, and the way from it to them all. */
import { expect, test, type Page } from 'integration-test/base'
import { mockExpressionUpdate } from './expressionUpdates'
import * as locate from './locate'

const showAll = (count: number) => `Show all ${count} warnings`

function setWarnings(page: Page, count: number, reachedMaxCount = false) {
  return mockExpressionUpdate(page, 'final', {
    payload: { type: 'Value', warnings: { count, value: 'Uh oh', reachedMaxCount } },
  })
}

test('the warning icon says how many warnings there are', async ({ editorPage, page }) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'final')

  await setWarnings(page, 1)
  await expect(node.locator('.statuses .SvgIcon')).toBeVisible()
  await expect(node.getByRole('button', { name: /warnings/ })).toHaveCount(0)

  await setWarnings(page, 3)
  await expect(node.getByRole('button', { name: showAll(3) })).toHaveText('3')

  await setWarnings(page, 100, true)
  await expect(node.getByRole('button', { name: 'Show warnings: 100 or more' })).toHaveText('100+')
})

test('the number opens the Warnings visualization, and one undo gives back the previous one', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'final')
  await node.click({ position: { x: 8, y: 8 } })
  await locate.toggleVisualizationButton(page).click()
  await locate.toggleVisualizationSelectorButton(page).click()
  await page.getByText('JSON').click()
  await expect(locate.jsonVisualization(page)).toExist()
  await page.mouse.click(1000, 100)
  // Ends the undo step. Without it, the next change joins this one when it comes within 500 ms.
  await page.keyboard.press('Escape')
  await setWarnings(page, 3)

  // Beside the node, without selecting it.
  await node.getByRole('button', { name: showAll(3) }).click()
  await expect(locate.warningsVisualization(page)).toExist()
  await expect(locate.jsonVisualization(page)).toHaveCount(0)

  // On the message, with the visualization already open: nothing changes.
  await node.click({ position: { x: 8, y: 8 } })
  await expect(node.locator('.GraphNodeMessage')).toContainText('Warning: Uh oh')
  await node
    .locator('.GraphNodeMessage')
    .getByRole('button', { name: showAll(3) })
    .click()
  await expect(locate.warningsVisualization(page)).toExist()

  // Nor does Space, which hides the visualization elsewhere on the node.
  await node
    .locator('.GraphNodeMessage')
    .getByRole('button', { name: showAll(3) })
    .press('Space')
  await expect(locate.warningsVisualization(page)).toExist()

  await page.mouse.click(1000, 100)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(locate.jsonVisualization(page)).toExist()
  await expect(locate.warningsVisualization(page)).toHaveCount(0)
})

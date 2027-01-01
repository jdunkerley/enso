import { expect, test } from 'integration-test/base'
import * as actions from './actions'
import { mockExpressionUpdate } from './expressionUpdates'
import * as locate from './locate'

test('Node can open and load visualization', async ({ editorPage, page }) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'final')
  await node.click({ position: { x: 8, y: 8 } })
  await expect(locate.componentMenu(page)).toExist()
  await locate.toggleVisualizationButton(page).click()
  await expect(locate.anyVisualization(page)).toExist()
  await expect(locate.loadingVisualization(page)).toHaveCount(0)
  await locate.toggleVisualizationSelectorButton(page).click()
  await page.getByText('JSON').click()
  const vis = locate.jsonVisualization(page)
  await expect(vis).toExist()
  // The JSON visualization is the tree of `Tree.prepare`'s mock.
  await expect(vis).toContainText('items: [150 items]')
  const nodeType = await locate.visualisationNodeType(page)
  await expect(nodeType).toHaveText('Unknown')
  await mockExpressionUpdate(page, 'final', { type: ['Standard.Table.Table.Table'] })
  await expect(nodeType).toHaveText('Table')
  await mockExpressionUpdate(page, 'final', { type: ['Standard.Table.Table.DifferentType'] })
  await expect(nodeType).toHaveText('DifferentType')
})

test('A type label that does not fit is hidden, and shown on hover', async ({
  editorPage,
  page,
}) => {
  await editorPage
  await locate.graphNodeByBinding(page, 'final').click({ position: { x: 8, y: 8 } })
  await locate.toggleVisualizationButton(page).click()
  await expect(locate.anyVisualization(page)).toExist()
  const nodeType = await locate.visualisationNodeType(page)
  const label = nodeType.getByTestId('visualizationNodeTypeLabel')
  const tooltip = page.locator('.Tooltip')

  // The table's own toolbar leaves too little room in a narrow visualization.
  await mockExpressionUpdate(page, 'final', { type: ['Standard.Table.Table.Table'] })
  await expect(label).toHaveText('Table')
  await expect(label).toBeHidden()
  await nodeType.hover()
  await expect(tooltip).toHaveText('Table')

  // Widening the visualization until the name fits shows the label again.
  await page.mouse.move(0, 0)
  await expect(tooltip).toHaveCount(0)
  const handle = locate.resizeHandle(locate.anyVisualization(page), 'right')
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 150, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(label).toBeVisible()
  await nodeType.hover()
  await expect(tooltip).toHaveCount(0)

  const longName = 'A_Type_Name_Much_Too_Long_For_The_Toolbar_Of_This_Visualization'
  await mockExpressionUpdate(page, 'final', { type: [`Standard.Table.Table.${longName}`] })
  await expect(label).toHaveText(longName)
  await expect(label).toBeHidden()
  await page.mouse.move(0, 0)
  await nodeType.hover()
  await expect(tooltip).toHaveText(longName)
})

// FIXME: Previewing visualization behavior currently seems inconsistent
test.skip('Previewing visualization', async ({ editorPage, page }) => {
  await editorPage
  const node = locate.graphNode(page).last()
  const port = await locate.outputPortCoordinates(page, node)
  await editorPage.down('Mod')
  await expect(locate.anyVisualization(page)).toBeHidden()
  await page.mouse.move(port.x, port.y)
  await expect(locate.anyVisualization(node)).toBeVisible()
  await editorPage.up('Mod')
  await page.mouse.move(port.x + 1, port.y)
  await expect(locate.anyVisualization(page)).toBeHidden()
  await editorPage.down('Mod')
  await page.mouse.move(port.x, port.y)
  await expect(locate.anyVisualization(node)).toBeVisible()
  // TODO[ao]: The simple move near top-left corner not always works i.e. not always
  //  `pointerleave` event is emitted. Investigated in https://github.com/enso-org/enso/issues/9478
  await page.mouse.move(500, 1200, { steps: 20 })
  await expect(locate.anyVisualization(page)).toBeHidden()
  await editorPage.up('Mod')
  await page.mouse.move(port.x + 1, port.y)
  await expect(locate.anyVisualization(page)).toBeHidden()
})

test('Warnings visualization', async ({ editorPage, page }) => {
  await editorPage
  // Without centering the graph, menu sometimes goes out of the view.
  await page.keyboard.press(`ControlOrMeta+Shift+A`)
  // Create a node, attach a warning, open the warnings-visualization.
  await locate.addNewNodeButton(page).click()

  await locate.componentBrowserInput(page).fill('Warning.attach "Uh oh" 42')
  await page.keyboard.press('Enter')
  await expect(locate.componentBrowser(page)).toBeHidden()
  await actions.openVisualization(page, 'Warnings')
  await expect(locate.warningsVisualization(page)).toExist()
  // Click the remove-warnings button, and ensure a node is created.
  const nodeCount = await locate.graphNode(page).count()
  await page.getByTestId('remove-warnings-button').click()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
})

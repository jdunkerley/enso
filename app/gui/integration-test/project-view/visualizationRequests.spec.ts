// The table view format's field names are snake_case (`row_count`, …).
/* eslint-disable camelcase */

/**
 * @file How often a visualization asks for its data. Each request of a node's visualization is
 * evaluated by the engine, and each of the component browser's preview runs the program.
 */
import { expect, test, type Page } from 'integration-test/base'
import {
  visualizationRequestMark,
  visualizationRequestsSince,
} from 'integration-test/mock/lsHandler'
import { matrixView } from 'integration-test/mock/tableView'
import * as actions from './actions'
import * as locate from './locate'

const TABLE = 'Standard.Visualization.Table.Visualization.prepare_visualization'
const SCATTER_PLOT = 'Standard.Visualization.Scatter_Plot.process_to_json_text'

/** Long enough for a second request to follow the answer to the first. */
const settle = (page: Page) => page.waitForTimeout(1000)

test('a table asks for its data once when it opens, with the limit it shows', async ({
  editorPage,
  page,
  localApi,
}) => {
  await editorPage
  const rows = Array.from({ length: 10 }, (_, i) => [`${i},0`, `${i},1`])
  await localApi.updateVisualization(TABLE, { ...matrixView(rows), row_count: 5000 })
  const opened = visualizationRequestMark()
  await actions.openVisualization(page, 'Table')
  const table = locate.tableVisualization(page)
  await expect(table).toContainText('0,0')
  await expect(table.locator('select')).toHaveValue('1000')
  await settle(page)
  expect(visualizationRequestsSince(opened, TABLE)).toEqual([['1000']])
})

test('the preview of a table asks for its data once', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await locate.componentBrowserInput(page).fill('Table.ne')
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveText('Table.new')
  const mark = visualizationRequestMark()
  await page.keyboard.press('Shift+Enter')
  await expect(locate.tableVisualization(page)).toContainText('0,0')
  await settle(page)
  expect(visualizationRequestsSince(mark, TABLE)).toHaveLength(1)
})

test('a scatter plot asks for its data once when it opens', async ({ editorPage, page }) => {
  await editorPage
  const opened = visualizationRequestMark()
  await actions.openVisualization(page, 'Scatter Plot')
  await expect(locate.scatterplotVisualization(page)).toExist()
  await settle(page)
  expect(visualizationRequestsSince(opened, SCATTER_PLOT)).toHaveLength(1)
})

test('the preview of a scatter plot asks for its data once', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await locate.componentBrowserInput(page).fill('4')
  await page.keyboard.press('Shift+Enter')
  await expect(locate.jsonVisualization(page)).toBeVisible()
  const mark = visualizationRequestMark()
  await locate.toggleVisualizationSelectorButton(page).click()
  await page
    .getByTestId('visualization-selector-entries')
    .getByRole('button', { name: 'Scatter Plot' })
    .click()
  await expect(locate.scatterplotVisualization(page)).toExist()
  await settle(page)
  expect(visualizationRequestsSince(mark, SCATTER_PLOT)).toHaveLength(1)
})

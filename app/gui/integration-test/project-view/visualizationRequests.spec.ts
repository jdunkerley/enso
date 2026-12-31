// The table view format's field names are snake_case (`row_count`, …).
/* eslint-disable camelcase */

/**
 * @file How often a visualization asks for its data. Each request of a node's visualization is
 * evaluated by the engine, and each of the component browser's preview runs the program.
 */
import { expect, test, type Page } from 'integration-test/base'
import {
  answerVisualization,
  failVisualization,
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

// === Asking for other data keeps what is shown (#1099) ===

const TOTAL_ROWS = 5000
/** The first rows of a table of `TOTAL_ROWS`, as asked; each says for which limit. */
const rowsFor = (limit: number) => ({
  ...matrixView(Array.from({ length: limit }, (_, i) => [`row ${i} of ${limit}`, `b${i}`])),
  row_count: TOTAL_ROWS,
})
const refreshing = (page: Page) => page.getByTestId('visualization-refreshing')

/** Open a table that answers at once; `mark` it, to know it again. */
async function openTable(page: Page) {
  answerVisualization(TABLE, ([limit]) => rowsFor(Number(limit)))
  await actions.openVisualization(page, 'Table')
  const table = locate.tableVisualization(page)
  await expect(table).toContainText('row 0 of 1000')
  await table.evaluate((element) => element.setAttribute('data-same', ''))
  return { table, limit: table.locator('select') }
}

test('another row limit keeps the table, its state and its rows until the new ones come', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { table, limit } = await openTable(page)
  await expect(refreshing(page)).toBeHidden()

  const column = table.getByRole('columnheader').nth(1)
  const handle = column.locator('[data-ref="eResize"]')
  await handle.dragTo(handle, {
    sourcePosition: { x: 0, y: 0 },
    targetPosition: { x: 60, y: 0 },
    force: true,
  })
  const width = (await column.boundingBox())!.width
  const viewport = table.locator('.ag-grid-viewport')
  await viewport.evaluate((element) => (element.scrollTop = 4000))
  await expect(table).not.toContainText('row 0 of 1000')
  const scrolled = await viewport.evaluate((element) => element.scrollTop)

  // The engine takes its time.
  answerVisualization(TABLE, () => undefined)
  const mark = visualizationRequestMark()
  await limit.selectOption('2500')
  await expect(refreshing(page)).toBeVisible()
  await expect(table).toHaveAttribute('data-same')
  await expect(limit).toHaveValue('2500')
  await expect(table).toContainText('of 1000')

  answerVisualization(TABLE, ([limit]) => rowsFor(Number(limit)))
  await expect(table).toContainText('of 2500')
  await expect(refreshing(page)).toBeHidden()
  await settle(page)
  expect(visualizationRequestsSince(mark, TABLE)).toEqual([['2500']])
  await expect(table).toHaveAttribute('data-same')
  await expect(limit).toHaveValue('2500')
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(scrolled)
  expect((await column.boundingBox())!.width).toBe(width)
  // All of them are there.
  await viewport.evaluate((element) => (element.scrollTop = element.scrollHeight))
  await expect(table).toContainText('row 2499 of 2500')
})

test('another row limit keeps the sort', async ({ editorPage, page }) => {
  await editorPage
  const { table, limit } = await openTable(page)
  const column = table.getByRole('columnheader').nth(1)
  await column.click()
  await expect(column).toHaveAttribute('aria-sort', 'ascending')
  await column.click()
  await expect(column).toHaveAttribute('aria-sort', 'descending')
  await limit.selectOption('2500')
  await expect(table).toContainText('of 2500')
  await expect(column).toHaveAttribute('aria-sort', 'descending')
})

test('of two row limits chosen in a row, the last one is shown, whenever the answers come', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { table, limit } = await openTable(page)
  answerVisualization(TABLE, () => undefined)
  const mark = visualizationRequestMark()
  await limit.selectOption('2500')
  await expect.poll(() => visualizationRequestsSince(mark, TABLE)).toEqual([['2500']])
  await limit.selectOption('5000')
  await expect.poll(() => visualizationRequestsSince(mark, TABLE)).toEqual([['2500'], ['5000']])
  // The first request is answered, late; the second is still computed.
  answerVisualization(TABLE, ([limit]) => (limit === '2500' ? rowsFor(2500) : undefined))
  await settle(page)
  await expect(table).toContainText('row 0 of 1000')
  await expect(refreshing(page)).toBeVisible()
  answerVisualization(TABLE, ([limit]) => rowsFor(Number(limit)))
  await expect(table).toContainText('row 0 of 5000')
  await expect(limit).toHaveValue('5000')
  await settle(page)
  expect(visualizationRequestsSince(mark, TABLE)).toEqual([['2500'], ['5000']])
})

/** Hide the visualization of the node `aggregated`, or show it. */
const toggle = (page: Page) =>
  locate.toggleVisualizationButton(locate.graphNodeByBinding(page, 'aggregated')).click()

test('the chosen row limit is still there when the table is shown again, or its node recovers', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { table, limit } = await openTable(page)
  await limit.selectOption('2500')
  await expect(table).toContainText('row 0 of 2500')
  const mark = visualizationRequestMark()

  await toggle(page)
  await expect(table).toBeHidden()
  await toggle(page)
  await expect(table).toContainText('row 0 of 2500')
  await expect(limit).toHaveValue('2500')

  // The node fails when it is computed again, and is then put right.
  failVisualization(TABLE, 'The node failed.')
  await expect(locate.anyVisualization(page)).toContainText('The node failed.')
  answerVisualization(TABLE, ([limit]) => rowsFor(Number(limit)), 'all')
  await expect(table).toContainText('row 0 of 2500')
  await expect(limit).toHaveValue('2500')
  await settle(page)
  expect(visualizationRequestsSince(mark, TABLE)).toEqual([])
})

test('a row limit that failed is not asked for again when the table is shown again', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { table, limit } = await openTable(page)
  answerVisualization(TABLE, ([limit]) => {
    if (limit !== '1000') throw new Error('Too many rows.')
    return rowsFor(1000)
  })
  const mark = visualizationRequestMark()
  await limit.selectOption('5000')
  await expect(locate.anyVisualization(page)).toContainText('Too many rows.')
  await settle(page)
  // It stays on screen: nothing else is asked for until the user does something.
  await expect(locate.anyVisualization(page)).toContainText('Too many rows.')
  expect(visualizationRequestsSince(mark, TABLE)).toEqual([['5000']])

  await toggle(page)
  await expect(locate.anyVisualization(page)).toBeHidden()
  await toggle(page)
  await expect(table).toContainText('row 0 of 1000')
  await expect(limit).toHaveValue('1000')
  await settle(page)
  expect(visualizationRequestsSince(mark, TABLE)).toEqual([['5000'], ['1000']])
})

test('an error with the new row limit is shown', async ({ editorPage, page }) => {
  await editorPage
  const { limit } = await openTable(page)
  answerVisualization(TABLE, () => {
    throw new Error('Too many rows.')
  })
  await limit.selectOption('2500')
  await expect(locate.anyVisualization(page)).toContainText('Too many rows.')
  await expect(refreshing(page)).toBeHidden()
})

test('a new value of the node replaces the rows, with the limit chosen', async ({
  editorPage,
  page,
  localApi,
}) => {
  await editorPage
  const { table, limit } = await openTable(page)
  await limit.selectOption('2500')
  await expect(table).toContainText('row 0 of 2500')
  const mark = visualizationRequestMark()
  // The engine sends it by itself.
  await localApi.updateVisualization(TABLE, {
    ...matrixView([['another value', '1']]),
    row_count: 4000,
  })
  await expect(table).toContainText('another value')
  await expect(table).not.toContainText('of 2500')
  await expect(limit).toHaveValue('2500')
  await settle(page)
  expect(visualizationRequestsSince(mark, TABLE)).toEqual([])
})

test('zooming a scatter plot to a selection asks once, and stays zoomed', async ({
  editorPage,
  page,
}) => {
  await editorPage
  await actions.openVisualization(page, 'Scatter Plot')
  const plot = locate.scatterplotVisualization(page)
  await expect(plot).toExist()
  await locate.enterFullscreenButton(locate.graphNodeByBinding(page, 'aggregated')).click()
  await expect(locate.exitFullscreenButton(page)).toExist()
  await plot.evaluate((element) => element.setAttribute('data-same', ''))

  await page.getByRole('button', { name: 'Enable Selection' }).click()
  const box = (await plot.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7, { steps: 5 })
  await page.mouse.up()
  const zoomed = visualizationRequestMark()
  await page.getByRole('button', { name: 'Zoom to Selected' }).click()
  await settle(page)
  expect(visualizationRequestsSince(zoomed, SCATTER_PLOT)).toEqual([
    [expect.stringMatching(/^\[.*,.*,.*,.*\]$/), '15000'],
  ])
  await expect(plot).toHaveAttribute('data-same')

  const reset = visualizationRequestMark()
  await page.getByRole('button', { name: 'Reset scatterplot view' }).click()
  await settle(page)
  expect(visualizationRequestsSince(reset, SCATTER_PLOT)).toEqual([['Nothing', '15000']])
  await expect(plot).toHaveAttribute('data-same')
})

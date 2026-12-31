/**
 * @file A list longer than the rows sent with its view: the engine pages and sorts it (#1106). The
 * mock does here what `List_Source` in `Standard.Visualization` does.
 */
import { expect, test, type Page } from 'integration-test/base'
import {
  answerVisualization,
  visualizationRequestMark,
  visualizationRequestsSince,
} from 'integration-test/mock/lsHandler'
import * as actions from './actions'
import * as locate from './locate'

const VIEW = 'Standard.Visualization.Table.Visualization.prepare_visualization'
const ROWS = 'Standard.Visualization.Table.Visualization.get_rows_for_table'
const PAGE = 1000

/** The items of the list: item `i` is `value(i)`, and no two are equal. */
const LENGTH = 5000
const value = (i: number) => (i * 7919) % 5003
const items = Array.from({ length: LENGTH }, (_, i) => value(i))
const largest = Math.max(...items)

function view(sent = PAGE) {
  return {
    actions: [
      {
        id: 'open_row',
        label: 'Get Item',
        icon: 'select_row',
        kind: 'chain',
        template: 'at {{#index}}',
      },
    ],
    kind: 'grid',
    // eslint-disable-next-line camelcase
    row_count: LENGTH,
    // eslint-disable-next-line camelcase
    columns: [{ name: 'Value', number_format: false }],
    index: { action: 'at {{#index}}' },
    data: [items.slice(0, sent)],
    // eslint-disable-next-line camelcase
    version_hash: 'list',
    server: true,
  }
}

/** A page, as the arguments ask: the first row, then the columns to sort by and their directions. */
function rows([, start, sortColumns, directions]: string[]) {
  const places = items.map((_, i) => i)
  if (sortColumns !== 'Nothing') {
    const sign = directions === '[-1]' ? -1 : 1
    places.sort((a, b) => sign * (items[a]! - items[b]!))
  }
  const index = places.slice(Number(start), Number(start) + PAGE)
  // eslint-disable-next-line camelcase
  return { row_count: LENGTH, index, data: [index.map((i) => items[i])] }
}

async function openList(page: Page) {
  answerVisualization(VIEW, () => view())
  answerVisualization(ROWS, rows)
  await actions.openVisualization(page, 'Table')
  await locate.enterFullscreenButton(locate.graphNodeByBinding(page, 'aggregated')).click()
  const table = locate.tableVisualization(page)
  await expect(cell(page, 0)).toHaveText(`${value(0)}`)
  return { table, column: table.getByRole('columnheader', { name: 'Value' }) }
}
const row = (page: Page, i: number) =>
  locate.tableVisualization(page).locator(`.ag-row[row-index="${i}"]`)
const cell = (page: Page, i: number) => row(page, i).locator('[col-id="Value"]')
const place = (page: Page, i: number) => row(page, i).locator('[col-id="#"]')
const scrollTo = (page: Page, share: number) =>
  locate
    .tableVisualization(page)
    .locator('.ag-grid-viewport')
    .evaluate((element, share) => (element.scrollTop = element.scrollHeight * share), share)

test('a long list opens with the rows sent with it, and says how long it is', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const mark = visualizationRequestMark()
  const { table } = await openList(page)
  await expect(table).toContainText('5000 rows.')
  await expect(table).not.toContainText('disabled')
  // All of its rows are there: no limit to choose.
  await expect(table.locator('select')).toBeHidden()
  await page.waitForTimeout(500)
  expect(visualizationRequestsSince(mark, VIEW)).toHaveLength(1)
  expect(visualizationRequestsSince(mark, ROWS)).toEqual([])
})

test('a long list scrolls to its end', async ({ editorPage, page }) => {
  await editorPage
  await openList(page)
  await scrollTo(page, 1)
  await expect(cell(page, LENGTH - 1)).toHaveText(`${value(LENGTH - 1)}`)
  await expect(place(page, LENGTH - 1)).toHaveText(`${LENGTH - 1}`)
})

test('a long list is sorted whole, and an item opens by its own place', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { column } = await openList(page)
  await column.click()
  await expect(cell(page, 0)).toHaveText('0')
  await column.click()
  await expect(cell(page, 0)).toHaveText(`${largest}`)
  const placeOfLargest = items.indexOf(largest)
  await expect(place(page, 0)).toHaveText(`${placeOfLargest}`)
  const nodes = await locate.graphNode(page).count()
  await place(page, 0).dblclick()
  await locate.exitFullscreenButton(page).click()
  await expect(locate.graphNode(page)).toHaveCount(nodes + 1)
  const created = locate.graphNode(page).last()
  await expect(created).toContainText('at')
  await expect(created.locator('.WidgetNumber')).toHaveValue(`${placeOfLargest}`)
})

test('the rows that are loaded stay when others cannot be', async ({ editorPage, page }) => {
  await editorPage
  await openList(page)
  answerVisualization(ROWS, () => {
    throw new Error('The engine is gone.')
  })
  await scrollTo(page, 0.9)
  await expect(locate.tableVisualization(page).getByRole('alert')).toContainText(
    'The engine is gone.',
  )
  await scrollTo(page, 0)
  await expect(cell(page, 0)).toHaveText(`${value(0)}`)
})

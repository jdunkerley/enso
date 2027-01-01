/**
 * @file A list longer than the rows sent with its view: the engine pages and sorts it (#1106). The
 * mock does here what `List_Source` in `Standard.Visualization` does.
 */
import { expect, test, type Page } from 'integration-test/base'
import {
  answerVisualization,
  pendingVisualizationRequests,
  restoreMockMainFile,
  setMockMainFile,
  visualizationRequestMark,
  visualizationRequestsSince,
} from 'integration-test/mock/lsHandler'
import * as actions from './actions'
import { mockFrameBodyValues } from './expressionUpdates'
import * as locate from './locate'

const VIEW = 'Standard.Visualization.Table.Visualization.prepare_visualization'
const ROWS = 'Standard.Visualization.Table.Visualization.get_rows_for_table'
const PAGE = 1000

/** The items of the list: no two are equal. Computed again, the node has a list of others. */
const LENGTH = 5000
const value = (i: number) => (i * 7919) % 5003
const items = Array.from({ length: LENGTH }, (_, i) => value(i))
const largest = Math.max(...items)
const itemsOf = { first: items, second: items.map((item) => item + 100_000) }
type Version = keyof typeof itemsOf

/** The view of the list, with as many rows as the limit lets through (at least a page). */
function view(version: Version = 'first', limit = PAGE) {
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
    data: [itemsOf[version].slice(0, limit)],
    // eslint-disable-next-line camelcase
    version_hash: version,
    server: true,
  }
}

/** A page, as the arguments ask: the first row, then the columns to sort by and their directions. */
function rowsOf(version: Version, [, start, sortColumns, directions]: string[]) {
  const list = itemsOf[version]
  const places = list.map((_, i) => i)
  if (sortColumns !== 'Nothing') {
    const sign = directions === '[-1]' ? -1 : 1
    places.sort((a, b) => sign * (list[a]! - list[b]!))
  }
  const index = places.slice(Number(start), Number(start) + PAGE)
  return {
    // eslint-disable-next-line camelcase
    row_count: LENGTH,
    index,
    data: [index.map((i) => list[i])],
    // eslint-disable-next-line camelcase
    version_hash: version,
  }
}
const rows = (args: string[]) => rowsOf('first', args)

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

test('a page that fails leaves the rest as it is, and is asked for again when it is scrolled to', async ({
  editorPage,
  page,
}) => {
  await editorPage
  await openList(page)
  answerVisualization(ROWS, () => {
    throw new Error('The engine is gone.')
  })
  const alert = locate.tableVisualization(page).getByRole('alert')
  await scrollTo(page, 0.5)
  await expect(alert).toContainText('The engine is gone.')
  // The table is as long as it was, and the rows that came are there.
  await expect(row(page, 2550)).toBeVisible()
  await scrollTo(page, 0)
  await expect(cell(page, 0)).toHaveText(`${value(0)}`)

  answerVisualization(ROWS, rows)
  await scrollTo(page, 0.5)
  await expect(cell(page, 2550)).toHaveText(`${value(2550)}`)
  await expect(alert).toBeHidden()
})

test('when sorting fails, the table keeps its length and scrolling asks again', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { column, table } = await openList(page)
  answerVisualization(ROWS, () => {
    throw new Error('The engine is gone.')
  })
  await column.click()
  await expect(table.getByRole('alert')).toContainText('The engine is gone.')
  await expect(table).not.toContainText('No Rows To Show')
  answerVisualization(ROWS, rows)
  await scrollTo(page, 0.01)
  await scrollTo(page, 0)
  await expect(cell(page, 0)).toHaveText('0')
  await expect(table.getByRole('alert')).toBeHidden()
})

test('no page of another value of the node is put among the rows', async ({ editorPage, page }) => {
  await editorPage
  await openList(page)
  // The node was computed again, and its page is there before its view.
  const mark = visualizationRequestMark()
  answerVisualization(ROWS, (args) => rowsOf('second', args))
  await scrollTo(page, 0.5)
  await expect.poll(() => visualizationRequestsSince(mark, ROWS).length).toBeGreaterThan(0)
  await page.waitForTimeout(500)
  await expect(row(page, 2550)).toBeVisible()
  await expect(cell(page, 2550)).toHaveText('')
  await expect(locate.tableVisualization(page).getByRole('alert')).toBeHidden()

  answerVisualization(VIEW, () => view('second'), 'all')
  await expect(cell(page, 0)).toHaveText(`${100_000 + value(0)}`)
  await scrollTo(page, 0.5)
  await expect(cell(page, 2550)).toHaveText(`${100_000 + value(2550)}`)
})

test('pages whose value never gets a view of its own are shown after a while', async ({
  editorPage,
  page,
}) => {
  await editorPage
  await openList(page)
  answerVisualization(ROWS, (args) => rowsOf('second', args))
  await scrollTo(page, 0.5)
  await expect(cell(page, 2550)).toHaveText(`${100_000 + value(2550)}`)
})

test('a page asked for before the node ran again does not come after it', async ({
  editorPage,
  page,
}) => {
  await editorPage
  await openList(page)
  answerVisualization(ROWS, () => undefined)
  await scrollTo(page, 0.5)
  await expect.poll(() => pendingVisualizationRequests(ROWS)).toBeGreaterThan(0)
  answerVisualization(VIEW, () => view('second'), 'all')
  await expect(cell(page, 0)).toHaveText(`${100_000 + value(0)}`)
  answerVisualization(ROWS, rows)
  await page.waitForTimeout(300)
  await expect(cell(page, 0)).toHaveText(`${100_000 + value(0)}`)
  answerVisualization(ROWS, (args) => rowsOf('second', args))
  await scrollTo(page, 0.5)
  await expect(cell(page, 2550)).toHaveText(`${100_000 + value(2550)}`)
})

test('the list stays sorted when the node runs again', async ({ editorPage, page }) => {
  await editorPage
  const { column } = await openList(page)
  await column.click()
  await column.click()
  await expect(cell(page, 0)).toHaveText(`${largest}`)
  answerVisualization(ROWS, (args) => rowsOf('second', args))
  answerVisualization(VIEW, () => view('second'), 'all')
  await expect(cell(page, 0)).toHaveText(`${100_000 + largest}`)
  await expect(column.locator('.ag-sort-descending-icon')).toBeVisible()
  // One more click takes the sorting off: the grid knows of it.
  await column.click()
  await expect(cell(page, 0)).toHaveText(`${100_000 + value(0)}`)
})

test('a long dictionary is filtered by a part of its key, whole', async ({ editorPage, page }) => {
  await editorPage
  const keys = items.map((_, i) => `k${i}`)
  answerVisualization(VIEW, () => ({
    kind: 'grid',
    // eslint-disable-next-line camelcase
    row_count: LENGTH,
    columns: [{ name: 'key', link: { action: 'at {{#key}}', label: 'value' } }, { name: 'value' }],
    data: [keys.slice(0, PAGE), items.slice(0, PAGE)],
    // eslint-disable-next-line camelcase
    version_hash: 'dictionary',
    server: true,
  }))
  answerVisualization(ROWS, ([, start, , , columns, conditions]) => {
    const part = /^\[\(\.\.Contains '(.*)'\)\]$/.exec(conditions ?? '')?.[1]
    if (columns !== '[0]' || part == null) throw new Error(`Unexpected filter: ${conditions}`)
    const places = keys.flatMap((key, i) => (key.includes(part) ? [i] : []))
    const index = places.slice(Number(start), Number(start) + PAGE)
    return {
      // eslint-disable-next-line camelcase
      row_count: places.length,
      index,
      data: [index.map((i) => keys[i]), index.map((i) => items[i])],
      // eslint-disable-next-line camelcase
      version_hash: 'dictionary',
    }
  })
  await actions.openVisualization(page, 'Table')
  await locate.enterFullscreenButton(locate.graphNodeByBinding(page, 'aggregated')).click()
  const key = (i: number) => row(page, i).locator('[col-id="key"]')
  const val = (i: number) => row(page, i).locator('[col-id="value"]')
  await expect(key(0)).toHaveText('k0')

  const table = locate.tableVisualization(page)
  await table
    .getByRole('columnheader', { name: 'key' })
    .locator('.ag-header-cell-filter-button')
    .click()
  await page.locator('.ag-filter .ag-picker-field-wrapper').first().click()
  await page.getByRole('option', { name: 'Contains', exact: true }).click()
  await page.locator('.ag-filter input[type=text]').first().fill('k499')
  // k499 is among the rows that came with the view, the others are not.
  const found = [499, 4990, 4991, 4992, 4993, 4994, 4995, 4996, 4997, 4998, 4999]
  for (const [i, place] of found.entries()) {
    await expect(key(i)).toHaveText(`k${place}`)
    await expect(val(i)).toHaveText(`${value(place)}`)
  }
  await expect(row(page, found.length)).toHaveCount(0)
  await expect(table.getByRole('alert')).toBeHidden()
})

/** Where the engine cannot be asked for pages: the rows up to the limit, which can be raised. */
async function expectLimitedList(page: Page) {
  const table = locate.tableVisualization(page)
  const mark = visualizationRequestMark()
  await expect(cell(page, 0)).toHaveText(`${value(0)}`)
  await expect(table).toContainText('of 5000 rows (Sorting/Filtering disabled).')
  await table.getByRole('columnheader', { name: 'Value' }).click()
  await table.getByRole('columnheader', { name: '#' }).click()
  await expect(cell(page, 0)).toHaveText(`${value(0)}`)
  await expect(table).not.toContainText('No Rows To Show')
  await scrollTo(page, 1)
  await expect(cell(page, PAGE - 1)).toHaveText(`${value(PAGE - 1)}`)

  await table.locator('select').selectOption('5000')
  await expect(table).not.toContainText('disabled')
  await table.getByRole('columnheader', { name: 'Value' }).click()
  await table.getByRole('columnheader', { name: 'Value' }).click()
  await scrollTo(page, 0)
  await expect(cell(page, 0)).toHaveText(`${largest}`)

  // A lower limit: the rows are not sorted, as the label says.
  await table.locator('select').selectOption('1000')
  await expect(table).toContainText('of 5000 rows (Sorting/Filtering disabled).')
  await expect(cell(page, 0)).toHaveText(`${value(0)}`)
  await expect(
    table.getByRole('columnheader', { name: 'Value' }).locator('.ag-sort-descending-icon'),
  ).toBeHidden()
  expect(visualizationRequestsSince(mark, ROWS)).toEqual([])
}
const limitedView = (args: string[]) => view('first', Number(args.at(-1)))

test('a long list in the component browser’s preview has the row limit', async ({
  editorPage,
  page,
}) => {
  await editorPage
  answerVisualization(VIEW, limitedView)
  await locate.addNewNodeButton(page).click()
  await locate.componentBrowserInput(page).fill('Table.ne')
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveText('Table.new')
  await page.keyboard.press('Shift+Enter')
  await expectLimitedList(page)
})

test.describe('In a function frame', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    result = prices.map item->',
            '        gross = item * 2',
            '        gross.round',
            '',
          ].join('\n'),
        ),
    },
  })

  test('a long list has the row limit', async ({ editorPage, page }) => {
    answerVisualization(VIEW, limitedView)
    await locate.frameToggle(editorPage.locateNodes('result')).click()
    const body = locate.frameBodyNodes(page)
    await expect(body).toHaveCount(2)
    await mockFrameBodyValues(page, [
      { expression: { binding: 'result', expr: 'item * 2' }, update: {} },
    ])
    await body.nth(0).hover()
    await locate.toggleVisualizationButton(body.nth(0)).click()
    await locate.toggleVisualizationSelectorButton(page).click()
    await page
      .getByTestId('visualization-selector-entries')
      .getByText('Table', { exact: true })
      .click()
    await expectLimitedList(page)
  })
})

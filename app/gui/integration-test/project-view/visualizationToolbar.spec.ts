/* eslint-disable camelcase -- the visualization's data, as Enso names it. */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Page } from 'integration-test/base'
import type { MockLocalApi } from 'integration-test/mock/localApi'
import * as actions from './actions'
import * as locate from './locate'

const SCATTER_PLOT = 'Standard.Visualization.Scatter_Plot.process_to_json_text'

const BRUSH_ACTION = {
  id: 'brush_filter',
  label: 'Filter To Selection',
  icon: '',
  kind: 'chain',
  template: 'filter {{@column}} (..Between {{#min}} {{#max}})',
}

/** An action a library type offers for its value: a button of its own. */
const LIBRARY_ACTION = {
  id: 'detrend',
  label: 'Detrend',
  icon: 'add',
  kind: 'chain',
  template: 'detrend',
}

/** Two series, a choice of x and a library's action: seven tools, of which the narrowest node has room for two. */
const SERIES_DATA = {
  data: [
    { x: 0, y: 1, '(y_multi 0)': 10, row_number: 0 },
    { x: 1, y: 2, '(y_multi 0)': 20, row_number: 1 },
    { x: 2, y: 3, '(y_multi 0)': 30, row_number: 2 },
  ],
  axis: { x: { label: 'x' }, y: { label: 'a' }, '(y_multi 0)': { label: 'b' } },
  is_multi_series: true,
  x_column: 'x',
  x_columns: ['x', 'a', 'b'],
  x_value_type: 'Integer',
  error_message: null,
  actions: [BRUSH_ACTION, LIBRARY_ACTION],
}

/** Three tools, which fit. */
const VECTOR_DATA = { ...SERIES_DATA, is_multi_series: false, x_columns: [], actions: [] }

const more = (page: Page) => page.getByRole('button', { name: 'More visualization tools' })
const inRow = (page: Page, name: string) =>
  page.locator('.VisualizationToolbar').getByRole('button', { name, exact: true })

/** Shows the plot in the node, which is as narrow as a visualization gets. */
async function showPlot(
  page: Page,
  editorPage: EditorPageActions,
  localApi: MockLocalApi,
  data: object,
) {
  await editorPage.mockExpressionUpdate('aggregated', { type: ['Standard.Table.Table.Table'] })
  await actions.openVisualization(page, 'Scatter Plot')
  await expect(locate.scatterplotVisualization(page)).toExist()
  await localApi.updateVisualization(SCATTER_PLOT, data)
  await expect(page.locator('.scatterPoint')).not.toHaveCount(0)
}

test('Tools with no room are in a menu, in order', async ({ editorPage, page, localApi }) => {
  await showPlot(page, editorPage, localApi, SERIES_DATA)
  await expect(inRow(page, 'Enable Selection')).toBeVisible()
  await expect(inRow(page, 'Zoom to Selected')).toBeVisible()
  await expect(inRow(page, 'Reset scatterplot view')).toBeHidden()
  await more(page).click()
  await expect(page.getByRole('menuitem')).toHaveText([
    'Reset scatterplot view',
    'Create component of selected points',
    'X Axis: Automatic',
    'Y Axis Label: No Label',
    'Detrend',
  ])
  await expect(
    page.getByRole('menuitem', { name: 'Create component of selected points' }),
  ).toBeDisabled()

  // With everything fitting again, the menu and its button go.
  await localApi.updateVisualization(SCATTER_PLOT, VECTOR_DATA)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(more(page)).toHaveCount(0)
  await expect(inRow(page, 'Reset scatterplot view')).toBeVisible()
})

test("A library's action works from the menu", async ({ editorPage, page, localApi }) => {
  await showPlot(page, editorPage, localApi, SERIES_DATA)
  const nodeCount = await locate.graphNode(page).count()
  await more(page).click()
  await page.getByRole('menuitem', { name: 'Detrend' }).click()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
  await expect(locate.graphNode(page).last()).toContainText('detrend')
})

test('A wide plot has every tool in its row', async ({ editorPage, page, localApi }) => {
  await showPlot(page, editorPage, localApi, SERIES_DATA)
  await actions.enterScatterplotFullscreen(page, locate.graphNodeByBinding(page, 'aggregated'))
  await expect(more(page)).toHaveCount(0)
  await expect(inRow(page, 'Choose Y Axis Label')).toBeVisible()

  // The menu of a narrow fullscreen plot is drawn over it.
  await page.setViewportSize({ width: 420, height: 700 })
  await more(page).click()
  const item = page.getByRole('menuitem', { name: 'Y Axis Label: No Label' })
  await expect(item).toBeInViewport()
  // By keyboard: a window this narrow has no room for the list beside its row.
  await item.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.locator('.label-y')).toHaveText('b')
})

test('The menu is worked by keyboard', async ({ editorPage, page, localApi }) => {
  await showPlot(page, editorPage, localApi, SERIES_DATA)
  await more(page).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Reset scatterplot view' })).toBeFocused()
  // Past the disabled entry and the x picker, into the y picker's list, and choose its second series.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('menuitemradio', { name: 'No Label' })).toBeFocused()
  await expect(page.getByRole('menuitemradio', { name: 'No Label' })).toBeChecked()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Space')
  await expect(page.locator('.label-y')).toHaveText('a')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(more(page)).toBeFocused()
  // Keys meant for the menu are not the graph's: Space would hide the visualization.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(locate.scatterplotVisualization(page)).toBeVisible()
})

test('A selection is still there for the menu to use', async ({ editorPage, page, localApi }) => {
  await showPlot(page, editorPage, localApi, SERIES_DATA)
  await inRow(page, 'Enable Selection').click()
  const area = (await locate.scatterplotArea(page).boundingBox())!
  await page.mouse.move(area.x + 2, area.y + 2)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width - 2, area.y + area.height - 2, { steps: 5 })
  await page.mouse.up()
  const nodeCount = await locate.graphNode(page).count()
  await more(page).click()
  await page.getByRole('menuitem', { name: 'Create component of selected points' }).click()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 3)
})

// The scatter plot's data format's field names are snake_case (`is_multi_series`, …).
/* eslint-disable camelcase */

import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Page } from 'integration-test/base'
import type { MockLocalApi } from 'integration-test/mock/localApi'
import {
  visualizationRequestMark,
  visualizationRequestsSince,
} from 'integration-test/mock/lsHandler'
import * as actions from './actions'
import * as locate from './locate'

const SCATTER_PLOT = 'Standard.Visualization.Scatter_Plot.process_to_json_text'

/** The action of a point's row, as `Scatter_Plot.process_to_json_text` sends it for a table. */
const TABLE_ROW_ACTION = {
  id: 'open_row',
  label: 'Get Row',
  icon: 'select_row',
  kind: 'chain',
  template: 'get_row {{#index}}',
}

/** The action of the brush, which only a table offers. */
const BRUSH_ACTION = {
  id: 'brush_filter',
  label: 'Filter To Selection',
  icon: '',
  kind: 'chain',
  template: 'filter {{@column}} (..Between {{#min}} {{#max}})',
}

/** What `Scatter_Plot.process_to_json_text` sends for a table with columns `x` and `y`. */
const SCATTER_DATA = {
  data: [
    { x: 0, y: 3, row_number: 0 },
    { x: 1, y: 1, row_number: 1 },
    { x: 2, y: 2, row_number: 2 },
  ],
  axis: { x: { label: 'x' }, y: { label: 'y' } },
  is_multi_series: false,
  x_value_type: 'Integer',
  error_message: null,
  actions: [TABLE_ROW_ACTION, BRUSH_ACTION],
}

/** What it sends for a vector of the same values: a point is an item, and there is no brush. */
const VECTOR_DATA = {
  ...SCATTER_DATA,
  axis: null,
  actions: [
    {
      id: 'open_row',
      label: 'Get Item',
      icon: 'select_row',
      kind: 'chain',
      template: 'at {{#index}}',
    },
  ],
}

/** Shows `data` in the scatter plot of the `aggregated` node, in fullscreen. */
async function showScatterplot(
  page: Page,
  editorPage: EditorPageActions,
  localApi: MockLocalApi,
  data: object,
) {
  await editorPage.mockExpressionUpdate('aggregated', { type: ['Standard.Table.Table.Table'] })
  await actions.openVisualization(page, 'Scatter Plot')
  await expect(locate.scatterplotVisualization(page)).toExist()
  await localApi.updateVisualization(SCATTER_PLOT, data)
  // Fullscreen gives the plot room: in the node it is too small for the toolbar to clear its resize handle.
  await actions.enterScatterplotFullscreen(page, locate.graphNodeByBinding(page, 'aggregated'))
}

/** Scenario: a double-clicked point becomes the component of its row. */
test('A double-clicked point makes its row node', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, SCATTER_DATA)
  const nodeCount = await locate.graphNode(page).count()
  await page.locator('.scatterPoint').nth(1).dblclick()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
  const node = locate.graphNode(page).last()
  await expect(node).toContainText('get_row')
  await expect(node.getByRole('textbox')).toHaveValue('1')
})

/** Scenario: a vector's point is an item (`at`), and only a table can be filtered by a brush. */
test('A vector offers its item but not the brush', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, VECTOR_DATA)
  await expect(page.getByRole('button', { name: 'Enable Selection' })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Create component of selected points' }),
  ).toHaveCount(0)
  const nodeCount = await locate.graphNode(page).count()
  await page.locator('.scatterPoint').nth(1).dblclick()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
  const node = locate.graphNode(page).last()
  await expect(node).toContainText(/node1\s*at/)
  await expect(node.getByRole('textbox')).toHaveValue('1')
})

/** The first number of the x axis. */
async function firstTick(page: Page) {
  const text = await page.locator('.axis-x .tick text').first().textContent()
  return Number(text!.replace('−', '-'))
}

/** Scenario: the wheel and the right button work on the plot without enabling selection first. */
test('The plot is zoomed and moved without selection enabled', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SCATTER_DATA)
  const box = (await locate.scatterplotVisualization(page).boundingBox())!
  await expect(page.locator('.scatterPoint')).toHaveCount(SCATTER_DATA.data.length)
  const start = -0.2
  await expect.poll(() => firstTick(page)).toBe(start)
  // Between the points.
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6)

  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -100)
  await page.keyboard.up('Control')
  await expect.poll(() => firstTick(page)).toBeGreaterThan(start)

  // Sideways alone, once the gesture before it has ended (d3 joins wheel events for 150 ms).
  await page.waitForTimeout(300)
  const zoomed = await firstTick(page)
  await page.mouse.wheel(300, 0)
  await expect.poll(() => firstTick(page)).toBeGreaterThan(zoomed)

  await page.getByRole('button', { name: 'Reset scatterplot view' }).click()
  await expect.poll(() => firstTick(page)).toBe(start)
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 5 })
  await page.mouse.up({ button: 'right' })
  await expect.poll(() => firstTick(page)).toBeGreaterThan(start)
})

/** The ranges under the selection rectangle, as `[xMin, xMax, yMin, yMax]`, for `SCATTER_DATA`. */
async function selectedRanges(page: Page) {
  const area = locate.scatterplotArea(page)
  const selection = locate.scatterplotSelection(page)
  const width = Number(await area.getAttribute('width'))
  const height = Number(await area.getAttribute('height'))
  const left = Number(await selection.getAttribute('x'))
  const top = Number(await selection.getAttribute('y'))
  const right = left + Number(await selection.getAttribute('width'))
  const bottom = top + Number(await selection.getAttribute('height'))
  // The points span 0..2 across and 1..3 up, and the axes a tenth of that more at each end.
  const x = (pixel: number) => -0.2 + 2.4 * (pixel / width)
  const y = (pixel: number) => 3.2 - 2.4 * (pixel / height)
  return [x(left), x(right), y(bottom), y(top)]
}

/** Scenario: a selection is of ranges of the data, and stays on them when the plot changes size. */
for (const change of [
  'the node plot going fullscreen',
  'a smaller window',
  'a smaller window, with selection switched off',
] as const) {
  test(`A selection keeps its ranges through ${change}`, async ({ editorPage, page, localApi }) => {
    const fromNode = change === 'the node plot going fullscreen'
    await editorPage.mockExpressionUpdate('aggregated', { type: ['Standard.Table.Table.Table'] })
    await actions.openVisualization(page, 'Scatter Plot')
    await localApi.updateVisualization(SCATTER_PLOT, SCATTER_DATA)
    const node = locate.graphNodeByBinding(page, 'aggregated')
    const plot = locate.scatterplotVisualization(page)
    await expect(page.locator('.scatterPoint')).toHaveCount(SCATTER_DATA.data.length)
    if (!fromNode) await actions.enterScatterplotFullscreen(page, node)

    await page.getByRole('button', { name: 'Enable Selection' }).click()
    const box = (await plot.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 })
    await page.mouse.up()
    const selected = await selectedRanges(page)
    // The rectangle stays, and no longer follows the pointer.
    if (change === 'a smaller window, with selection switched off')
      await page.getByRole('button', { name: 'Enable Selection' }).click()

    if (fromNode) await actions.enterScatterplotFullscreen(page, node)
    else {
      await page.setViewportSize({ width: 1200, height: 900 })
      await expect(plot.locator(':scope > svg')).toHaveAttribute('width', '1200')
    }

    const mark = visualizationRequestMark()
    await page.getByRole('button', { name: 'Zoom to Selected' }).click()
    await expect.poll(() => visualizationRequestsSince(mark, SCATTER_PLOT)).toHaveLength(1)
    const bounds: number[] = JSON.parse(visualizationRequestsSince(mark, SCATTER_PLOT)[0]![0]!)
    expect(bounds).toHaveLength(4)
    for (const [i, bound] of bounds.entries()) expect(bound).toBeCloseTo(selected[i]!, 6)
  })
}

/** Two series against one `x`, as `Scatter_Plot.process_to_json_text` sends them. */
const SERIES_DATA = {
  ...SCATTER_DATA,
  data: [
    { x: 0, y: 1, '(y_multi 0)': 10, row_number: 0 },
    { x: 1, y: 2, '(y_multi 0)': 20, row_number: 1 },
    { x: 2, y: 3, '(y_multi 0)': 30, row_number: 2 },
  ],
  axis: { x: { label: 'x' }, y: { label: 'a' }, '(y_multi 0)': { label: 'b' } },
  is_multi_series: true,
}

/** Drag a selection over the ranges `[from, to]`, on a plot whose axes span `domain`. */
async function selectRanges(
  page: Page,
  domain: { x: readonly [number, number]; y: readonly [number, number] },
  x: [number, number],
  y: [number, number],
) {
  await page.getByRole('button', { name: 'Enable Selection' }).click()
  const area = (await locate.scatterplotArea(page).boundingBox())!
  const [left, right] = domain.x
  const [bottom, top] = domain.y
  const at = (xValue: number, yValue: number) =>
    [
      area.x + (area.width * (xValue - left)) / (right - left),
      area.y + (area.height * (top - yValue)) / (top - bottom),
    ] as const
  await page.mouse.move(...at(x[0], y[1]))
  await page.mouse.down()
  await page.mouse.move(...at(x[1], y[0]), { steps: 5 })
  await page.mouse.up()
}

/** The axes of `SCATTER_DATA` and of `SERIES_DATA`: the points' span and a tenth at each end. */
const SCATTER_DOMAIN = { x: [-0.2, 2.2], y: [0.8, 3.2] } as const
const SERIES_DOMAIN = { x: [-0.2, 2.2], y: [-1.9, 32.9] } as const

const createFromSelection = (page: Page) =>
  page.getByRole('button', { name: 'Create component of selected points' })

/**
 * The filters the module's code makes, joined as one chain would write them. Each is a component of
 * its own, which reads the one before it, the first the visualized `aggregated`.
 */
async function filterCode(page: Page) {
  await locate.exitFullscreenButton(page).click()
  await page.keyboard.press('ControlOrMeta+`')
  await expect(locate.codeEditor(page)).toBeVisible()
  const read = () =>
    page.evaluate<string>(() => (window as any).__codeEditorApi.textContent() as string)
  await expect.poll(read).toContain('Between')
  const lines = (await read()).split('\n').filter((line) => line.includes('Between'))
  const parts = lines.map((line) => /^\s*(\w+) = (\w+)\.(.*)$/.exec(line)!)
  expect(parts.map((part) => part[2])).toEqual([
    'aggregated',
    ...parts.slice(0, -1).map((part) => part[1]),
  ])
  return parts.map((part) => part[3]).join(' . ')
}

/** Scenario: the component made of a selection filters to the points the rectangle holds. */
test('The component of a selection is bounded by its points', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SCATTER_DATA)
  // Around the points (1, 1) and (2, 2), and well clear of them.
  await selectRanges(page, SCATTER_DOMAIN, [0.7, 2.15], [0.85, 2.6])
  await createFromSelection(page).click()
  expect(await filterCode(page)).toContain(
    "filter 'x' (..Between 1 2) . filter 'y' (..Between 1 2)",
  )
})

test('A row of a multi-series plot counts by the points the selection holds', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SERIES_DATA)
  // Holds a=2 and b=20 at x=1, and a=3 at x=2: two rows, each kept with all its values.
  await selectRanges(page, SERIES_DOMAIN, [0.7, 2.15], [1.5, 25])
  await createFromSelection(page).click()
  expect(await filterCode(page)).toContain(
    "filter 'x' (..Between 1 2) . filter 'a' (..Between 2 3) . filter 'b' (..Between 20 30)",
  )
})

test('A selection of one series keeps its rows’ values of the others', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SERIES_DATA)
  // The points of `a`, 1 to 3; those of `b`, 10 to 30, are above.
  await selectRanges(page, SERIES_DOMAIN, [-0.1, 2.1], [0, 5])
  await createFromSelection(page).click()
  expect(await filterCode(page)).toContain(
    "filter 'x' (..Between 0 2) . filter 'a' (..Between 1 3) . filter 'b' (..Between 10 30)",
  )
})

test('A series with a value missing in the selected rows is not filtered', async ({
  editorPage,
  page,
  localApi,
}) => {
  const data = SERIES_DATA.data.map((row, i) => (i === 1 ? { ...row, '(y_multi 0)': null } : row))
  await showScatterplot(page, editorPage, localApi, { ...SERIES_DATA, data })
  await selectRanges(page, SERIES_DOMAIN, [-0.1, 2.1], [0, 5])
  await createFromSelection(page).click()
  const code = await filterCode(page)
  expect(code).toContain("filter 'x' (..Between 0 2) . filter 'a' (..Between 1 3)")
  // A range of `b` would drop the row that has none.
  expect(code).not.toContain("'b'")
})

test('A selection with no points makes no component', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, SCATTER_DATA)
  await selectRanges(page, SCATTER_DOMAIN, [0.3, 0.7], [1.5, 2.5])
  await expect(page.getByRole('button', { name: 'Zoom to Selected' })).toBeEnabled()
  await expect(createFromSelection(page)).toBeDisabled()
})

test('Without a selection the component is bounded by all the points', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SCATTER_DATA)
  await selectRanges(page, SCATTER_DOMAIN, [0.7, 2.15], [0.85, 2.6])
  // A click elsewhere drops the selection.
  await page.getByTestId('visualisationNodeType').click()
  await expect(page.getByRole('button', { name: 'Zoom to Selected' })).toBeDisabled()
  await createFromSelection(page).click()
  expect(await filterCode(page)).toContain(
    "filter 'x' (..Between 0 2) . filter 'y' (..Between 1 3)",
  )
})

const zone = { type: 'Time_Zone', constructor: 'parse', id: 'Europe/London' }

/** Date and time x values, as Enso sends them, and the code of the first two. */
const TEMPORAL = [
  {
    type: 'Date',
    values: [
      { year: 2026, month: 1, day: 31 },
      { year: 2026, month: 2, day: 28 },
      { year: 2026, month: 12, day: 31 },
    ],
    bounds: ['(Date.new 2026 1 31)', '(Date.new 2026 2 28)'],
  },
  {
    type: 'Date_Time',
    values: [
      {
        year: 2026,
        month: 1,
        day: 31,
        hour: 10,
        minute: 30,
        second: 0,
        nanosecond: 123000000,
        zone,
      },
      {
        year: 2026,
        month: 2,
        day: 28,
        hour: 23,
        minute: 59,
        second: 59,
        nanosecond: 999000500,
        zone,
      },
      { year: 2026, month: 12, day: 31, hour: 0, minute: 0, second: 0, nanosecond: 0, zone },
    ],
    bounds: [
      "(Date_Time.new 2026 1 31 10 30 0 nanosecond=123000000 zone=(Time_Zone.parse 'Europe/London'))",
      "(Date_Time.new 2026 2 28 23 59 59 nanosecond=999000500 zone=(Time_Zone.parse 'Europe/London'))",
    ],
  },
  {
    // `Time_Of_Day` is the constructor's type; the column's is `Time`.
    type: 'Time_Of_Day',
    values: [
      { hour: 9, minute: 30, second: 0, nanosecond: 5000000 },
      { hour: 12, minute: 0, second: 0, nanosecond: 0 },
      { hour: 23, minute: 59, second: 59, nanosecond: 999000000 },
    ],
    bounds: ['(Time_Of_Day.new 9 30 0 nanosecond=5000000)', '(Time_Of_Day.new 12 0 0)'],
  },
]

for (const { type, values, bounds } of TEMPORAL) {
  test(`The component of a selection on ${type} values writes them`, async ({
    editorPage,
    page,
    localApi,
  }) => {
    await showScatterplot(page, editorPage, localApi, {
      ...SCATTER_DATA,
      data: values.map((x, i) => ({
        x: { type, constructor: 'new', ...x },
        y: i + 1,
        row_number: i,
      })),
      x_value_type: type === 'Time_Of_Day' ? 'Time' : type,
    })
    await page.getByRole('button', { name: 'Enable Selection' }).click()
    // Around the first two points.
    const first = (await page.locator('.scatterPoint').nth(0).boundingBox())!
    const second = (await page.locator('.scatterPoint').nth(1).boundingBox())!
    await page.mouse.move(first.x - 8, first.y + first.height + 8)
    await page.mouse.down()
    await page.mouse.move(second.x + second.width + 8, second.y - 8, { steps: 5 })
    await page.mouse.up()
    await createFromSelection(page).click()
    expect(await filterCode(page)).toContain(
      `filter 'x' (..Between ${bounds[0]} ${bounds[1]}) . filter 'y' (..Between 1 2)`,
    )
  })
}

/** The bounds asked of Enso by "Zoom to Selected". */
async function zoomBounds(page: Page) {
  const mark = visualizationRequestMark()
  await page.getByRole('button', { name: 'Zoom to Selected' }).click()
  await expect.poll(() => visualizationRequestsSince(mark, SCATTER_PLOT)).toHaveLength(1)
  return visualizationRequestsSince(mark, SCATTER_PLOT)[0]![0]!
}

/** Scenario: a zoom asks for the rows in the rectangle, `x` bounds first, as Enso takes them. */
test('A zoom asks for the x range, then the y range', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, SCATTER_DATA)
  await selectRanges(page, SCATTER_DOMAIN, [0.5, 1.5], [2.5, 3])
  const [xMin, xMax, yMin, yMax] = JSON.parse(await zoomBounds(page)) as number[]
  expect([xMin, xMax, yMin, yMax].map((bound) => Math.round(bound! * 10) / 10)).toEqual([
    0.5, 1.5, 2.5, 3,
  ])
})

/** Show the points of one `TEMPORAL` entry, and drag a rectangle around the first two. */
async function selectTemporal(
  page: Page,
  editorPage: EditorPageActions,
  localApi: MockLocalApi,
  type: string,
  values: object[],
) {
  await showScatterplot(page, editorPage, localApi, {
    ...SCATTER_DATA,
    data: values.map((x, i) => ({
      x: { type, constructor: 'new', ...x },
      y: i + 1,
      row_number: i,
    })),
    x_value_type: type === 'Time_Of_Day' ? 'Time' : type,
  })
  await page.getByRole('button', { name: 'Enable Selection' }).click()
  const first = (await page.locator('.scatterPoint').nth(0).boundingBox())!
  const second = (await page.locator('.scatterPoint').nth(1).boundingBox())!
  await page.mouse.move(first.x - 8, first.y + first.height + 8)
  await page.mouse.down()
  await page.mouse.move(second.x + second.width + 8, second.y - 8, { steps: 5 })
  await page.mouse.up()
}

for (const { type, values } of TEMPORAL) {
  test(`A zoom on ${type} values asks in Enso values, and can be reset`, async ({
    editorPage,
    page,
    localApi,
  }) => {
    await selectTemporal(page, editorPage, localApi, type, values)
    const value = String.raw`\(${type}\.new [^()]*(\(Time_Zone\.parse 'Europe/London'\))?\)`
    const number = String.raw`-?[.0-9]+`
    expect(await zoomBounds(page)).toMatch(
      new RegExp(String.raw`^\[${value}, ${value}, ${number}, ${number}\]$`),
    )
    const mark = visualizationRequestMark()
    await page.getByRole('button', { name: 'Reset scatterplot view' }).click()
    await expect
      .poll(() => visualizationRequestsSince(mark, SCATTER_PLOT))
      .toEqual([['Nothing', '15000']])
  })
}

test('There is no zoom on date-times of more than one zone', async ({
  editorPage,
  page,
  localApi,
}) => {
  const { type, values } = TEMPORAL[1]!
  const elsewhere = { type: 'Time_Zone', constructor: 'parse', id: 'America/New_York' }
  await selectTemporal(page, editorPage, localApi, type, [
    values[0]!,
    values[1]!,
    { ...values[2]!, zone: elsewhere },
  ])
  // The selected points are of one zone: their component can be made.
  await expect(createFromSelection(page)).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Zoom to Selected' })).toBeDisabled()
})

/** `SCATTER_DATA` for a table with a second number, as sent with `x` chosen by itself. */
const CHOICE_DATA = { ...SCATTER_DATA, x_column: 'x', x_columns: ['x', 'y', 'other'] }

/** What it sends with the column `other` as x. */
const OTHER_DATA = {
  ...CHOICE_DATA,
  data: [
    { x: 100, y: 3, row_number: 0 },
    { x: 200, y: 1, row_number: 1 },
    { x: 300, y: 2, row_number: 2 },
  ],
  axis: { x: { label: 'other' }, y: { label: 'y' } },
  x_column: 'other',
}

const xPicker = (page: Page) => page.getByRole('button', { name: 'Choose X Axis Column' })

/** Chooses `option` as x, and waits for the request; returns its arguments. */
async function chooseX(page: Page, localApi: MockLocalApi, option: string, data: object) {
  // A menu that closes stays in the page while it fades, with the names it had: the next menu
  // may offer the same ones.
  await expect(page.locator('.DropDownPanel')).toHaveCount(0)
  const mark = visualizationRequestMark()
  await xPicker(page).click()
  await page.getByRole('button', { name: option, exact: true }).click()
  await expect.poll(() => visualizationRequestsSince(mark, SCATTER_PLOT)).not.toHaveLength(0)
  await localApi.updateVisualization(SCATTER_PLOT, data)
  return visualizationRequestsSince(mark, SCATTER_PLOT).at(-1)!
}

/** Scenario: the chosen column is asked for, labels the axis, and is what a selection filters. */
test('Choosing the column of the x axis', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, CHOICE_DATA)
  await expect(xPicker(page)).toContainText('Automatic')

  // A zoom is of one column's values, and goes with it.
  await selectRanges(page, SCATTER_DOMAIN, [0.5, 1.5], [0.9, 2.5])
  await page.getByRole('button', { name: 'Zoom to Selected' }).click()
  expect(await chooseX(page, localApi, 'other', OTHER_DATA)).toEqual([
    'Nothing',
    '15000',
    "'other'",
  ])
  await expect(page.locator('.label-x')).toHaveText('other')
  await expect(xPicker(page)).toContainText('other')
  await expect.poll(() => firstTick(page)).toBeGreaterThan(50)

  // Selection is still enabled, and `selectRanges` presses its toggle.
  await page.getByRole('button', { name: 'Enable Selection' }).click()
  await selectRanges(page, { x: [80, 320], y: [0.8, 3.2] }, [90, 250], [0.9, 3.1])
  await createFromSelection(page).click()
  expect(await filterCode(page)).toMatch(/filter 'other' \(\.\.Between 100 200\)/)
})

/** Scenario: the choice is kept while the column exists, also when the plot is hidden. */
test('The chosen x column is kept while the data has it', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, CHOICE_DATA)
  await chooseX(page, localApi, 'other', OTHER_DATA)
  await expect(page.locator('.label-x')).toHaveText('other')

  // Without the column, the plot chooses by itself; with it back, the choice holds again.
  await localApi.updateVisualization(SCATTER_PLOT, { ...CHOICE_DATA, x_columns: ['x', 'y'] })
  await expect(xPicker(page)).toContainText('Automatic')
  await localApi.updateVisualization(SCATTER_PLOT, OTHER_DATA)
  await expect(xPicker(page)).toContainText('other')

  await locate.exitFullscreenButton(page).click()
  const node = locate.graphNodeByBinding(page, 'aggregated')
  await node.click({ position: { x: 8, y: 8 } })
  await locate.toggleVisualizationButton(page).click()
  await expect(locate.scatterplotVisualization(page)).toBeHidden()
  await locate.toggleVisualizationButton(page).click()
  await expect(locate.scatterplotVisualization(page)).toExist()
  // In the node there is no room for the picker in the toolbar's row.
  await page.getByRole('button', { name: 'More visualization tools' }).click()
  await expect(page.getByRole('menuitem', { name: 'X Axis: other' })).toBeVisible()
})

/** Scenario: row numbers are not a column, so no filter can be made of a selection of them. */
test('Row numbers on the x axis', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, {
    ...SCATTER_DATA,
    x_column: null,
    x_columns: ['y'],
  })
  await expect(xPicker(page)).toContainText('Automatic')
  await selectRanges(page, SCATTER_DOMAIN, [0.5, 1.5], [0.9, 2.5])
  await expect(createFromSelection(page)).toBeDisabled()

  // A column the data does not choose by itself, and the way back.
  await chooseX(page, localApi, 'y', { ...SCATTER_DATA, x_column: 'y', x_columns: ['y'] })
  expect(await chooseX(page, localApi, 'Automatic', { ...SCATTER_DATA, x_column: null })).toEqual([
    'Nothing',
    '15000',
  ])
})

/** Scenario: a column of the y axis chosen as x leaves the series. */
test('A series chosen as x is no longer a series', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, {
    ...SERIES_DATA,
    x_column: 'x',
    x_columns: ['x', 'a', 'b'],
  })
  const yPicker = page.getByRole('button', { name: 'Choose Y Axis Label' })
  await yPicker.click()
  await page.getByRole('button', { name: 'a', exact: true }).click()
  await expect(page.locator('.label-y')).toHaveText('a')

  await chooseX(page, localApi, 'a', { ...SCATTER_DATA, x_column: 'a', x_columns: ['x', 'a', 'b'] })
  await expect(yPicker).toHaveCount(0)
  await expect(page.locator('.scatterPoint')).toHaveCount(3)
  // The legend of the two series goes with them.
  await expect(page.locator('.ScatterplotVisualization svg > g > circle')).toHaveCount(0)
})
/** The tick labels that overlap a neighbour or leave the plot, and how many show on each axis. */
function tickLabels(page: Page) {
  return page.locator('.ScatterplotVisualization svg').evaluate((svg) => {
    const plot = svg.getBoundingClientRect()
    const wrong: string[] = []
    const shown = ['.axis-x', '.axis-y'].map((axis) => {
      const labels = [...svg.querySelectorAll(`${axis} .tick text`)]
        .filter((text) => text.textContent)
        .map((text) => ({ text: text.textContent!, box: text.getBoundingClientRect() }))
      for (const [i, { text, box }] of labels.entries()) {
        if (box.left < plot.left - 0.5 || box.right > plot.right + 0.5) wrong.push(`${text} cut`)
        const next = labels[i + 1]
        if (
          next &&
          box.left < next.box.right &&
          next.box.left < box.right &&
          box.top < next.box.bottom &&
          next.box.top < box.bottom
        )
          wrong.push(`${text} over ${next.text}`)
      }
      return labels.length
    })
    return { wrong, x: shown[0]!, y: shown[1]! }
  })
}

/** Twenty-four points along `x`, with large values for y. */
const pointsAlong = (x: (i: number) => object | number) =>
  Array.from({ length: 24 }, (_, i) => ({
    x: x(i),
    y: 1_000_000_000 + i * 150_000_000,
    row_number: i,
  }))

const AXES = [
  {
    // Days of two months: d3 puts the last day of one beside the first of the next.
    type: 'Date',
    data: pointsAlong((i) => {
      const day = new Date(Date.UTC(2026, 0, 1 + i * 1.4))
      return {
        type: 'Date',
        constructor: 'new',
        year: 2026,
        month: day.getUTCMonth() + 1,
        day: day.getUTCDate(),
      }
    }),
  },
  {
    type: 'Date_Time',
    data: pointsAlong((i) => ({
      type: 'Date_Time',
      constructor: 'new',
      year: 2026,
      month: 1,
      day: 30 + (i % 2),
      hour: i,
      minute: 0,
      second: 0,
      nanosecond: 0,
    })),
  },
  {
    type: 'Time',
    data: pointsAlong((i) => ({
      type: 'Time_Of_Day',
      constructor: 'new',
      hour: i,
      minute: 30,
      second: 0,
      nanosecond: 0,
    })),
  },
  { type: 'Integer', data: pointsAlong((i) => 5_000_000_000 + i * 70_000_000) },
]

for (const { type, data } of AXES) {
  test(`Tick labels of ${type} values have room`, async ({ editorPage, page, localApi }) => {
    await showScatterplot(page, editorPage, localApi, {
      ...SCATTER_DATA,
      data,
      x_value_type: type,
    })
    const expectRoom = async () => {
      await expect.poll(async () => (await tickLabels(page)).wrong).toEqual([])
      const shown = await tickLabels(page)
      expect(shown.x).toBeGreaterThan(0)
      expect(shown.y).toBeGreaterThan(0)
    }
    await expectRoom()
    // The size of a node.
    await locate.exitFullscreenButton(page).click()
    await expect(locate.exitFullscreenButton(page)).toHaveCount(0)
    await expectRoom()
  })
}

const yPicker = (page: Page) => page.getByRole('button', { name: 'Choose Y Axis Label' })

/** Two series, and a choice of x. */
const SAVED_DATA = { ...SERIES_DATA, x_column: 'x', x_columns: ['x', 'a', 'b'] }

/** Choose `a` as the y axis' label and `b` as x. */
async function chooseBoth(page: Page, localApi: MockLocalApi) {
  await yPicker(page).click()
  await page.getByRole('button', { name: 'a', exact: true }).click()
  await expect(page.locator('.label-y')).toHaveText('a')
  // Choices made within a moment of each other are one undo step, as other edits are.
  await page.waitForTimeout(700)
  await chooseX(page, localApi, 'b', SAVED_DATA)
  await expect(xPicker(page)).toContainText('b')
}

/** Scenario: a choice is an edit like any other: undone and redone one at a time. */
test('The choices of the axes are undone and redone', async ({ editorPage, page, localApi }) => {
  await showScatterplot(page, editorPage, localApi, SAVED_DATA)
  await chooseBoth(page, localApi)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(xPicker(page)).toContainText('Automatic')
  await expect(yPicker(page)).toContainText('a')
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(yPicker(page)).toContainText('No Label')
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(xPicker(page)).toContainText('b')
  await expect(yPicker(page)).toContainText('a')
})

/** Scenario: a copy of a node shows what the node shows. */
test('A pasted node has the choices of the copied one', async ({ editorPage, page, localApi }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await showScatterplot(page, editorPage, localApi, SAVED_DATA)
  await chooseBoth(page, localApi)
  await locate.exitFullscreenButton(page).click()
  await locate.graphNodeByBinding(page, 'aggregated').click({ position: { x: 8, y: 8 } })
  const nodeCount = await locate.graphNode(page).count()
  const mark = visualizationRequestMark()
  await page.keyboard.press('ControlOrMeta+C')
  await page.keyboard.press('ControlOrMeta+V')
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
  // The copy's visualization is open, as the original's, and asks for the chosen column.
  await expect.poll(() => visualizationRequestsSince(mark, SCATTER_PLOT).at(-1)).toContain("'b'")
})

/** Scenario: choices that had not reached the file survive a new server session. */
test('The choices are kept when the server session is replaced', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SAVED_DATA)
  await chooseBoth(page, localApi)
  await locate.exitFullscreenButton(page).click()
  const mark = visualizationRequestMark()
  localApi.replaceServerSession()
  await expect.poll(() => visualizationRequestsSince(mark, SCATTER_PLOT).at(-1)).toContain("'b'")
})

/** Scenario: the filters of a selection are components of their own, made together. */
test('The filters of a selection stand in a column and are undone together', async ({
  editorPage,
  page,
  localApi,
}) => {
  await showScatterplot(page, editorPage, localApi, SERIES_DATA)
  const nodeCount = await locate.graphNode(page).count()
  await selectRanges(page, SERIES_DOMAIN, [0.5, 1.5], [0, 25])
  await createFromSelection(page).click()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 3)
  await locate.exitFullscreenButton(page).click()
  // The last, which has the result of them all, is the selected one.
  await expect(locate.selectedNodes(page)).toHaveCount(1)
  await expect(locate.selectedNodes(page)).toContainText(/filter.b./)

  const filters = locate
    .graphNode(page)
    .filter({ hasText: 'filter' })
    .filter({ hasText: 'Between' })
  await expect(filters).toHaveCount(3)
  const boxes = async () => {
    const all = await Promise.all((await locate.graphNode(page).all()).map((n) => n.boundingBox()))
    return all.map((box) => box!)
  }
  await expect
    .poll(async () => {
      const all = await boxes()
      return all.some((a, i) =>
        all
          .slice(i + 1)
          .some(
            (b) =>
              a.x < b.x + b.width &&
              b.x < a.x + a.width &&
              a.y < b.y + b.height &&
              b.y < a.y + a.height,
          ),
      )
    })
    .toBe(false)
  const column = await Promise.all((await filters.all()).map((n) => n.boundingBox()))
  expect(new Set(column.map((box) => Math.round(box!.x))).size).toBe(1)
  expect(column.map((box) => box!.y)).toEqual(column.map((box) => box!.y).sort((a, b) => a - b))

  await page.keyboard.press('ControlOrMeta+Z')
  await expect(locate.graphNode(page)).toHaveCount(nodeCount)
})

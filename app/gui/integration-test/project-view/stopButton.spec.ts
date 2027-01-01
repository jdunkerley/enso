/** @file "Write All" as "Stop", and the components a Stop left without a value (#1203). */
import { expect, test, type Page } from 'integration-test/base'
import { mockRequestLog, mockRunReport } from 'integration-test/mock/lsHandler'
import { mockExpressionUpdate } from './expressionUpdates'
import * as locate from './locate'

const writeAll = (page: Page) => page.getByTestId('action:graph.recomputeAll')

const interrupts = () =>
  mockRequestLog.filter((method) => method === 'executionContext/interrupt').length

function stopped(page: Page, binding: string, wasRunning: boolean, written: boolean | null) {
  return mockExpressionUpdate(page, binding, {
    payload: { type: 'Stopped', wasRunning, written },
  })
}

test('Write All is Stop while a run is on, and Stopping… until it has ended', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const button = writeAll(page)
  await expect(button).toHaveAccessibleName('Write All')
  const width = (await button.boundingBox())!.width

  mockRunReport('started')
  await expect(button).toHaveAccessibleName('Stop')
  expect((await button.boundingBox())!.width).toBe(width)
  const before = interrupts()
  await button.click()
  await expect(button).toHaveAccessibleName(/Stopping…/)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect.poll(interrupts).toBe(before + 1)
  expect((await button.boundingBox())!.width).toBe(width)

  mockRunReport({ wasStopped: true })
  await expect(button).toHaveAccessibleName('Write All')
})

test('a stopped component says so, and Run computes it without writing', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'final')
  mockRunReport('started')
  await expect(writeAll(page)).toHaveAccessibleName('Stop')
  await stopped(page, 'final', true, false)
  mockRunReport({ wasStopped: true })

  const message = node.locator('.GraphNodeStoppedMessage')
  await expect(message).toHaveText(/^Stopped\s*Run$/)
  const recomputes = () => mockRequestLog.filter((m) => m === 'executionContext/recompute').length
  const before = recomputes()
  await message.getByRole('button', { name: 'Run the stopped components, writing nothing' }).click()
  await expect.poll(recomputes).toBe(before + 1)

  // An update of it ends its being stopped.
  await mockExpressionUpdate(page, 'final', { payload: { type: 'Value' } })
  await expect(message).toHaveCount(0)
})

test('while anything runs, a component offers to stop everything', async ({ editorPage, page }) => {
  await editorPage
  mockRunReport('started')
  await expect(writeAll(page)).toHaveAccessibleName('Stop')
  await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'final')).click({ button: 'right' })
  const before = interrupts()
  await page.getByRole('button', { name: 'Stop everything' }).click()
  await expect.poll(interrupts).toBe(before + 1)
})

test('a stopped component’s visualization keeps its data, dimmed and said to be old', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'final')
  await node.click({ position: { x: 8, y: 8 } })
  await locate.toggleVisualizationButton(page).click()
  const visualization = locate.anyVisualization(page)
  await locate.toggleVisualizationSelectorButton(page).click()
  await page.getByText('JSON').click()
  await expect(locate.jsonVisualization(page)).toContainText('items: [150 items]')
  const oldLine = visualization.getByTestId('visualization-before-stop')
  await expect(oldLine).toHaveCount(0)

  mockRunReport('started')
  await stopped(page, 'final', true, false)
  mockRunReport({ wasStopped: true })
  await expect(oldLine).toHaveText('From before the Stop')
  await expect(locate.jsonVisualization(page)).toContainText('items: [150 items]')
  await expect(visualization.locator('.VisualizationHostContainer')).toHaveCSS('opacity', '0.5')

  await mockExpressionUpdate(page, 'final', { payload: { type: 'Value' } })
  await expect(oldLine).toHaveCount(0)
  await expect(visualization.locator('.VisualizationHostContainer')).toHaveCSS('opacity', '1')
})

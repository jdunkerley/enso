/** @file "Write All" as "Stop", and the components a Stop left without a value (#1203). */
import type { Page } from '@playwright/test'
import { expect, test } from 'integration-test/base'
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
  await message.getByRole('button', { name: 'Run this component, writing nothing' }).click()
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

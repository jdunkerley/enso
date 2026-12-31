import { expect, test } from 'integration-test/base'
import * as actions from './actions'

test('A new, empty table can be resized, and keeps the size when filled in', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  const node = await actions.createTableNode(page)
  const widget = node.locator('.WidgetTableEditor')
  await expect(widget.locator('.ag-cell').first()).toBeVisible()
  const width = async () => (await widget.boundingBox())!.width
  const before = await width()

  const handle = (await widget.getByTestId('resize-handle-right').boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + 100, handle.y + handle.height / 2, {
    steps: 5,
  })
  await page.mouse.up()
  await expect.poll(width).toBeGreaterThan(before + 90)
  const resized = await width()
  // The write used to be refused here, with two errors in the console.
  expect(errors.filter((error) => /metadata|origin/i.test(error))).toEqual([])

  // Adding a column writes the table's argument, and filling a cell changes it.
  await widget.getByRole('button', { name: 'Add new column' }).click()
  await expect(widget.locator('.ag-header-cell-text')).toHaveText(['#', 'Column 1'])
  await expect.poll(width).toBeCloseTo(resized, 0)

  const cell = widget.locator('.ag-cell', { hasNotText: '0' }).first()
  await cell.click()
  await expect(cell).toBeFocused()
  await page.keyboard.type('Value')
  await page.keyboard.press('Enter')
  await expect(widget.locator('.ag-cell')).toHaveText(['0', 'Value', '', '1', '', ''])
  expect(await width()).toBeCloseTo(resized, 0)
})

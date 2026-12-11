import { expect, test, type Page } from 'integration-test/base'
import {
  mockCallSampleRequests,
  restoreMockMainFile,
  setMockCallSampleTotal,
  setMockMainFile,
} from 'integration-test/mock/lsHandler'

/**
 * A lambda written as an argument opens into a read-only frame of nodes below its node (spec:
 * `docs/superpowers/specs/2026-12-10-function-frames-design.md`, delivery step 3).
 */
test.describe('Function frames', () => {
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
            '    rate = 1.2',
            '    result = prices.map item->',
            '        gross = item * rate',
            '        gross.round',
            '    indexed = prices.map_with_index index-> item-> index * item',
            '    scaled = prices.map ((price) -> price * 2)',
            '',
          ].join('\n'),
        ),
    },
  })

  const ITEM_RATE = /item\s*\*\s*rate/
  const bodyNodes = (page: Page) => page.locator('.GraphNode[data-frame-host]')
  const frame = (page: Page) => page.getByTestId('function-frame')

  test('a block lambda shows its parameters and steps; a one-line lambda stays as code', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await expect(result.getByTestId('frame-summary')).toHaveText('item -> 2 steps')
    await expect(result).not.toContainText('gross.round')
    await expect(result.getByTestId('frame-toggle')).toBeVisible()

    const indexed = editorPage.locateNodes('indexed')
    await expect(indexed.getByTestId('frame-summary')).toHaveCount(0)
    await expect(indexed).toContainText(/index\s*->\s*item\s*->\s*index\s*\*\s*item/)
    await expect(indexed.getByTestId('frame-toggle')).toBeVisible()
    await expect(frame(page)).toHaveCount(0)
  })

  test('open, step through the calls and close', async ({ editorPage, page }) => {
    const result = editorPage.locateNodes('result')
    await result.getByTestId('frame-toggle').click()

    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(bodyNodes(page).nth(0)).toContainText('item')
    await expect(bodyNodes(page).nth(1)).toContainText('round')
    await expect(frame(page).getByTestId('frame-input')).toHaveText(['item'])
    // Opening selects the first call.
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(1)
    const stepper = frame(page).getByTestId('frame-stepper')
    await expect(stepper).toContainText('call 1 of 3')
    await expect(stepper.getByRole('button', { name: 'Previous call' })).toBeDisabled()

    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(2)
    await expect(stepper).toContainText('call 2 of 3')

    // A typed number picks the call too.
    await stepper.getByTestId('frame-call').click()
    const typed = stepper.getByRole('spinbutton', { name: 'Call number' })
    await typed.fill('3')
    await typed.press('Enter')
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(3)
    await expect(stepper.getByRole('button', { name: 'Next call' })).toBeDisabled()

    // The body nodes are read-only: a click selects nothing and opens no editor.
    await bodyNodes(page).nth(0).locator('.content').click()
    await expect(page.locator('.GraphNode.selected')).toHaveCount(0)

    await result.getByTestId('frame-toggle').click()
    await expect(bodyNodes(page)).toHaveCount(0)
    await expect(frame(page)).toHaveCount(0)
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(null)
    await expect(result.getByTestId('frame-summary')).toHaveText('item -> 2 steps')
  })

  test('a lambda in parentheses opens too, its parenthesised parameter is a chip', async ({
    editorPage,
    page,
  }) => {
    const scaled = editorPage.locateNodes('scaled')
    await scaled.getByTestId('frame-toggle').click()
    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(frame(page).getByTestId('frame-input')).toHaveText(['price'])
    // The engine is asked about the lambda itself.
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(1)
    await expect(frame(page).getByTestId('frame-stepper')).toContainText('call 1 of 3')
  })

  test('a curried lambda has an input per parameter', async ({ editorPage, page }) => {
    const indexed = editorPage.locateNodes('indexed')
    await indexed.getByTestId('frame-toggle').click()
    await expect(frame(page).getByTestId('frame-input')).toHaveText(['index', 'item'])
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toContainText('index')
  })

  test('a body that never ran shows `not run`', async ({ editorPage, page }) => {
    setMockCallSampleTotal(0)
    await editorPage.locateNodes('result').getByTestId('frame-toggle').click()
    await expect(frame(page).getByTestId('frame-not-run')).toHaveText('not run')
    await expect(frame(page).getByTestId('frame-stepper')).toHaveCount(0)
    // Its body nodes show no value from an earlier run.
    await expect(bodyNodes(page).first()).toHaveClass(/frameNoValues/)
  })

  test('hover works in a body node, editing does not', async ({ editorPage, page }) => {
    await editorPage.locateNodes('result').getByTestId('frame-toggle').click()
    const node = bodyNodes(page).nth(0)
    await expect(node).toContainText(ITEM_RATE)
    const port = node.getByText('rate', { exact: true })
    // Hover reaches the widgets: ports highlight, tooltips show.
    await port.hover({ timeout: 3000 })
    await expect.poll(() => port.evaluate((el) => el.matches(':hover'))).toBe(true)

    // But nothing edits the lambda, drags the node or selects it.
    const before = await node.boundingBox()
    await port.click()
    await port.dblclick()
    await page.keyboard.type('x')
    await page.mouse.down()
    await page.mouse.move((before?.x ?? 0) + 150, (before?.y ?? 0) + 80, { steps: 5 })
    await page.mouse.up()
    await expect(node).toContainText(ITEM_RATE)
    await expect(page.locator('.GraphNode.selected')).toHaveCount(0)
    expect(await node.boundingBox()).toEqual(before)
    await expect(bodyNodes(page)).toHaveCount(2)
  })
})

test.describe('Function frames: editing widgets', () => {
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
            '        label = "abc"',
            '        label + item.to_text',
            '',
          ].join('\n'),
        ),
    },
  })

  test('the widgets of a body node take no editing input', async ({ editorPage, page }) => {
    await editorPage.locateNodes('result').getByTestId('frame-toggle').click()
    const node = page.locator('.GraphNode[data-frame-host]').nth(0)
    await expect(node).toContainText('abc')
    const text = node.getByText('abc')
    await text.click()
    await text.dblclick()
    await page.keyboard.type('xyz')
    await page.keyboard.press('Enter')
    await expect(node).toContainText('abc')
    await expect(node).not.toContainText('xyz')
    await expect(page.locator('.GraphNode[data-frame-host] .cm-focused')).toHaveCount(0)
    await expect(page.locator('.GraphNode.selected')).toHaveCount(0)
  })
})

test.describe('Function frames: keyboard', () => {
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
            '        double = item * 2',
            '        double + 1',
            '',
          ].join('\n'),
        ),
    },
  })

  test('Tab does not reach an editing widget of a body node, and typing changes nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage.locateNodes('result').getByTestId('frame-toggle').click()
    const bodyNodes = page.locator('.GraphNode[data-frame-host]')
    await expect(bodyNodes).toHaveCount(2)
    // The number is an input: its value is not text.
    const number = bodyNodes.nth(0).locator('input')
    await expect(number).toHaveValue('2')
    const insideBody = () =>
      page.evaluate(() => document.activeElement?.closest('.GraphNode[data-frame-host]') != null)
    // Walk the whole tab order twice, typing at every stop.
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab')
      expect(await insideBody()).toBe(false)
      await page.keyboard.type('7')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Backspace')
    }
    await page.keyboard.press('Enter')
    await expect(number).toHaveValue('2')
    await expect(bodyNodes.nth(1).locator('input')).toHaveValue('1')
    await expect(bodyNodes.nth(0)).toContainText('item')
    await expect(bodyNodes).toHaveCount(2)
  })
})

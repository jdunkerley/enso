/** @file The pop-up of a long list scrolls through all of it, and draws only the rows near those in sight. */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  editMockMain,
  restoreMockMainFile,
  setMockMainFile,
  setMockNodeStates,
} from 'integration-test/mock/lsHandler'
import { mockMethodCallInfo } from './expressionUpdates'
import * as locate from './locate'

test.afterEach(restoreMockMainFile)

const READ = {
  module: 'Standard.Base.Data',
  definedOnType: 'Standard.Base.Data',
  name: 'read',
} as const
const numbers = (length: number) => Array.from({ length }, (_, i) => String(i + 1))

const popupOf = (page: Page) => page.getByTestId('list-popup')
const rowsOf = (popup: Locator) => popup.getByTestId('list-row')
const numbersOf = (popup: Locator) => popup.locator('.number')
/** The row of an item, by its number. */
const rowAt = (popup: Locator, number: number) =>
  popup.locator('.DraggableList > .item', {
    has: popup.page().locator('.number', { hasText: new RegExp(`^${number}$`) }),
  })
const removeAt = (popup: Locator, number: number) =>
  popup.getByRole('button', { name: `Remove item ${number}`, exact: true })
const scrollTo = (popup: Locator, row: number) =>
  popup.locator('.DraggableList').evaluate((list, row) => (list.scrollTop = (row - 1) * 28), row)

/** Items by their numbers, as far as they are in the code. */
async function itemsIn(page: Page) {
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
  const code: string = await page.evaluate(() => (window as any).__codeEditorApi.textContent())
  return code.match(/\[(.*)\]/)![1]!.split(', ')
}

function useList(items: string[]) {
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(
          `from Standard.Base import all\n\nmain =\n    line = Data.read [${items.join(', ')}]\n`,
        )
        setMockNodeStates([{ binding: 'line', position: { x: -16, y: 0 } }])
      },
    },
  })
}

async function openAt(page: Page, editorPage: EditorPageActions, from: 'count' | 'arrow') {
  await mockMethodCallInfo(page, 'line', { methodPointer: READ, notAppliedArguments: [1, 2] })
  const node = locate.graphNodeByBinding(page, 'line')
  await expect(node.locator('.WidgetTopLevelArgument')).toHaveCount(1)
  await editorPage
    .locateNodes('line')
    .getByTestId(from === 'count' ? 'hidden-items' : 'toggle-list')
    .click()
  const popup = popupOf(page)
  await expect(popup).toBeFocused()
  return popup
}

test.describe('A list of ten thousand items', () => {
  useList(numbers(10_000))

  test('is scrolled from end to end, with a few rows drawn at a time', async ({
    page,
    editorPage,
  }) => {
    const popup = await openAt(page, editorPage, 'count')
    await expect(popup).toContainText('path: 10000 items')
    await expect(rowAt(popup, 4)).toBeInViewport()
    await expect(rowAt(popup, 2)).not.toBeInViewport()
    await expect(popup.getByRole('button', { name: /^Show/ })).toHaveCount(0)
    // With the wheel, past what was drawn at first.
    await rowAt(popup, 6).hover()
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 250)
    await expect(rowAt(popup, 112)).toBeInViewport()
    for (const row of [5000, 9000, 300, 7777]) {
      await scrollTo(popup, row)
      for (const at of [row, row + 7]) await expect(rowAt(popup, at)).toBeInViewport()
      await expect(rowAt(popup, row).locator('input')).toHaveValue(`${row}`)
      expect(await rowsOf(popup).count()).toBeLessThan(50)
    }
    // What a screen reader says of it: which one it is, and of how many.
    await expect(rowAt(popup, 7777)).toHaveAttribute('aria-posinset', '7777')
    await expect(rowAt(popup, 7777)).toHaveAttribute('aria-setsize', '10000')
    await scrollTo(popup, 10_000)
    await expect(numbersOf(popup).last()).toHaveText('10000')
    await expect(rowsOf(popup).last()).toBeInViewport()
    await scrollTo(popup, 1)
    await expect(rowAt(popup, 1)).toBeInViewport()
  })

  test('is as wide when other items come into sight', async ({ page, editorPage }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    await scrollTo(popup, 9990)
    await expect(rowAt(popup, 9995)).toBeInViewport()
    const { width } = (await popup.boundingBox())!
    await scrollTo(popup, 1)
    await expect(rowAt(popup, 1)).toBeInViewport()
    expect((await popup.boundingBox())!.width).toBeCloseTo(width, 0)
  })

  test('is gone through with the keys', async ({ page, editorPage }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    // On the pop-up itself they scroll.
    await page.keyboard.press('ArrowDown')
    await expect(rowAt(popup, 1)).not.toBeInViewport()
    await expect(rowAt(popup, 2)).toBeInViewport()
    for (let i = 0; i < 20; i++) await page.keyboard.press('PageDown')
    await expect(rowAt(popup, 142)).toBeInViewport()
    await expect(popup).toBeFocused()
    // Tab goes on to what is in sight.
    await page.keyboard.press('Tab')
    await expect(rowAt(popup, 142).locator('input')).toBeFocused()
    await page.keyboard.press('Tab')
    // On the button of an item they go to that of another.
    await expect(removeAt(popup, 142)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(removeAt(popup, 143)).toBeFocused()
    for (let i = 0; i < 20; i++) await page.keyboard.press('PageDown')
    await expect(removeAt(popup, 283)).toBeFocused()
    await expect(removeAt(popup, 283)).toBeInViewport()
    await page.keyboard.press('ArrowUp')
    await expect(removeAt(popup, 282)).toBeFocused()
    await page.keyboard.press('End')
    await expect(removeAt(popup, 10_000)).toBeFocused()
    await expect(removeAt(popup, 10_000)).toBeInViewport()
    await page.keyboard.press('Tab')
    await expect(popup.getByTestId('add-list-item')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(removeAt(popup, 10_000)).toBeFocused()
    await page.keyboard.press('Home')
    await expect(removeAt(popup, 1)).toBeFocused()
    await expect(removeAt(popup, 1)).toBeInViewport()
  })

  test('gets an item at its end, which is then in sight', async ({ page, editorPage }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    await popup.getByTestId('add-list-item').click()
    await expect(popup).toContainText('10001 items')
    await expect(rowAt(popup, 10_001)).toBeInViewport()
    expect(await rowsOf(popup).count()).toBeLessThan(50)
  })
})

test.describe('An item far down a list', () => {
  useList(numbers(500))

  test('is kept with what is typed in it, wherever the list is scrolled to', async ({
    page,
    editorPage,
  }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    await scrollTo(popup, 200)
    const input = rowAt(popup, 203).locator('input')
    await input.fill('77')
    for (const row of [450, 1]) {
      await scrollTo(popup, row)
      await expect(rowAt(popup, row + 2)).toBeInViewport()
      await expect(input).toBeFocused()
      await expect(input).toHaveValue('77')
      await expect(input).not.toBeInViewport()
    }
    await page.keyboard.press('Enter')
    await expect(popup).toBeFocused()
    // From a button that is out of sight, Tab goes on to the next item, and back to where it is.
    await scrollTo(popup, 200)
    await removeAt(popup, 203).focus()
    await scrollTo(popup, 400)
    await expect(rowAt(popup, 402)).toBeInViewport()
    await expect(removeAt(popup, 203)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(rowAt(popup, 204).locator('input')).toBeFocused()
    await expect(rowAt(popup, 204)).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(popup).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    const items = await itemsIn(page)
    expect(items.slice(200, 205)).toEqual(['201', '202', '77', '204', '205'])
    expect(items).toHaveLength(500)
  })

  test('is removed and dragged, and the list stays where it is', async ({ page, editorPage }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    await scrollTo(popup, 200)
    const top = async () => popup.locator('.DraggableList').evaluate((list) => list.scrollTop)
    await expect(rowAt(popup, 203)).toBeInViewport()
    const before = await top()
    await removeAt(popup, 203).click()
    await expect(popup).toContainText('499 items')
    await expect(rowAt(popup, 203).locator('input')).toHaveValue('204')
    expect(await top()).toBe(before)
    // From the keyboard the focus goes on to the next.
    await removeAt(popup, 203).focus()
    await page.keyboard.press('Enter')
    await expect(popup).toContainText('498 items')
    await expect(removeAt(popup, 203)).toBeFocused()

    // Down by a few rows. (Which one it goes before is told by the middles of rows that move.)
    const valueAt = (number: number) => rowAt(popup, number).locator('input').inputValue()
    await expect(rowAt(popup, 202).locator('input')).toHaveValue('202')
    await rowAt(popup, 202).locator('.handleWrapper').hover()
    await page.mouse.down()
    const to = (await rowAt(popup, 206).boundingBox())!
    for (const dy of [0, 2, 4]) await page.mouse.move(to.x + 20, to.y + dy)
    await expect(popup.getByTestId('dragPlaceholder')).toHaveCount(1)
    await page.mouse.up()
    await expect(popup.getByTestId('dragPlaceholder')).toHaveCount(0)
    await expect(rowAt(popup, 202).locator('input')).toHaveValue('205')
    const dropped = await Promise.all([203, 204, 205, 206, 207].map(valueAt))
    expect(dropped).toContain('202')
    expect(dropped.filter((value) => value !== '202')).toEqual(['206', '207', '208', '209'])
    // Dragged on while the list scrolls, as it does by itself near its edge.
    await rowAt(popup, 203).locator('.handleWrapper').hover()
    await page.mouse.down()
    const { x, y } = (await rowAt(popup, 206).boundingBox())!
    await page.mouse.move(x + 20, y)
    await page.mouse.move(x + 20, y + 4)
    await expect(popup.getByTestId('dragPlaceholder')).toHaveCount(1)
    await scrollTo(popup, 401)
    await expect(rowAt(popup, 404)).toBeInViewport()
    for (const dy of [0, 4]) await page.mouse.move(x + 20, y + dy)
    await expect(rowAt(popup, 404)).toBeInViewport()
    await page.mouse.up()
    await expect(popup.getByTestId('dragPlaceholder')).toHaveCount(0)
    await expect(popup).toContainText('498 items')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    const items = await itemsIn(page)
    expect(items.slice(200, 203)).toEqual(['201', '205', dropped[1]])
    expect(items.indexOf(dropped[0]!)).toBeGreaterThan(395)
    expect(items.indexOf(dropped[0]!)).toBeLessThan(412)
    expect(items).toHaveLength(498)
  })

  test('stays in sight when another client changes the items before it', async ({
    page,
    editorPage,
  }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    await scrollTo(popup, 200)
    const input = rowsOf(popup).filter({ has: page.locator('input:focus') })
    await rowAt(popup, 203).locator('input').fill('77')
    const { y } = (await input.boundingBox())!
    editMockMain((module) => {
      const code = module.root()!.code()
      if (code.includes('line = Data.read [1, 2, 3, 4,'))
        module.syncToCode(code.replace('[1, 2, 3, 4,', '[1, 2, 3, 3, 3, 4,'))
    })
    await expect(popup).toContainText('502 items')
    await expect(rowAt(popup, 205).locator('input')).toBeFocused()
    await expect(rowAt(popup, 205).locator('input')).toHaveValue('77')
    expect((await input.boundingBox())!.y).toBeCloseTo(y, 0)
  })
})

test.describe('Rows of different heights', () => {
  // The texts of several lines are higher.
  const text = (i: number) => (i % 3 === 0 ? `'text ${i}\\nsecond\\nthird'` : `'text ${i}'`)
  useList(numbers(600).map((number) => text(Number(number))))

  test('scroll to the item that is asked for, and do not jump', async ({ page, editorPage }) => {
    const popup = await openAt(page, editorPage, 'arrow')
    const contentAt = (number: number) => rowAt(popup, number).getByTestId('widget-text-content')
    const heights = await Promise.all(
      [2, 3].map(async (number) => (await rowAt(popup, number).boundingBox())!.height),
    )
    expect(heights[1]).toBeGreaterThan(heights[0]! + 20)
    await page.keyboard.press('End')
    await expect(rowAt(popup, 600)).toBeInViewport()
    await expect(contentAt(600)).toContainText('third')
    await page.keyboard.press('Home')
    await expect(rowAt(popup, 1)).toBeInViewport()
    await removeAt(popup, 1).focus()
    for (let i = 2; i <= 40; i++) {
      await page.keyboard.press('ArrowDown')
      await expect(removeAt(popup, i)).toBeFocused()
      await expect(removeAt(popup, i)).toBeInViewport()
    }
    // Up through rows that were not measured: what is in sight moves by as much as is scrolled.
    await page.keyboard.press('End')
    await expect(removeAt(popup, 600)).toBeFocused()
    // (A text of several lines scrolls by itself.)
    await rowAt(popup, 599).locator('.number').hover()
    for (let i = 0; i < 10; i++) {
      const seen = await rowsOf(popup).evaluateAll((rows) => {
        const list = rows[0]!.closest('.DraggableList')!.getBoundingClientRect()
        const inSight = rows.find((row) => row.getBoundingClientRect().top >= list.top)!
        const item = inSight.closest('li')!
        return { row: item.dataset.listIndex!, y: item.getBoundingClientRect().top }
      })
      await page.mouse.wheel(0, -100)
      await expect
        .poll(async () => {
          const item = popup.locator(`li[data-list-index="${seen.row}"]`)
          return (await item.boundingBox())!.y - seen.y
        })
        .toBeCloseTo(100, -1)
    }
  })
})

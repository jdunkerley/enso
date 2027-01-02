/** @file How many items of a list a node shows, and how to get to the others: on its line, which the user can make longer, and in rows; and how much of a long text. */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  restoreMockMainFile,
  setMockMainFile,
  setMockNodeStates,
  type MockNodeState,
} from 'integration-test/mock/lsHandler'
import * as actions from './actions'
import { mockMethodCallInfo } from './expressionUpdates'
import * as locate from './locate'

test.afterEach(restoreMockMainFile)

const READ = {
  module: 'Standard.Base.Data',
  definedOnType: 'Standard.Base.Data',
  name: 'read',
} as const
const COLUMNS =
  'customer_id name region status tax discount total currency ordered_at shipped_at carrier note'
const NAMES = COLUMNS.split(' ')
const quoted = (names: string[]) => names.map((name) => `'${name}'`).join(', ')
const numbers = (length: number) => Array.from({ length }, (_, i) => i + 1).join(', ')

function useMain(lines: string, states: Record<string, Omit<MockNodeState, 'binding'>>) {
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(`from Standard.Base import all\n\nmain =\n${lines}`)
        setMockNodeStates(Object.entries(states).map(([binding, state]) => ({ binding, ...state })))
      },
    },
  })
}

const nodeAt = (editorPage: EditorPageActions, name: string) => editorPage.locateNodes(name)
const itemsOf = (node: Locator) => node.getByTestId('list-item-content')
const rowsOf = (list: Locator) => list.getByTestId('list-row')
const countOf = (node: Locator) => node.getByTestId('hidden-items')
const arrowOf = (node: Locator) => node.getByTestId('toggle-list')
const popupOf = (page: Page) => page.getByTestId('list-popup')
/** (A visualization has one too.) */
const rightHandle = (node: Locator) => node.locator('.content').getByTestId('resize-handle-right')
const ICON = { position: { x: 14, y: 14 } }

async function box(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!
}
const widthOf = async (node: Locator) => (await box(node)).width
/**
 * The width of a node once it has held still: selected, it shows more (the buttons of its items),
 * and grows into that in steps over the next half second or so.
 */
const settledWidthOf = (node: Locator) =>
  node.evaluate(
    (element) =>
      new Promise<number>((resolve) => {
        let [width, since] = [0, 0]
        const look = (time: number) => {
          const now = element.getBoundingClientRect().width
          if (now !== width) [width, since] = [now, time]
          if (time - since > 500) resolve(width)
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }),
  )

async function answer(page: Page, ...names: string[]) {
  for (const name of names) {
    await mockMethodCallInfo(page, name, { methodPointer: READ, notAppliedArguments: [1, 2] })
    // The list is drawn anew under the name of the argument.
    const node = locate.graphNodeByBinding(page, name)
    await expect(node.locator('.WidgetArgumentName').first()).toContainText('path')
    await expect(node.locator('.WidgetTopLevelArgument')).toHaveCount(1)
  }
}

/** Press the right edge of the node, and move it by each of `steps` from where it was. */
async function dragEdge(page: Page, node: Locator, ...steps: number[]) {
  // It is narrow, and moves while the node is selected or gets its widgets.
  let edge = await box(rightHandle(node))
  await expect
    .poll(async () => {
      const before = edge
      edge = await box(rightHandle(node))
      return Math.abs(edge.x - before.x)
    })
    .toBeLessThan(0.1)
  const { x, y, width, height } = edge
  const [atX, atY] = [x + width / 2, y + height / 2]
  await page.mouse.move(atX, atY)
  await page.mouse.down()
  for (const by of steps) await page.mouse.move(atX + by, atY, { steps: 5 })
}
async function resize(page: Page, node: Locator, by: number) {
  await dragEdge(page, node, by)
  await page.mouse.up()
}

test.describe('The items that are not drawn', () => {
  useMain(
    `    line = Data.read [${quoted(NAMES)}]
    whole = [${numbers(6)}]
    four = [${numbers(4)}]
    seventeen = [${numbers(17)}]
    eighteen = [${numbers(18)}]
`,
    {
      line: { position: { x: -16, y: 0 } },
      whole: { position: { x: 0, y: 80 } },
      four: { position: { x: 0, y: 160 } },
      seventeen: { position: { x: 0, y: 240 }, argumentRows: true },
      eighteen: { position: { x: 400, y: 240 }, argumentRows: true },
    },
  )

  test('are never only one: that one is drawn', async ({ editorPage }) => {
    await editorPage
    await expect(itemsOf(nodeAt(editorPage, 'four'))).toHaveCount(4)
    await expect(countOf(nodeAt(editorPage, 'four'))).toHaveCount(0)
    await expect(rowsOf(nodeAt(editorPage, 'seventeen'))).toHaveCount(17)
    await expect(countOf(nodeAt(editorPage, 'seventeen'))).toHaveCount(0)
    await expect(rowsOf(nodeAt(editorPage, 'eighteen'))).toHaveCount(16)
    await expect(countOf(nodeAt(editorPage, 'eighteen'))).toHaveText('… +2')
  })

  test('the count on one line opens the pop-up at them, also where the arrow opens rows', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'line')
    const popup = popupOf(page)
    for (const [name, count] of [
      ['line', 12],
      ['whole', 6],
    ] as const) {
      const node = nodeAt(editorPage, name)
      await countOf(node).click()
      await expect(rowsOf(popup)).toHaveCount(count)
      await expect(rowsOf(popup).nth(3)).toBeInViewport()
      await expect(itemsOf(node.locator('.DraggableList.axis-x'))).toHaveCount(3)
      // A second press closes it.
      await countOf(node).click()
      await expect(popup).toHaveCount(0)
    }
    await countOf(nodeAt(editorPage, 'line')).click()
    await expect(rowsOf(popup).nth(2)).not.toBeInViewport()
    await actions.clickAtBackground(page)
    await expect(popup).toHaveCount(0)
  })

  test('from the keyboard too, and the focus goes back to the count', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'line')
    const count = countOf(nodeAt(editorPage, 'line'))
    for (const key of ['Enter', 'Space']) {
      await count.focus()
      await page.keyboard.press(key)
      await expect(popupOf(page)).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(popupOf(page)).toHaveCount(0)
      await expect(count).toBeFocused()
    }
    await expect(locate.componentBrowser(page)).toHaveCount(0)
  })

  test('a modified click on the count is for the node, and dragging it drags nothing', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'line')
    const node = nodeAt(editorPage, 'line')
    await countOf(node).click({ modifiers: ['Shift'] })
    await expect(node).toBeSelected()
    await expect(popupOf(page)).toHaveCount(0)
    await countOf(node).click({ modifiers: ['ControlOrMeta'] })
    await expect(locate.componentBrowser(page)).toBeVisible()
  })

  test('what is added and has no place in the node is shown in the pop-up', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    const node = nodeAt(editorPage, 'eighteen')
    const popup = popupOf(page)
    const add = node.locator('.listRows').getByTestId('add-list-item').first()
    await actions.scrollGraphTo(page, add, 800)
    await add.focus()
    await page.keyboard.press('Enter')
    await expect(rowsOf(popup)).toHaveCount(19)
    await expect(rowsOf(popup).last()).toBeInViewport()
    await expect(rowsOf(node.locator('.DraggableList').first())).toHaveCount(16)
    await page.keyboard.press('Escape')
    await expect(add).toBeFocused()

    await page.evaluate(() => window.navigator.clipboard.writeText('7\n8\n9'))
    await node.locator('.listRows').getByTestId('paste-list-items').first().click()
    await expect(rowsOf(popup)).toHaveCount(22)
    await expect(rowsOf(popup).nth(19)).toBeInViewport()
    await page.keyboard.press('Escape')

    // One that is drawn needs no pop-up.
    const four = nodeAt(editorPage, 'four')
    await four.getByRole('button', { name: 'Remove item' }).first().waitFor({ state: 'detached' })
    await actions.scrollGraphTo(page, four, 300)
    await four.click(ICON)
    await four.getByRole('button', { name: 'Remove item 4' }).click()
    await four.getByRole('button', { name: 'Add a new item' }).click()
    await expect(itemsOf(four)).toHaveCount(4)
    await expect(popup).toHaveCount(0)
    await four.getByRole('button', { name: 'Add a new item' }).click()
    await expect(rowsOf(popup)).toHaveCount(5)
    await expect(countOf(four)).toHaveText('… +2')
  })
})

test.describe('A node made wider', () => {
  useMain(
    `    extra = 'notes.csv'
    line = Data.read [${quoted(NAMES)}, extra]
    beside = 12
    short = Data.read ['a', 'b']
    wide = Data.read [${quoted(NAMES)}]
    nested = Data.read 'x' [${quoted(NAMES)}]
`,
    {
      extra: { position: { x: -16, y: 0 } },
      line: { position: { x: 0, y: 100 } },
      beside: { position: { x: 600, y: 100 } },
      short: { position: { x: 0, y: 200 } },
      wide: { position: { x: 0, y: 300 }, width: 900 },
      nested: { position: { x: 0, y: 380 } },
    },
  )

  test('shows as many items as fit, and makes room, in one undo step', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'line', 'short')
    const node = nodeAt(editorPage, 'line')
    const beside = nodeAt(editorPage, 'beside')
    await expect(rightHandle(nodeAt(editorPage, 'short'))).toHaveCount(0)
    await expect(countOf(node)).toHaveText('… +10')
    const [before, besideBefore] = [await widthOf(node), (await box(beside)).x]

    await dragEdge(page, node, 150)
    await expect.poll(() => widthOf(node)).toBeCloseTo(before + 150, 0)
    // Longer than the undo manager joins changes for by itself.
    await page.waitForTimeout(700)
    await page.mouse.move(0, 0)
    await expect.poll(() => widthOf(node)).toBeLessThan(before + 1)
    await page.mouse.up()
    await actions.clickAtBackground(page)
    await expect.poll(() => widthOf(node)).toBeLessThan(before + 1)

    await dragEdge(page, node, 150, 300)
    await expect.poll(() => widthOf(node)).toBeCloseTo(before + 300, 0)
    const items = await itemsOf(node).count()
    expect(items).toBeGreaterThan(4)
    await expect(countOf(node)).toHaveText(`… +${13 - items}`)
    await expect
      .poll(async () => (await box(beside)).x - (await box(node)).x)
      .toBeCloseTo(before + 300 + 32, 0)
    await page.waitForTimeout(700)
    await dragEndAt(page, node, 350)
    await expect(itemsOf(node)).not.toHaveCount(3)
    await page.getByTestId('action:graph.undo').click()
    await expect(itemsOf(node)).toHaveCount(3)
    await expect.poll(async () => (await box(beside)).x).toBeCloseTo(besideBefore, 0)
    await page.getByTestId('action:graph.redo').click()
    await expect(itemsOf(node)).not.toHaveCount(3)
  })

  /** Go on with the drag in progress, and end it. */
  async function dragEndAt(page: Page, node: Locator, by: number) {
    const { x, y, width, height } = await box(node)
    await page.mouse.move(x + width + by - 300, y + height / 2, { steps: 5 })
    await page.mouse.up()
  }

  test('ends with the window losing the focus', async ({ page, editorPage }) => {
    await answer(page, 'line')
    const node = nodeAt(editorPage, 'line')
    const before = await widthOf(node)
    await dragEdge(page, node, 150)
    await expect.poll(() => widthOf(node)).toBeCloseTo(before + 150, 0)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await page.waitForTimeout(700)
    await page.mouse.move(1500, 1200, { steps: 5 })
    expect(await widthOf(node)).toBeCloseTo(before + 150, 0)
    await page.mouse.up()
    await page.getByTestId('action:graph.undo').click()
    await expect(itemsOf(node)).toHaveCount(3)
  })

  test('keeps its items and its width when it is selected, with the buttons of an item at hand', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'wide')
    const node = nodeAt(editorPage, 'wide')
    await expect.poll(() => widthOf(node)).toBeCloseTo(900, 0)
    const items = await itemsOf(node).count()
    expect(items).toBeGreaterThan(5)
    const last = await box(itemsOf(node).last())
    await node.click(ICON)
    await expect(node).toBeSelected()
    await expect(node.getByRole('button', { name: 'Remove item' })).toHaveCount(items)
    await page.waitForTimeout(800)
    await expect(itemsOf(node)).toHaveCount(items)
    expect((await box(itemsOf(node).last())).x).toBeCloseTo(last.x, 0)
    // The last one: its button is over the count.
    await itemsOf(node).last().hover()
    await node.getByRole('button', { name: `Remove item ${items}` }).click()
    await expect(node).not.toContainText(NAMES[items - 1]!)
    await page.getByTestId('action:graph.undo').click()
    await expect(node).toContainText(NAMES[items - 1]!)
    // From the keyboard.
    await node.getByRole('button', { name: 'Remove item 2' }).focus()
    await expect(node.locator('.iconWrapper').nth(1)).toHaveCSS('opacity', '1')
    await page.keyboard.press('Enter')
    await expect(node).not.toContainText('name')
  })

  test('has no width of its own any more when it is made as narrow as its line', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'wide', 'line')
    const node = nodeAt(editorPage, 'wide')
    await expect.poll(() => widthOf(node)).toBeCloseTo(900, 0)
    await resize(page, node, -800)
    await expect(itemsOf(node)).toHaveCount(3)
    await actions.clickAtBackground(page)
    const narrow = await widthOf(nodeAt(editorPage, 'line'))
    await expect.poll(() => widthOf(node)).toBeLessThan(narrow + 2)
  })

  test('is as wide as before after its rows are closed', async ({ page, editorPage }) => {
    await answer(page, 'wide')
    const node = nodeAt(editorPage, 'wide')
    await expect.poll(() => widthOf(node)).toBeCloseTo(900, 0)
    const items = await itemsOf(node).count()
    await node.click(ICON)
    await locate.argumentRowsToggle(node).click()
    await expect(rowsOf(node)).toHaveCount(12)
    await expect(rightHandle(node)).toHaveCount(0)
    await expect.poll(() => widthOf(node)).toBeLessThan(600)
    await locate.argumentRowsToggle(node).click()
    await expect.poll(() => widthOf(node)).toBeGreaterThan(899)
    await expect(itemsOf(node)).toHaveCount(items)
  })

  test('goes on with its visualization, which is as wide', async ({ page, editorPage }) => {
    await answer(page, 'line')
    const node = nodeAt(editorPage, 'line')
    await node.click(ICON)
    await page.keyboard.press('Space')
    const panel = node.locator('.GraphVisualization')
    await expect(panel).toBeVisible()
    const before = await settledWidthOf(node)
    await resize(page, node, 300)
    await expect.poll(() => widthOf(node)).toBeGreaterThan(before + 299)
    await expect.poll(async () => (await widthOf(panel)) - (await widthOf(node))).toBeLessThan(2)
    await expect(itemsOf(node)).not.toHaveCount(3)
  })

  test('shows as many items when the graph is zoomed out', async ({ page, editorPage }) => {
    await answer(page, 'line', 'wide')
    const [line, wide] = [nodeAt(editorPage, 'line'), nodeAt(editorPage, 'wide')]
    await expect.poll(() => widthOf(wide)).toBeCloseTo(900, 0)
    const items = await itemsOf(wide).count()
    for (let i = 0; i < 3; i++) await page.getByTestId('action:graph.zoomOut').click()
    await expect.poll(() => widthOf(wide)).toBeLessThan(700)
    await page.waitForTimeout(500)
    await expect(itemsOf(wide)).toHaveCount(items)
    await resize(page, line, (await widthOf(wide)) - (await widthOf(line)))
    // The same width, and one item more than the twelve, which changes only the count.
    await expect(itemsOf(line)).toHaveCount(items)
    await actions.clickAtBackground(page)
    await expect.poll(async () => (await widthOf(wide)) - (await widthOf(line))).toBeLessThan(2)
  })

  test('a copy is as wide', async ({ page, editorPage }) => {
    await answer(page, 'wide')
    const node = nodeAt(editorPage, 'wide')
    await node.click(ICON)
    await page.keyboard.press('ControlOrMeta+C')
    await actions.clickAtBackground(page)
    const nodes = await locate.graphNode(page).count()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(locate.graphNode(page)).toHaveCount(nodes + 1)
    const wide = async () => {
      const widths = await Promise.all((await locate.graphNode(page).all()).map(widthOf))
      return widths.filter((width) => Math.abs(width - 900) < 1).length
    }
    await expect.poll(wide).toBe(2)
  })

  test('an edge goes to its item once that is drawn', async ({ page, editorPage }) => {
    await answer(page, 'line')
    const node = nodeAt(editorPage, 'line')
    const count = await box(countOf(node))
    const target = await node.getAttribute('data-node-id')
    const endOf = () =>
      page.locator(`.GraphEdge[data-target-node-id="${target}"] path.io`).evaluate((element) => {
        const path = element as unknown as SVGPathElement
        return path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!).x
      })
    await expect
      .poll(async () => Math.abs((await endOf()) - count.x - count.width / 2))
      .toBeLessThan(2)
    await resize(page, node, 1000)
    await expect(itemsOf(node)).toHaveCount(13)
    await expect(countOf(node)).toHaveCount(0)
    await actions.clickAtBackground(page)
    await expect
      .poll(async () => {
        const item = await box(itemsOf(node).last())
        return Math.abs((await endOf()) - item.x - item.width / 2)
      })
      .toBeLessThan(2)
  })

  test('items that are added or removed', async ({ page, editorPage }) => {
    await answer(page, 'wide')
    const node = nodeAt(editorPage, 'wide')
    await expect.poll(() => widthOf(node)).toBeCloseTo(900, 0)
    const items = await itemsOf(node).count()
    await countOf(node).click()
    const popup = popupOf(page)
    for (let i = 0; i < 3; i++)
      await popup.getByRole('button', { name: 'Remove item 1', exact: true }).click()
    await expect(rowsOf(popup)).toHaveCount(9)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    // Shorter ones have come in the place of `customer_id`.
    await expect(itemsOf(node).first()).toContainText('status')
    expect(await itemsOf(node).count()).toBeGreaterThanOrEqual(items)
    await expect(arrowOf(node)).toHaveCount(1)
  })
})

test.describe('A long text in a node made wider', () => {
  const URL = `https://example.org/${NAMES.join('/')}/customers.csv`
  useMain(
    `    text = Data.read '${URL}'
    beside = 12
    whole = Data.read '${URL}'
    short = Data.read 'a.csv'
    both = Data.read '${URL}' [${quoted(NAMES)}]
    wide = Data.read '${URL}'
`,
    {
      text: { position: { x: -16, y: 0 }, isCollapsed: true },
      beside: { position: { x: 560, y: 0 } },
      whole: { position: { x: 0, y: 100 } },
      short: { position: { x: 0, y: 200 }, isCollapsed: true },
      both: { position: { x: 0, y: 300 }, isCollapsed: true },
      wide: { position: { x: 0, y: 400 }, isCollapsed: true, width: 600 },
    },
  )
  const textOf = (node: Locator) => node.locator('.textValue').first()
  const isCut = (node: Locator) =>
    textOf(node).evaluate((element) => element.scrollWidth > element.clientWidth + 1)

  test('shows as much as fits, makes room, and is as before when it is dragged back', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'text', 'whole', 'short')
    const node = nodeAt(editorPage, 'text')
    const beside = nodeAt(editorPage, 'beside')
    // All of it shows already.
    for (const name of ['whole', 'short']) {
      await expect(rightHandle(nodeAt(editorPage, name))).toHaveCount(0)
      expect(await isCut(nodeAt(editorPage, name))).toBe(false)
    }
    await expect.poll(() => widthOf(textOf(node))).toBeCloseTo(300, 0)
    const [before, besideBefore] = [await widthOf(node), (await box(beside)).x]
    await dragEdge(page, node, 200)
    await expect.poll(() => widthOf(node)).toBeCloseTo(before + 200, 0)
    await page.mouse.up()
    await expect.poll(() => widthOf(textOf(node))).toBeCloseTo(500, -1)
    expect(await isCut(node)).toBe(true)
    await expect.poll(async () => (await box(beside)).x).toBeGreaterThan(besideBefore + 50)

    await actions.clickAtBackground(page)
    await resize(page, node, 600)
    await expect.poll(() => isCut(node)).toBe(false)
    await page.getByTestId('action:graph.undo').click()
    await expect.poll(() => widthOf(textOf(node))).toBeCloseTo(500, -1)

    await resize(page, node, -700)
    await expect.poll(() => widthOf(textOf(node))).toBeCloseTo(300, 0)
    await actions.clickAtBackground(page)
    await expect.poll(() => widthOf(node)).toBeCloseTo(before, 0)
    // It can be made wider again.
    await expect(rightHandle(node)).toHaveCount(1)
  })

  test('selected and edited it keeps its width', async ({ page, editorPage }) => {
    await answer(page, 'wide')
    const node = nodeAt(editorPage, 'wide')
    await expect.poll(() => widthOf(node)).toBeCloseTo(600, 0)
    const shown = await widthOf(textOf(node))
    expect(shown).toBeGreaterThan(400)
    await node.click(ICON)
    await page.waitForTimeout(800)
    expect(await widthOf(textOf(node))).toBeCloseTo(shown, 0)
    await textOf(node).click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('?all')
    await page.keyboard.press('Enter')
    await actions.clickAtBackground(page)
    await expect(node).toContainText('customers.csv?all')
    await expect.poll(() => widthOf(textOf(node))).toBeCloseTo(shown, 0)
    await expect.poll(() => widthOf(node)).toBeCloseTo(600, 0)
    // A short one is drawn as it is.
    await textOf(node).click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('a.csv')
    await page.keyboard.press('Enter')
    await actions.clickAtBackground(page)
    await expect.poll(() => widthOf(textOf(node))).toBeLessThan(100)
    await expect.poll(() => widthOf(node)).toBeCloseTo(600, 0)
  })

  test('gets the room before a list that comes after it', async ({ page, editorPage }) => {
    await editorPage
    const node = nodeAt(editorPage, 'both')
    await expect(countOf(node)).toHaveCount(1)
    await resize(page, node, 150)
    await expect.poll(() => widthOf(textOf(node))).toBeCloseTo(450, -1)
    await expect(itemsOf(node)).toHaveCount(3)
    await resize(page, node, 900)
    await expect.poll(() => isCut(node)).toBe(false)
    await expect(itemsOf(node)).not.toHaveCount(3)
  })
})

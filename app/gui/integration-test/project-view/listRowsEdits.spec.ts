/** @file What must not go wrong while a list is edited (#880): no item, node or typed text is lost. */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  editMockMain,
  restoreMockMainFile,
  setMockMainFile,
  setMockNodeStates,
} from 'integration-test/mock/lsHandler'
import * as actions from './actions'
import { mockMethodCallInfo } from './expressionUpdates'
import * as locate from './locate'

test.afterEach(restoreMockMainFile)

const NAMES = ['id', 'name', 'region', 'status', 'tax']
const quoted = (names: string[]) => names.map((name) => `'${name}'`).join(', ')
const READ = {
  module: 'Standard.Base.Data',
  definedOnType: 'Standard.Base.Data',
  name: 'read',
} as const
const NESTED = `Data.read 'x' on_problems=..Ignore`

type Place = { x: number; y: number }

function useMain(lines: string, places: Record<string, Place>, open: string[] = []) {
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(`from Standard.Base import all\n\nmain =\n${lines}`)
        setMockNodeStates(
          Object.entries(places).map(([binding, position]) => ({
            binding,
            position,
            argumentRows: open.includes(binding),
          })),
        )
      },
    },
  })
}

const nodeAt = (editorPage: EditorPageActions, name: string) => editorPage.locateNodes(name)
const arrowOf = (node: Locator) => node.getByTestId('toggle-list')
const popupOf = (page: Page) => page.getByTestId('list-popup')
const rowsOf = (list: Locator) => list.getByTestId('list-row')
const removeIn = (list: Locator) => list.getByRole('button', { name: 'Remove item' })
const numbersOf = (list: Locator) => list.locator('.number')
const textsOf = (list: Locator) =>
  list.getByTestId('list-item-content').getByTestId('widget-text-content')
const scrollerOf = (popup: Locator) => popup.locator('.DraggableList')

async function box(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

/** The line of the node `binding` in the code. */
async function lineOf(page: Page, binding: string) {
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
  const code: string = await page.evaluate(() => (window as any).__codeEditorApi.textContent())
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeHidden()
  return code
    .split('\n')
    .find((line) => line.trim().startsWith(`${binding} =`))
    ?.trim()
}

/** Change the line of the node `binding` as another client does. */
function changeLine(binding: string, change: (line: string) => string) {
  editMockMain((module) => {
    const code = module.root()!.code()
    const line = code.split('\n').find((line) => line.includes(`${binding} =`))
    // Documents of other tests are still among those of the mock.
    if (line) module.syncToCode(code.replace(line, change(line)))
  })
}

async function answer(page: Page, ...names: string[]) {
  for (const name of names) {
    await mockMethodCallInfo(page, name, { methodPointer: READ, notAppliedArguments: [1, 2] })
    // The list is drawn anew under the name of the argument.
    const node = locate.graphNodeByBinding(page, name)
    await expect(node.locator('.WidgetArgumentName').first()).toContainText('path')
    await expect(node.locator('.WidgetTopLevelArgument')).toHaveCount(1)
  }
}

/** Start an edge at `source` and drop it at the middle of `target`. */
async function dropEdge(page: Page, source: Locator, target: Locator) {
  const port = await locate.outputPortCoordinates(page, source as locate.Node)
  await page.mouse.click(port.x, port.y)
  await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
  const { x, y, width, height } = await box(target)
  await page.mouse.move(x + width / 2 - 2, y + height / 2)
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.click(x + width / 2, y + height / 2)
  await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
}

/** Drag from the middle of `handle` to `to`, and let go there. */
async function dragTo(page: Page, handle: Locator, to: Locator, before?: () => Promise<void>) {
  await handle.hover()
  await page.mouse.down()
  const { x, y, width } = await box(to)
  for (const dy of [0, 3, 6, 4]) await page.mouse.move(x + Math.min(20, width / 2), y + dy)
  await page.waitForTimeout(100)
  await before?.()
  await page.mouse.move(x + Math.min(20, width / 2), y + 3)
  await page.waitForTimeout(100)
  await page.mouse.up()
}

test.describe('Edges and lists', () => {
  const LINES = `    src = 'notes'
    long = Data.read [${quoted(NAMES)}, src]
    rows = Data.read [${quoted(NAMES)}]
    empty = Data.read []
    hidden = [1, 2, 3, ${NESTED.replace('..Ignore', 'src')}]
`
  useMain(
    LINES,
    {
      src: { x: -16, y: 0 },
      long: { x: 0, y: 100 },
      rows: { x: 0, y: 200 },
      empty: { x: 500, y: 200 },
      hidden: { x: 500, y: 300 },
    },
    ['rows'],
  )

  test('a row takes an edge for its item, wherever on it', async ({ page, editorPage }) => {
    await answer(page, 'long', 'rows')
    const src = nodeAt(editorPage, 'src')
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(5)
    await dropEdge(page, src, numbersOf(node).nth(1))
    expect(await lineOf(page, 'rows')).toBe(
      `rows = Data.read ['id', src, 'region', 'status', 'tax']`,
    )
    await node.click({ position: { x: 14, y: 14 } })
    await dropEdge(page, src, removeIn(node).nth(3))
    expect(await lineOf(page, 'rows')).toBe(`rows = Data.read ['id', src, 'region', src, 'tax']`)
  })

  test('the rest of a list refuses one; an empty list takes it', async ({ page, editorPage }) => {
    await answer(page, 'long', 'rows', 'empty')
    const src = nodeAt(editorPage, 'src')
    const rows = nodeAt(editorPage, 'rows')
    const long = nodeAt(editorPage, 'long')
    await expect(rowsOf(rows)).toHaveCount(5)
    const lines = [await lineOf(page, 'rows'), await lineOf(page, 'long')]
    for (const target of [
      rows.getByTestId('add-list-item'),
      rows.getByTestId('paste-list-items'),
      rows.getByTestId('item-count'),
      long.getByTestId('hidden-items'),
      long.locator('.WidgetVector > .token').first(),
    ])
      await dropEdge(page, src, target)
    expect([await lineOf(page, 'rows'), await lineOf(page, 'long')]).toEqual(lines)
    await expect(locate.graphNode(page)).toHaveCount(5)
    await dropEdge(page, src, nodeAt(editorPage, 'empty').locator('.WidgetVector > .token').first())
    expect(await lineOf(page, 'empty')).toBe(`empty = Data.read src`)
  })

  test('an edge lifted at the count goes back when it is dropped there', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'long')
    const node = nodeAt(editorPage, 'long')
    const count = await box(node.getByTestId('hidden-items'))
    const target = await node.getAttribute('data-node-id')
    const edge = page.locator(`.GraphEdge[data-target-node-id="${target}"]`)
    await expect(edge).toHaveCount(1)
    // The end is lifted within 10 px of it.
    const near = await edge.locator('path.io').evaluate((element) => {
      const path = element as unknown as SVGPathElement
      const point = path.getPointAtLength(path.getTotalLength() - 7)
      const { x, y } = point.matrixTransform(path.getScreenCTM()!)
      return { x, y }
    })
    await page.mouse.move(near.x, near.y)
    await page.mouse.down()
    const at = { x: count.x + count.width / 2, y: count.y + count.height / 2 }
    await page.mouse.move(at.x + 60, at.y - 30, { steps: 4 })
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
    await page.mouse.move(at.x, at.y, { steps: 4 })
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    expect(await lineOf(page, 'long')).toBe(`long = Data.read [${quoted(NAMES)}, src]`)
  })

  test('deleting a node removes it from the arguments of an item that is not drawn', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    await expect(nodeAt(editorPage, 'hidden').getByTestId('hidden-items')).toHaveText('… +1')
    await nodeAt(editorPage, 'src').click({ position: { x: 14, y: 14 } })
    await page.keyboard.press('Delete')
    await expect(nodeAt(editorPage, 'src')).toHaveCount(0)
    expect(await lineOf(page, 'hidden')).toBe(`hidden = [1, 2, 3, Data.read 'x']`)
    expect(await lineOf(page, 'long')).toBe(`long = Data.read [${quoted(NAMES)}, _]`)
  })

  test('disconnecting an argument of an item that is not drawn removes the argument', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    const node = nodeAt(editorPage, 'hidden')
    await expect(node.getByTestId('hidden-items')).toHaveText('… +1')
    const target = await node.getAttribute('data-node-id')
    const edge = page.locator(`.GraphEdge[data-target-node-id="${target}"] .edge.io`)
    const point = await edge.evaluate((element) => {
      const path = element as unknown as SVGPathElement
      const { x, y } = path
        .getPointAtLength(path.getTotalLength() * 0.5)
        .matrixTransform(path.getScreenCTM()!)
      return { x, y }
    })
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.getByTestId('contextMenu').getByText('Delete Selected Connection').click()
    await expect(edge).toHaveCount(0)
    expect(await lineOf(page, 'hidden')).toBe(`hidden = [1, 2, 3, Data.read 'x']`)
  })
})

test.describe('Dragging', () => {
  useMain(
    `    long = Data.read [${quoted(NAMES)}]
    whole = [${quoted(NAMES)}]
    gaps = [1,, 2, 3,]
`,
    { long: { x: -16, y: 0 }, whole: { x: 0, y: 500 }, gaps: { x: 500, y: 500 } },
    ['whole', 'gaps'],
  )

  test('the line of a list whose pop-up is open gives no item away', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'long')
    const node = nodeAt(editorPage, 'long')
    await arrowOf(node).click()
    const popup = popupOf(page)
    await expect(rowsOf(popup)).toHaveCount(5)
    await dragTo(page, node.locator('.handleWrapper').nth(1), rowsOf(popup).first())
    // Nor does it take one.
    await dragTo(page, popup.locator('.handleWrapper').nth(3), textsOf(node).first())
    await expect(textsOf(popup)).toHaveText(NAMES)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'long')).toBe(`long = Data.read [${quoted(NAMES)}]`)
  })

  test('the dragged item is moved although the list changes meanwhile', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    const node = nodeAt(editorPage, 'whole')
    await node.click({ position: { x: 14, y: 14 } })
    const remove = (name: string) => changeLine('whole', (line) => line.replace(`'${name}', `, ''))
    await dragTo(
      page,
      node.locator('.handleWrapper').nth(1),
      node.getByTestId('add-list-item'),
      async () => {
        remove('id')
        await expect(node.getByTestId('item-count')).toHaveText('4 items')
      },
    )
    await expect(textsOf(node)).toHaveText(['region', 'status', 'tax', 'name'])
    // Gone meanwhile: nothing is moved, added or removed.
    await dragTo(page, node.locator('.handleWrapper').nth(1), textsOf(node).first(), async () => {
      remove('status')
      await expect(node.getByTestId('item-count')).toHaveText('3 items')
    })
    await expect(textsOf(node)).toHaveText(['region', 'tax', 'name'])
  })

  test('items beside empty places are the ones removed, moved and added after', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    const node = nodeAt(editorPage, 'gaps')
    await node.click({ position: { x: 14, y: 14 } })
    await expect(rowsOf(node)).toHaveCount(3)
    await node.getByTestId('add-list-item').click()
    await expect(rowsOf(node)).toHaveCount(4)
    expect(await lineOf(page, 'gaps')).toBe('gaps = [1,, 2, 3, 0,]')
    await dragTo(page, node.locator('.handleWrapper').nth(2), rowsOf(node).first())
    await expect.poll(() => lineOf(page, 'gaps')).toBe('gaps = [3, 1,, 2, 0,]')
    await removeIn(node).nth(2).click()
    await expect(rowsOf(node)).toHaveCount(3)
    expect(await lineOf(page, 'gaps')).toBe('gaps = [3, 1,, 0,]')
  })
})

test.describe('Keys and typing in the pop-up', () => {
  useMain(
    `    long = Data.read [${quoted(NAMES)}]
    calls = Data.read [${NESTED}, 'b', 'c', 'd']
    deep = Data.read [[1, 2, 3, 4], 5]
    lists = Data.read [${Array.from({ length: 12 }, () => '[1, 2]').join(', ')}]
    other = 1
`,
    {
      long: { x: -16, y: 0 },
      calls: { x: 0, y: 450 },
      deep: { x: 0, y: 900 },
      other: { x: 700, y: 0 },
      lists: { x: 0, y: 650 },
    },
  )

  async function openByKeyboard(page: Page, node: Locator) {
    await arrowOf(node).last().focus()
    await page.keyboard.press('Enter')
    await expect(popupOf(page)).toBeFocused()
    return popupOf(page)
  }

  test('no key reaches the graph after an edit or a removal', async ({ page, editorPage }) => {
    await answer(page, 'long')
    const node = nodeAt(editorPage, 'long')
    await node.click({ position: { x: 14, y: 14 } })
    await arrowOf(node).click()
    const popup = popupOf(page)
    await textsOf(popup).nth(1).click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('surname')
    await page.keyboard.press('Enter')
    await expect(textsOf(popup).nth(1)).toHaveText('surname')
    await expect(popup).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(node).toHaveCount(1)
    await removeIn(popup).last().focus()
    await page.keyboard.press('Enter')
    await expect(rowsOf(popup)).toHaveCount(4)
    // On to the next item's button, here the last one's.
    await expect(removeIn(popup).last()).toBeFocused()
    await page.keyboard.press('Delete')
    await page.keyboard.press('ControlOrMeta+V')
    await page.keyboard.press('ControlOrMeta+A')
    await expect(locate.graphNode(page)).toHaveCount(5)
    await expect(page.locator('.GraphNode.selected')).toHaveCount(1)
    // Undo and redo are for the pop-up too.
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(popup)).toHaveCount(5)
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect(rowsOf(popup)).toHaveCount(4)
    await expect(popup).toHaveCount(1)
  })

  test('an item added to a list of lists is brought into sight', async ({ page, editorPage }) => {
    await answer(page, 'lists')
    await arrowOf(nodeAt(editorPage, 'lists')).last().click()
    const popup = popupOf(page)
    await expect(popup).toContainText('12 items')
    await popup.getByTestId('add-list-item').click()
    await expect(popup).toContainText('13 items')
    await expect(numbersOf(popup).last()).toBeInViewport()
  })

  test('nor while a control of the node has the focus', async ({ page, editorPage }) => {
    await answer(page, 'long')
    const node = nodeAt(editorPage, 'long')
    await node.click({ position: { x: 14, y: 14 } })
    await arrowOf(node).click()
    const popup = popupOf(page)
    await expect(popup).toBeFocused()
    await arrowOf(node).focus()
    await page.keyboard.press('Delete')
    await page.keyboard.press('ControlOrMeta+A')
    await expect(node).toHaveCount(1)
    await expect(page.locator('.GraphNode.selected')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+Z')
    await page.keyboard.press('Enter')
    await expect(popup).toHaveCount(0)
  })

  test('Tab goes from control to control, round in the pop-up, and back', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'long')
    await arrowOf(nodeAt(editorPage, 'long')).click()
    const popup = popupOf(page)
    await expect(popup).toBeFocused()
    /** What has the focus, by its name or its text. */
    const focused = () =>
      popup.evaluate((popup) => {
        const { activeElement } = document
        if (!popup.contains(activeElement)) return 'outside'
        return activeElement?.getAttribute('aria-label') ?? activeElement?.textContent?.trim()
      })
    const order = [
      ...NAMES.flatMap((name, i) => [name, `Remove item ${i + 1}`]),
      ...(await popup.locator('.footer button').allTextContents()).map((text) => text.trim()),
    ]
    for (const stop of [...order, order[0], order[1]]) {
      await page.keyboard.press('Tab')
      await expect.poll(focused).toBe(stop)
    }
    for (const stop of [order[0], ...[...order].reverse(), order.at(-1)]) {
      await page.keyboard.press('Shift+Tab')
      await expect.poll(focused).toBe(stop)
    }
    // Typed text is kept, and Tab goes on from there.
    await textsOf(popup).nth(1).click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('surname')
    await page.keyboard.press('Tab')
    await expect.poll(focused).toBe('Remove item 2')
    await expect(textsOf(popup).nth(1)).toHaveText('surname')
  })

  test('Shift+Tab from the pop-up itself goes to its last control', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'long')
    await arrowOf(nodeAt(editorPage, 'long')).click()
    const popup = popupOf(page)
    await expect(popup).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(popup.getByTestId('paste-list-items')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(textsOf(popup).first()).toBeFocused()
  })

  test('each paste is an undo step of its own', async ({ page, editorPage }) => {
    await answer(page, 'long')
    await arrowOf(nodeAt(editorPage, 'long')).click()
    const popup = popupOf(page)
    await expect(popup).toBeFocused()
    await page.evaluate(() => window.navigator.clipboard.writeText('one\ntwo'))
    // At once: the undo manager joins changes that are less than half a second apart.
    await page.keyboard.press('ControlOrMeta+V')
    await page.keyboard.press('ControlOrMeta+V')
    await expect(rowsOf(popup)).toHaveCount(9)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(popup)).toHaveCount(7)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(popup)).toHaveCount(5)
  })

  test('modified clicks are plain ones in the pop-up', async ({ page, editorPage }) => {
    await answer(page, 'long')
    await arrowOf(nodeAt(editorPage, 'long')).click()
    const popup = popupOf(page)
    await popup.getByTestId('add-list-item').click({ modifiers: ['ControlOrMeta'] })
    await expect(rowsOf(popup)).toHaveCount(6)
    await removeIn(popup)
      .last()
      .click({ modifiers: ['Shift'] })
    await expect(rowsOf(popup)).toHaveCount(5)
    await expect(locate.componentBrowser(page)).toHaveCount(0)
    await expect(page.locator('.GraphNode.selected')).toHaveCount(1)
  })

  test('a press outside keeps what was typed', async ({ page, editorPage }) => {
    await answer(page, 'long')
    const node = nodeAt(editorPage, 'long')
    await arrowOf(node).click()
    const popup = popupOf(page)
    await textsOf(popup).nth(1).click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('surname')
    await actions.clickAtBackground(page)
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'long')).toBe(
      `long = Data.read ['id', 'surname', 'region', 'status', 'tax']`,
    )
  })

  test('a menu of an item opens and closes without the pop-up', async ({ page, editorPage }) => {
    await answer(page, 'calls')
    await mockMethodCallInfo(
      page,
      { binding: 'calls', expr: NESTED },
      { methodPointer: READ, notAppliedArguments: [1] },
    )
    const node = nodeAt(editorPage, 'calls')
    await arrowOf(node).click()
    const popup = popupOf(page)
    const menu = page.locator('.DropdownWidget:not([data-transitioning])')
    await popup.getByText('Ignore').click()
    await expect(menu).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.DropdownWidget')).toHaveCount(0)
    await expect(popup).toHaveCount(1)
    await popup.getByText('Ignore').click()
    await menu.locator('.item').getByText('Report_Error').click()
    await expect(menu).toHaveCount(0)
    await expect(popup).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'calls')).toBe(
      `calls = Data.read [Data.read 'x' on_problems=..Report_Error, 'b', 'c', 'd']`,
    )
  })

  test('Escape gives up an edit first, then closes; the focus goes back to its own arrow', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'long', 'deep')
    const node = nodeAt(editorPage, 'long')
    const popup = await openByKeyboard(page, node)
    await textsOf(popup).nth(1).click()
    await page.keyboard.insertText('surname')
    await page.keyboard.press('Escape')
    await expect(textsOf(popup).nth(1)).toHaveText('name')
    await expect(popup).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    await expect(arrowOf(node)).toBeFocused()

    const deep = nodeAt(editorPage, 'deep')
    await deep.click({ position: { x: 14, y: 14 } })
    await expect(arrowOf(deep)).toHaveCount(2)
    await openByKeyboard(page, deep)
    await expect(popup).toContainText('2 items')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    await expect(arrowOf(deep).last()).toBeFocused()
  })
})

test.describe('Keys and clicks on rows in the node', () => {
  useMain(
    `    rows = Data.read [${quoted(NAMES)}]
    other = 1
`,
    { rows: { x: -16, y: 0 }, other: { x: 700, y: 0 } },
    ['rows'],
  )

  test('an item removed from the keyboard leaves the focus in the list', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'rows')
    const node = nodeAt(editorPage, 'rows')
    await node.click({ position: { x: 14, y: 14 } })
    await expect(removeIn(node)).toHaveCount(5)
    await textsOf(node).nth(1).click()
    await page.keyboard.press('Tab')
    await expect(node.getByRole('button', { name: 'Remove item 2' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(textsOf(node)).toHaveText(['id', 'region', 'status', 'tax'])
    await expect(node.getByRole('button', { name: 'Remove item 2' })).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(node).toHaveCount(1)
    for (const left of [3, 2]) {
      await page.keyboard.press('Enter')
      await expect(textsOf(node)).toHaveCount(left)
    }
    // With one item the list is on one line: its arrow has the focus.
    await page.keyboard.press('Enter')
    await expect(textsOf(node)).toHaveCount(1)
    await expect(arrowOf(node)).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(node).toHaveCount(1)
    expect(await lineOf(page, 'rows')).toBe("rows = Data.read ['id']")
  })

  test('modified clicks on its controls are those of the node', async ({ page, editorPage }) => {
    await answer(page, 'rows')
    const node = nodeAt(editorPage, 'rows')
    await node.click({ position: { x: 14, y: 14 } })
    const controls = [
      ...(await node.locator('.footer button').all()),
      removeIn(node).nth(1),
      arrowOf(node),
      numbersOf(node).nth(1),
      node.locator('.handleWrapper').nth(1),
      node.getByTestId('item-count'),
    ]
    for (const control of controls) {
      await expect(node).toBeSelected()
      // Two clicks on a node within 200 ms are a double click.
      await page.waitForTimeout(300)
      await control.click({ modifiers: ['ControlOrMeta'] })
      await expect(locate.componentBrowserInput(page)).toHaveText(/^Data.read ./)
      await page.keyboard.press('Escape')
      await expect(locate.componentBrowser(page)).toBeHidden()
      await expect(rowsOf(node)).toHaveCount(5)
    }
    await page.waitForTimeout(300)
    await numbersOf(node)
      .nth(1)
      .click({ modifiers: ['Shift'] })
    await expect(node).not.toBeSelected()
    await page.waitForTimeout(300)
    await arrowOf(node).click({ modifiers: ['Shift'] })
    await expect(node).toBeSelected()
    await expect(rowsOf(node)).toHaveCount(5)
  })
})

test.describe('A long list in the pop-up', () => {
  const many = (length: number) => Array.from({ length }, (_, i) => String(i + 1)).join(', ')
  useMain(
    `    line = Data.read [${many(1000)}]
    rows = Data.read [${many(201)}]
`,
    { line: { x: -16, y: 0 }, rows: { x: 700, y: 0 } },
    ['rows'],
  )
  test.beforeEach(() => test.slow())

  test('draws 200 items at most, wherever it is', async ({ page, editorPage }) => {
    await answer(page, 'line', 'rows')
    const node = nodeAt(editorPage, 'line')
    await arrowOf(node).click()
    const popup = popupOf(page)
    await expect(rowsOf(popup)).toHaveCount(200)
    await popup.getByTestId('add-list-item').click()
    await expect(popup).toContainText('1001 items')
    await expect(numbersOf(popup).last()).toHaveText('1001')
    expect(await rowsOf(popup).count()).toBeLessThanOrEqual(200)
    await expect(rowsOf(popup).last()).toBeInViewport()
    // The numbers are those of the list, and so is what the controls act on.
    await removeIn(popup).last().click()
    await expect(numbersOf(popup).last()).toHaveText('1000')
    await scrollerOf(popup).evaluate((list) => (list.scrollTop = 0))
    const first = Number(await numbersOf(popup).first().textContent())
    expect(first).toBeGreaterThan(200)
    await removeIn(popup).first().click()
    await expect(popup).toContainText('999 items')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'line')).not.toContain(` ${first},`)
  })

  test('stays at the item being edited when another client adds one', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'line', 'rows')
    await arrowOf(nodeAt(editorPage, 'line')).click()
    const popup = popupOf(page)
    const sixth = rowsOf(popup).nth(5).locator('input')
    await sixth.fill('66')
    changeLine('line', (line) => line.replace(/\]$/, ', 1001]'))
    await expect(popup).toContainText('1001 items')
    await page.waitForTimeout(300)
    await expect(numbersOf(popup).first()).toHaveText('1')
    await expect(sixth).toBeFocused()
    await expect(sixth).toHaveValue('66')
    await expect(sixth).toBeInViewport()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'line')).toContain('[1, 2, 3, 4, 5, 66, 7,')
  })

  test('goes to the items before and after', async ({ page, editorPage }) => {
    await answer(page, 'line', 'rows')
    await arrowOf(nodeAt(editorPage, 'line')).click()
    const popup = popupOf(page)
    await expect(popup.getByRole('button', { name: 'before' })).toHaveCount(0)
    await popup.getByRole('button', { name: 'Show 200 more' }).click()
    await expect(numbersOf(popup).first()).toHaveText('201')
    await expect(rowsOf(popup)).toHaveCount(200)
    await expect(rowsOf(popup).first()).toBeInViewport()
    await popup.getByRole('button', { name: 'Show 200 before' }).click()
    await expect(numbersOf(popup).first()).toHaveText('1')
    await expect(rowsOf(popup)).toHaveCount(200)
    await expect(rowsOf(popup).last()).toBeInViewport()
  })

  test('stays where the list is, in the window, when the count goes', async ({
    page,
    editorPage,
  }) => {
    await answer(page, 'line', 'rows')
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(200)
    const count = node.getByTestId('hidden-items')
    const window = page.viewportSize()!
    // Near the lower edge: there is no room for the pop-up below.
    await actions.scrollGraphTo(page, count, window.height - 100)
    const { x } = await box(count)
    await count.click()
    const popup = popupOf(page)
    await expect(numbersOf(popup).last()).toHaveText('201')
    expect(await rowsOf(popup).count()).toBeLessThanOrEqual(200)
    const inWindow = async () => {
      const { x, y, width, height } = await box(popup)
      return x >= 0 && y >= 0 && x + width <= window.width && y + height <= window.height
    }
    await expect.poll(inWindow).toBe(true)
    await removeIn(popup).last().click()
    await expect(count).toHaveCount(0)
    await expect(popup).toContainText('200 items')
    await expect.poll(inWindow).toBe(true)
    expect(Math.abs((await box(popup)).x - x)).toBeLessThan(120)
    await popup.getByTestId('add-list-item').click()
    await expect(popup).toContainText('201 items')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
  })

  test('the rows in the node take no item from it', async ({ page, editorPage }) => {
    await answer(page, 'line', 'rows')
    const node = nodeAt(editorPage, 'rows')
    const count = node.getByTestId('hidden-items')
    await node.click({ position: { x: 14, y: 14 } })
    await actions.scrollGraphTo(page, count, 700)
    await count.click()
    const popup = popupOf(page)
    await expect(numbersOf(popup).last()).toHaveText('201')
    const rowInNode = node.locator('.listRows .number').nth(195)
    await dragTo(page, popup.locator('.handleWrapper').last(), rowInNode)
    await expect(popup).toContainText('201 items')
    await expect(numbersOf(popup).last()).toHaveText('201')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'rows')).toBe(`rows = Data.read [${many(201)}]`)
  })

  test('gives the focus back to the count that opened it', async ({ page, editorPage }) => {
    await answer(page, 'line', 'rows')
    const count = nodeAt(editorPage, 'rows').getByTestId('hidden-items')
    await count.focus()
    await page.keyboard.press('Enter')
    await expect(popupOf(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(count).toBeFocused()
  })
})

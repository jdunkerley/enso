/** @file Longer lists (#880): cut on one line, in rows in an open node, and in a pop-up elsewhere. */
import { axeBuilder, waitForAnimationsToSettle } from 'integration-test/accessibility'
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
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
const MAIN = `from Standard.Base import all

main =
    extra = 'notes'
    third = 'c'
    long = Data.read [${quoted(NAMES)}, extra] on_problems=Report_Warning
    short = Data.read ['a', 'b', third]
    rows = Data.read [${quoted(NAMES)}, extra] on_problems=Report_Warning
    whole = [1, 2, 3, 4, 5]
    chain = 'x' + (Data.read [${quoted(NAMES)}])
    calls = Data.read [Data.read_many 'a.csv' format=Auto_Detect, 'b']
`
const READ = {
  module: 'Standard.Base.Data',
  definedOnType: 'Standard.Base.Data',
  name: 'read',
} as const

function useMain(main: string, places: Record<string, { x: number; y: number }>, open: string[]) {
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(main)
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
const PLACES = {
  // The editor fixture waits for the first node to be at x = -16.
  extra: { x: -16, y: 0 },
  third: { x: 200, y: 400 },
  long: { x: 0, y: 100 },
  short: { x: 0, y: 480 },
  rows: { x: 0, y: 560 },
  whole: { x: 450, y: 560 },
  chain: { x: 0, y: 850 },
  calls: { x: 0, y: 930 },
}

async function answer(page: Page) {
  for (const name of ['long', 'rows'])
    await mockMethodCallInfo(page, name, { methodPointer: READ, notAppliedArguments: [1] })
  for (const name of ['short', 'calls'])
    await mockMethodCallInfo(page, name, { methodPointer: READ, notAppliedArguments: [1, 2] })
}
const nodeAt = (editorPage: EditorPageActions, name: string) => editorPage.locateNodes(name)
const arrowOf = (node: Locator) => node.getByTestId('toggle-list')
const popupOf = (page: Page) => page.getByTestId('list-popup')
const rowsOf = (list: Locator) => list.getByTestId('list-row')
const textsOf = (list: Locator) =>
  list.getByTestId('list-item-content').getByTestId('widget-text-content')

async function moduleCode(page: Page): Promise<string> {
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
  const code = await page.evaluate(() => (window as any).__codeEditorApi.textContent())
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeHidden()
  return code
}
/** The line of the node `binding` in the code. */
async function lineOf(page: Page, binding: string) {
  const line = (await moduleCode(page)).split('\n').find((l) => l.trim().startsWith(`${binding} =`))
  return line?.trim()
}
async function box(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!
}
/** Where the edges into the node end, on the screen. */
async function edgeEnds(page: Page, node: Locator) {
  const target = await node.getAttribute('data-node-id')
  return page.locator(`.GraphEdge[data-target-node-id="${target}"] path.io`).evaluateAll((paths) =>
    (paths as SVGPathElement[]).map((path) => {
      const { x, y } = path
        .getPointAtLength(path.getTotalLength())
        .matrixTransform(path.getScreenCTM()!)
      return { x, y }
    }),
  )
}

test.describe('On one line', () => {
  useMain(MAIN, PLACES, ['rows'])

  test('a list of more than three items shows three and how many more; its arrow always shows', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const long = nodeAt(editorPage, 'long')
    await expect(textsOf(long)).toHaveText(['id', 'name', 'region'])
    await expect(long.getByTestId('hidden-items')).toHaveText('… +3')
    await expect(long.getByTestId('hidden-items')).toHaveAccessibleName('3 more items')
    await expect(arrowOf(long)).toHaveCount(1)
    // Nothing is cut from a shorter one, and its arrow shows on a selected node.
    const short = nodeAt(editorPage, 'short')
    await expect(short.getByTestId('list-item-content')).toHaveCount(3)
    await expect(short.getByTestId('hidden-items')).toHaveCount(0)
    await expect(arrowOf(short)).toHaveCount(0)
    await short.click({ position: { x: 14, y: 14 } })
    await expect(arrowOf(short)).toHaveCount(1)
    // The node is as high as any other.
    expect((await box(long)).height).toBe(32)
  })

  test('the edge into an item that is not drawn ends at the count, and can be disconnected', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const long = nodeAt(editorPage, 'long')
    const count = await box(long.getByTestId('hidden-items'))
    await expect.poll(async () => (await edgeEnds(page, long)).length).toBe(1)
    const middle = count.x + count.width / 2
    await expect
      .poll(async () => Math.abs((await edgeEnds(page, long))[0]!.x - middle))
      .toBeLessThan(1)
    // It is disconnected as any other.
    const edge = page
      .locator(`.GraphEdge[data-target-node-id="${await long.getAttribute('data-node-id')}"]`)
      .locator('.edge.io')
    const point = await edge.evaluate((path: SVGPathElement) => {
      const middle = path.getPointAtLength(path.getTotalLength() * 0.5)
      const { x, y } = middle.matrixTransform(path.getScreenCTM()!)
      return { x, y }
    })
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.getByTestId('contextMenu').getByText('Delete Selected Connection').click()
    await expect.poll(async () => (await edgeEnds(page, long)).length).toBe(0)
    expect(await lineOf(page, 'long')).toBe(
      `long = Data.read [${quoted(NAMES)}, _] on_problems=Report_Warning`,
    )
  })
})

test.describe('In rows', () => {
  useMain(MAIN, PLACES, ['rows'])

  test('a list opens with its node, an item to a line', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(6)
    await expect(textsOf(node)).toHaveText(NAMES)
    await expect(node.getByTestId('item-count')).toHaveText('6 items')
    await expect(node.getByTestId('hidden-items')).toHaveCount(0)
    const boxes = await Promise.all((await rowsOf(node).all()).map(box))
    boxes.reduce((above, below) => {
      expect([Math.round(below.x - above.x), Math.round(below.y - above.y)]).toEqual([0, 28])
      return below
    })
    // Its last line, then the next argument.
    const add = await box(node.getByTestId('add-list-item'))
    expect(Math.round(add.y - boxes.at(-1)!.y)).toBe(28)
    const next = await box(locate.argumentRow(node, 'on_problems'))
    expect(Math.round(next.y - add.y)).toBe(28)
  })

  test('its arrow closes it, which is kept while the node is closed; one undo each', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(6)
    const open = await box(node)
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(0)
    await expect(textsOf(node)).toHaveCount(3)
    await expect(node.getByTestId('hidden-items')).toHaveText('… +3')
    await expect(arrowOf(node)).toHaveAttribute('aria-expanded', 'false')
    const own = locate.argumentRowsToggle(node)
    await own.click()
    await expect(locate.argumentRows(node)).toHaveCount(0)
    await node.click({ position: { x: 14, y: 14 } })
    await own.click()
    await expect(locate.argumentRows(node)).toHaveCount(2)
    await expect(rowsOf(node)).toHaveCount(0)
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(6)
    await expect.poll(async () => (await box(node)).height).toBe(open.height)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(node)).toHaveCount(0)
    for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(node)).toHaveCount(6)
  })

  test('selecting the node only shows the handles', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(6)
    await expect(node.getByRole('button', { name: 'Remove item' })).toHaveCount(0)
    const before = await Promise.all((await rowsOf(node).all()).map(box))
    const { height } = await box(node)
    await node.click({ position: { x: 14, y: 14 } })
    await expect(node.getByRole('button', { name: 'Remove item' })).toHaveCount(6)
    expect(await Promise.all((await rowsOf(node).all()).map(box))).toEqual(before)
    expect((await box(node)).height).toBe(height)
  })

  test('items are removed, added and dragged to another place', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await node.click({ position: { x: 14, y: 14 } })
    await node.getByRole('button', { name: 'Remove item' }).nth(1).click()
    await expect(textsOf(node)).toHaveText(['id', 'region', 'status', 'tax'])
    await node.getByTestId('add-list-item').click()
    await expect(rowsOf(node)).toHaveCount(6)
    await node.locator('[draggable]').first().hover()
    await page.mouse.down()
    const target = await box(rowsOf(node).nth(2))
    for (const dy of [0, 6, 12, 18, 22]) await page.mouse.move(target.x + 20, target.y + dy)
    await expect(node.getByTestId('dragPlaceholder')).toHaveCount(1)
    await page.mouse.up()
    await expect(textsOf(node)).toHaveText(['region', 'status', 'id', 'tax', ''])
    expect(await lineOf(page, 'rows')).toBe(
      `rows = Data.read ['region', 'status', 'id', 'tax', extra, ''] on_problems=Report_Warning`,
    )
  })

  test('the edge into an item goes to its row, from the left', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(6)
    const toItem = async () => {
      const [end] = await edgeEnds(page, node)
      const row = await box(rowsOf(node).last())
      const { x } = await box(node)
      return end && [Math.round(end.x - x), Math.round(end.y - (row.y + 12))]
    }
    await expect.poll(toItem).toEqual([0, 0])
    await expect(node.getByTestId('row-input-arrow')).toHaveCount(1)
    // Its row moves up when one above goes.
    await node.click({ position: { x: 14, y: 14 } })
    await node.getByRole('button', { name: 'Remove item' }).first().click()
    await expect(rowsOf(node)).toHaveCount(5)
    await expect.poll(toItem).toEqual([0, 0])
    // Closed, the list has the edge at its line.
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(0)
    await expect
      .poll(async () => {
        const [end] = await edgeEnds(page, node)
        return Math.round(end!.y - (await box(locate.argumentRow(node, 'path'))).y)
      })
      .toBe(12)
  })

  test('a list that is the whole node opens with the arrow of the node', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'whole')
    await expect(node.getByTestId('list-item-content')).toHaveCount(3)
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(5)
    await expect(popupOf(page)).toHaveCount(0)
    // The first line and the arrow stay on the node's own.
    const { x, y, width } = await box(node)
    const arrow = await box(arrowOf(node))
    expect(arrow.y + arrow.height).toBeLessThanOrEqual(y + 32)
    expect(arrow.x + arrow.width).toBeGreaterThan(x + width - 12)
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(0)
    await expect.poll(async () => (await box(node)).height).toBe(32)
    // The node's own menu and shortcut do the same.
    await node.click({ position: { x: 14, y: 14 } })
    await page.keyboard.press('ControlOrMeta+Alt+E')
    await expect(rowsOf(node)).toHaveCount(5)
  })

  test('a call in a list opens in its row', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'calls')
    await node.click({ position: { x: 14, y: 14 } })
    await locate.argumentRowsToggle(node).click()
    await expect(rowsOf(node)).toHaveCount(2)
    await rowsOf(node).first().getByTestId('toggle-argument-rows').click()
    const names = locate.argumentRows(rowsOf(node).first())
    await expect(names).toHaveCount(2)
    const [first, second] = await Promise.all((await rowsOf(node).all()).map(box))
    expect(second!.y - first!.y).toBeGreaterThan(80)
  })
})

test.describe('Room for a list', () => {
  useMain(
    `from Standard.Base import all

main =
    list = Data.read [${quoted(NAMES)}]
    below = 5
    aside = 6
`,
    // `aside` stands beside the list on one line, and under it only when that is wider.
    { list: { x: -16, y: 0 }, below: { x: -16, y: 48 }, aside: { x: 700, y: 48 } },
    [],
  )

  test('the nodes under it move for its rows, and back; the pop-up moves none', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    await mockMethodCallInfo(page, 'list', { methodPointer: READ, notAppliedArguments: [1, 2] })
    const node = nodeAt(editorPage, 'list')
    await expect(node.locator('.WidgetArgumentName').first()).toContainText('path')
    const below = nodeAt(editorPage, 'below')
    const aside = nodeAt(editorPage, 'aside')
    /** How far the nodes are under the top of the list's node, once nothing moves any more. */
    const places = async () => {
      const read = async () => {
        const [list, a, b] = await Promise.all([box(node), box(below), box(aside)])
        return [a.y - list.y, b.y - list.y].map(Math.round)
      }
      let last = await read()
      await expect
        .poll(async () => {
          const before = last
          await page.waitForTimeout(300)
          last = await read()
          return last.join() === before.join()
        })
        .toBe(true)
      return last
    }
    const start = await places()
    expect(start).toEqual([48, 48])
    await arrowOf(node).click()
    await expect(popupOf(page)).toHaveCount(1)
    expect(await places()).toEqual(start)
    await page.keyboard.press('Escape')

    await node.click({ position: { x: 14, y: 14 } })
    await locate.argumentRowsToggle(node).click()
    await expect(rowsOf(node)).toHaveCount(5)
    const open = await places()
    expect(open[0]).toBeGreaterThan((await box(node)).height)
    expect(open[1]).toBe(48)
    // A line more, and a line less.
    await node.getByTestId('add-list-item').click()
    await expect(rowsOf(node)).toHaveCount(6)
    await expect.poll(places).toEqual([open[0]! + 28, 48])
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(node)).toHaveCount(5)
    await expect.poll(places).toEqual(open)
    // The list on one line, with the arguments still in rows.
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(0)
    await expect.poll(async () => (await places())[0]).toBeLessThan(open[0]! - 100)
    await arrowOf(node).click()
    await expect.poll(places).toEqual(open)
    await locate.argumentRowsToggle(node).click()
    await expect.poll(places).toEqual(start)
    for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(node)).toHaveCount(5)
    await expect.poll(places).toEqual(open)
  })
})

test.describe('The pop-up', () => {
  useMain(MAIN, PLACES, ['rows'])

  test('shows all items below the list, and closes on Escape or a press elsewhere', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'long')
    await arrowOf(node).click()
    const popup = popupOf(page)
    await expect(popup).toHaveCount(1)
    await expect(textsOf(popup)).toHaveText(NAMES)
    await expect(popup).toContainText('path: 6 items')
    await expect(arrowOf(node)).toHaveAttribute('aria-expanded', 'true')
    const list = await box(node.getByTestId('list').first())
    expect((await box(popup)).y).toBeGreaterThan(list.y + list.height)
    expect((await box(node.locator('.nodeBackground'))).height).toBe(32)
    // The node has the ports, the pop-up none.
    await expect(popup.locator('[data-port]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    await arrowOf(node).click()
    await expect(popup).toHaveCount(1)
    await arrowOf(node).click()
    await expect(popup).toHaveCount(0)
    await arrowOf(node).click()
    await actions.clickAtBackground(page)
    await expect(popup).toHaveCount(0)
  })

  test('each edit in it applies at once, and it stays open', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'long')
    await arrowOf(node).click()
    const popup = popupOf(page)
    await popup.getByRole('button', { name: 'Remove item' }).nth(3).click()
    await expect(textsOf(popup)).toHaveText(['id', 'name', 'region', 'tax'])
    await expect(node.getByTestId('hidden-items')).toHaveText('… +2')
    await textsOf(popup).nth(1).click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('surname')
    await page.keyboard.press('Enter')
    await expect(textsOf(popup)).toHaveText(['id', 'surname', 'region', 'tax'])
    await popup.getByTestId('add-list-item').click()
    await expect(rowsOf(popup)).toHaveCount(6)
    await popup.locator('[draggable]').first().hover()
    await page.mouse.down()
    const target = await box(rowsOf(popup).nth(2))
    for (const dy of [0, 6, 12, 18, 22]) await page.mouse.move(target.x + 20, target.y + dy)
    await page.mouse.up()
    await expect(textsOf(popup)).toHaveText(['surname', 'region', 'id', 'tax', ''])
    await expect(popup).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'long')).toBe(
      `long = Data.read ['surname', 'region', 'id', 'tax', extra, ''] on_problems=Report_Warning`,
    )
  })

  test('works from the keyboard, and axe finds nothing new', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'long')
    const arrow = arrowOf(node)
    await arrow.focus()
    await page.keyboard.press('Enter')
    const popup = popupOf(page)
    await expect(popup).toBeFocused()
    await expect(popup).toHaveAccessibleName('Items of path')
    // The keys of the graph are not for it: this would delete the node.
    await page.keyboard.press('Delete')
    await expect(node).toHaveCount(1)
    const rules = async (selector: string) => {
      await waitForAnimationsToSettle(page)
      return (await axeBuilder(page).include(selector).analyze()).violations.map(({ id }) => id)
    }
    // What a list on one line has too.
    const known = await rules('.GraphNode .WidgetTreeRoot .WidgetVector')
    expect((await rules('[data-testid="list-popup"]')).filter((id) => !known.includes(id))).toEqual(
      [],
    )
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    await expect(arrow).toBeFocused()
  })

  test('closes with its arrow, and when the list is put in rows', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await expect(rowsOf(node)).toHaveCount(6)
    await locate.argumentRowsToggle(node).click()
    await expect(rowsOf(node)).toHaveCount(0)
    const popup = popupOf(page)
    await arrowOf(node).click()
    await expect(popup).toHaveCount(1)
    await arrowOf(node).click()
    await expect(popup).toHaveCount(0)
    await arrowOf(node).click()
    await expect(popup).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(node)).toHaveCount(6)
    await expect(popup).toHaveCount(0)
  })

  test('does not scroll for the arrow of a drop-down under its last item', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'calls')
    await node.click({ position: { x: 14, y: 14 } })
    await arrowOf(node).click()
    const popup = popupOf(page)
    await expect(rowsOf(popup)).toHaveCount(2)
    // An arrow as the widgets draw it: under the item, outside its row.
    const overflow = await popup.locator('.DraggableList').evaluate((list) => {
      const row = [...list.querySelectorAll<HTMLElement>('[data-testid="list-row"]')].at(-1)!
      const arrow = row.appendChild(document.createElement('div'))
      arrow.style.cssText = 'position: absolute; bottom: -8px; height: 16px; width: 16px'
      row.style.position = 'relative'
      return list.scrollHeight - list.clientHeight
    })
    expect(overflow).toBe(0)
  })

  test('a list in an operator chain has one, also in an open node', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'chain')
    await arrowOf(node).click()
    await expect(rowsOf(popupOf(page))).toHaveCount(5)
  })
})

test.describe('Paste', () => {
  useMain(MAIN, PLACES, ['rows'])
  const copy = (page: Page, text: string) =>
    page.evaluate((text) => window.navigator.clipboard.writeText(text), text)
  const pasteIn = (list: Locator) => list.getByTestId('paste-list-items')
  const toasts = (page: Page) => page.getByTestId('toast-host')

  test('adds the values after the last item, in one undo step', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    const before = await lineOf(page, 'rows')
    await copy(page, "one\r\nit's\r\nthree\r\n")
    await pasteIn(node).click()
    await expect(rowsOf(node)).toHaveCount(9)
    expect(await lineOf(page, 'rows')).toBe(
      before!.replace('extra]', `extra, 'one', 'it\\'s', 'three']`),
    )
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(rowsOf(node)).toHaveCount(6)
    expect(await lineOf(page, 'rows')).toBe(before)
  })

  test('of a thousand values draws only the last ones, in one undo step', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const long = nodeAt(editorPage, 'long')
    await arrowOf(long).click()
    const popup = popupOf(page)
    await copy(page, Array.from({ length: 1000 }, (_, i) => `v${i + 1}`).join('\n'))
    await pasteIn(popup).click()
    await expect(popup).toContainText('path: 1006 items')
    await expect(textsOf(popup).last()).toHaveText('v1000')
    await expect(popup.locator('.number').last()).toHaveText('1006')
    await expect(rowsOf(popup).last()).toBeInViewport()
    expect(await rowsOf(popup).count()).toBeLessThanOrEqual(200)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(popup).toContainText('path: 6 items')
    await expect(rowsOf(popup)).toHaveCount(6)
  })

  test('takes Mod+V while the list has the focus, but not from a text field', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const nodes = await locate.graphNode(page).count()
    const long = nodeAt(editorPage, 'long')
    // On its arrow, the list has the focus.
    await copy(page, 'one, two')
    await arrowOf(long).focus()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(long.getByTestId('hidden-items')).toHaveText('… +5')
    await arrowOf(long).click()
    const popup = popupOf(page)
    await expect(popup).toBeFocused()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(rowsOf(popup)).toHaveCount(10)
    await pasteIn(popup).focus()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(rowsOf(popup)).toHaveCount(12)
    // Nor is it lost with the focus, when an edit ends.
    const text = textsOf(popup).first()
    await text.click()
    await page.keyboard.press('Enter')
    await page.keyboard.press('ControlOrMeta+V')
    await expect(rowsOf(popup)).toHaveCount(14)
    // (The browser pastes into a field from the clipboard of the system, not from the mock.)
    await text.click()
    await page.keyboard.press('ControlOrMeta+V')
    await page.evaluate(() => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', 'pasted')
      const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
      document.activeElement!.dispatchEvent(event)
    })
    await expect(text).toHaveText('pasted')
    await expect(rowsOf(popup)).toHaveCount(14)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    const rows = nodeAt(editorPage, 'rows')
    await rows.getByTestId('add-list-item').focus()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(rowsOf(rows)).toHaveCount(8)
    await expect(locate.graphNode(page)).toHaveCount(nodes)
  })

  test('says so when it fails, and changes nothing', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'rows')
    await page.evaluate(() => {
      const readText = () => Promise.reject(new Error('Denied.'))
      Object.assign(window.navigator.clipboard, { readText })
    })
    await pasteIn(node).click()
    await expect(toasts(page)).toContainText('Pasting failed, and the list was not changed.')
    await expect(rowsOf(node)).toHaveCount(6)
  })

  test('a list of numbers takes numbers, a vector of anything, and says why it takes nothing', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'whole')
    await node.click({ position: { x: 14, y: 14 } })
    await arrowOf(node).click()
    await expect(rowsOf(node)).toHaveCount(5)
    await copy(page, '6\t7.5')
    await pasteIn(node).click()
    await expect(rowsOf(node)).toHaveCount(7)
    await copy(page, '1,234')
    await pasteIn(node).click()
    await expect(toasts(page)).toContainText('“1,234”')
    await copy(page, "['a', third]")
    await pasteIn(node).click()
    await expect(rowsOf(node)).toHaveCount(9)
    expect(await lineOf(page, 'whole')).toBe("whole = [1, 2, 3, 4, 5, 6, 7.5, 'a', third]")
    await copy(page, ' \n')
    await pasteIn(node).click()
    await expect(toasts(page)).toContainText('the clipboard has no values')
    await expect(rowsOf(node)).toHaveCount(9)
  })
})

test.describe('With a column picker', () => {
  const COLUMNS = `from Standard.Base import all
from Standard.Table import all

main =
    data = Data.read 'a.csv'
    selected = data.select_columns ['Column A', 'x', 'y', 'z', 'w']
`
  const AT = { data: { x: -16, y: 0 }, selected: { x: 0, y: 100 } }
  useMain(COLUMNS, AT, [])

  test.beforeEach(async ({ editorPage, page }) => {
    await editorPage
    await mockMethodCallInfo(page, 'selected', {
      methodPointer: {
        module: 'Standard.Table.Table',
        definedOnType: 'Standard.Table.Table.Table',
        name: 'select_columns',
      },
      notAppliedArguments: [],
    })
  })
  const pickerOf = (node: Locator) => node.locator('.SelectionSubmenu .DropdownWidget')

  test('"Add item" opens the picker, from the pop-up too; the other controls do not', async ({
    page,
    editorPage,
  }) => {
    const node = nodeAt(editorPage, 'selected')
    await expect(node.getByRole('button', { name: 'Edit columns' })).toHaveCount(1)
    await expect(arrowOf(node)).toHaveCount(1)
    await arrowOf(node).click()
    const popup = popupOf(page)
    await popup.getByRole('button', { name: 'Remove item' }).last().click()
    await expect(rowsOf(popup)).toHaveCount(4)
    await popup.locator('[draggable]').first().click()
    await expect(pickerOf(node)).toHaveCount(0)
    await popup.getByTestId('add-list-item').click()
    await expect(pickerOf(node)).toHaveCount(1)
    await pickerOf(node).getByText('Column B').click()
    expect(await lineOf(page, 'selected')).toBe(
      `selected = data.select_columns ['Column A', 'x', 'y', 'z', 'Column B']`,
    )
  })

  test('"Paste" adds names of columns, and does not open the picker', async ({
    page,
    editorPage,
  }) => {
    const node = nodeAt(editorPage, 'selected')
    await expect(node.getByRole('button', { name: 'Edit columns' })).toHaveCount(1)
    await expect(arrowOf(node)).toHaveCount(1)
    await arrowOf(node).click()
    const popup = popupOf(page)
    await page.evaluate(() => window.navigator.clipboard.writeText('2024\n2025'))
    await popup.getByTestId('paste-list-items').click()
    await expect(rowsOf(popup)).toHaveCount(7)
    await expect(pickerOf(node)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    expect(await lineOf(page, 'selected')).toBe(
      `selected = data.select_columns ['Column A', 'x', 'y', 'z', 'w', '2024', '2025']`,
    )
  })

  test('in rows too', async ({ editorPage }) => {
    const node = nodeAt(editorPage, 'selected')
    await node.click({ position: { x: 14, y: 14 } })
    await locate.argumentRowsToggle(node).click()
    await expect(rowsOf(node)).toHaveCount(5)
    await node.locator('[draggable]').first().click()
    await node.getByRole('button', { name: 'Remove item' }).last().click()
    await expect(rowsOf(node)).toHaveCount(4)
    await expect(pickerOf(node)).toHaveCount(0)
    await node.getByTestId('add-list-item').click()
    await expect(pickerOf(node)).toHaveCount(1)
    // Below the list, not over it.
    const add = await box(node.getByTestId('add-list-item'))
    expect((await box(pickerOf(node))).y).toBeGreaterThan(add.y + add.height - 1)
  })
})

test.describe('A list of hundreds of items', () => {
  const MANY = Array.from({ length: 450 }, (_, i) => (i === 420 ? 'far' : String(i + 1)))
  useMain(
    `from Standard.Base import all

main =
    far = 5
    many = Data.read [${MANY.join(', ')}]
`,
    { far: { x: -16, y: 0 }, many: { x: 0, y: 100 } },
    ['many'],
  )

  test('has 16 rows; the last line opens the pop-up at the others, 200 at a time', async ({
    page,
    editorPage,
  }) => {
    test.slow()
    await editorPage
    await mockMethodCallInfo(page, 'many', { methodPointer: READ, notAppliedArguments: [1, 2] })
    const node = nodeAt(editorPage, 'many')
    const list = node.locator('.listRows')
    await expect(rowsOf(list)).toHaveCount(16)
    const more = node.getByTestId('hidden-items')
    await expect(more).toHaveText('… +434')
    // The edge into the item 421 ends at that line.
    const line = await box(more)
    await expect
      .poll(async () => Math.abs((await edgeEnds(page, node))[0]!.y - (line.y + 12)))
      .toBeLessThan(1)
    // Bring it into sight, to press it and the pop-up's buttons as a user does.
    await actions.scrollGraphTo(page, more, 800)
    await more.click()
    const popup = popupOf(page)
    const numbers = popup.locator('.number')
    await expect(rowsOf(popup)).toHaveCount(200)
    // At the first that is not in the node, and with the few before it in reach.
    await expect(numbers.first()).toHaveText('1')
    await expect(rowsOf(popup).nth(16)).toBeInViewport()
    await expect(rowsOf(popup).nth(14)).not.toBeInViewport()
    await popup.getByRole('button', { name: 'Show 200 more' }).click()
    await expect(numbers.first()).toHaveText('201')
    await expect(rowsOf(popup).first()).toBeInViewport()
    await popup.getByRole('button', { name: 'Show 50 more' }).click()
    await expect(rowsOf(popup)).toHaveCount(50)
    await expect(numbers.last()).toHaveText('450')
    await expect(popup.getByRole('button', { name: /more/ })).toHaveCount(0)
    await expect(rowsOf(list)).toHaveCount(16)
  })
})

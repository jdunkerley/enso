/** @file A node's arguments in rows (#879): layout, opening and closing, edges, making room. */
import { axeBuilder, waitForAnimationsToSettle } from 'integration-test/accessibility'
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  restoreMockMainFile,
  setMockMainFile,
  setMockNodeStates,
  setMockOpenFrames,
  type MockNodeState,
} from 'integration-test/mock/lsHandler'
import { TEXT } from '../actions'
import * as actions from './actions'
import { mockFrameBodyValues, mockMethodCallInfo } from './expressionUpdates'
import * as locate from './locate'

test.afterEach(restoreMockMainFile)

const NESTED_CALL = "Data.read_many 'a.csv' format=Auto_Detect"
const MAIN = `from Standard.Base import all

main =
    data = Data.read 'a.csv' format=Auto_Detect on_problems=Report_Warning
    short = Data.read 'a.csv'
    nested = Data.read (${NESTED_CALL}) on_problems=Report_Warning
    chained = Data.read ('a' + (Data.read_many 'b.csv')) on_problems=Report_Warning
    below = 5
`

const READ = {
  module: 'Standard.Base.Data',
  definedOnType: 'Standard.Base.Data',
  name: 'read',
} as const
const READ_MANY = { ...READ, name: 'read_many' } as const

const PLACES: Record<string, { x: number; y: number }> = {
  // The editor fixture waits for the first node to be at x = -16, where it is placed when unsaved.
  data: { x: -16, y: 0 },
  short: { x: 900, y: 0 },
  nested: { x: -16, y: 400 },
  chained: { x: 900, y: 400 },
  below: { x: -16, y: 900 },
}

/** Open the project with these nodes' saved state on top of a fixed place for each. */
function useNodes(states: Omit<MockNodeState, 'position'>[], main = MAIN) {
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(main)
        setMockNodeStates(
          Object.entries(PLACES).map(([binding, position]) => ({
            position,
            ...states.find((state) => state.binding === binding),
            binding,
          })),
        )
      },
    },
  })
}

/** What the engine reports for the calls. */
async function answerCalls(page: Page) {
  await mockMethodCallInfo(page, 'data', { methodPointer: READ, notAppliedArguments: [] })
  await mockMethodCallInfo(page, 'short', { methodPointer: READ, notAppliedArguments: [1, 2] })
  await mockMethodCallInfo(page, 'nested', { methodPointer: READ, notAppliedArguments: [1] })
  await mockMethodCallInfo(
    page,
    { binding: 'nested', expr: NESTED_CALL },
    { methodPointer: READ_MANY, notAppliedArguments: [2, 3] },
  )
  await mockMethodCallInfo(page, 'chained', { methodPointer: READ, notAppliedArguments: [1] })
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}
async function box(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!
}
/** The boxes of `locator`, relative to the node's top-left corner, in scene px. */
async function boxesIn(node: Locator, locator: Locator): Promise<Box[]> {
  const scale = await sceneScale(node)
  const origin = await box(node)
  const boxes: Box[] = []
  for (const item of await locator.all()) {
    const { x, y, width, height } = await box(item)
    boxes.push({
      x: (x - origin.x) / scale,
      y: (y - origin.y) / scale,
      width: width / scale,
      height: height / scale,
    })
  }
  return boxes
}
async function boxIn(node: Locator, locator: Locator): Promise<Box> {
  await expect(locator).toHaveCount(1)
  return (await boxesIn(node, locator))[0]!
}
function sceneScale(node: Locator): Promise<number> {
  return node.evaluate(
    (el) => el.getBoundingClientRect().width / parseFloat(getComputedStyle(el).width),
  )
}
const nodeAt = (editorPage: EditorPageActions, name: string) => editorPage.locateNodes(name)

/** Wait until the box of `locator` in its node has not changed for a while (half a second). */
async function settled(node: Locator) {
  let last: string | undefined
  let same = 0
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await box(node))
        same = now === last ? same + 1 : 0
        last = now
        return same
      },
      { intervals: [100] },
    )
    .toBeGreaterThanOrEqual(5)
}

/** The ids of the accessibility rules axe finds broken in the element. */
async function axeRules(page: Page, selector: string): Promise<string[]> {
  await waitForAnimationsToSettle(page)
  const { violations } = await axeBuilder(page).include(selector).analyze()
  return violations.map(({ id }) => id)
}

/** Every number is within a pixel of the others. */
function expectAligned(numbers: number[]) {
  expect(Math.max(...numbers) - Math.min(...numbers)).toBeLessThanOrEqual(1)
}

test.describe('Rows of an open node', () => {
  useNodes([
    { binding: 'data', argumentRows: true, height: 90 },
    { binding: 'short', argumentRows: true },
    { binding: 'chained', argumentRows: true },
    { binding: 'nested', argumentRows: true },
  ])

  test('each argument has a line, names and values in a column each', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'data')
    const rows = locate.argumentRows(node)
    await expect(rows.getByTestId('argument-row-name')).toHaveText([
      'path',
      'format',
      'on_problems',
    ])
    await expect(locate.argumentRowValue(locate.argumentRow(node, 'format'))).toContainText(
      'Auto_Detect',
    )
    const boxes = await boxesIn(node, rows)
    // The first line of the node is 32 px, its text 24 px high in the middle of it.
    expect(boxes.map(({ y }) => Math.round(y))).toEqual([32, 60, 88])
    expect(boxes.map(({ height }) => Math.round(height))).toEqual([24, 24, 24])
    const names = await boxesIn(node, rows.getByTestId('argument-row-name'))
    const values = await boxesIn(node, rows.getByTestId('argument-row-value'))
    expectAligned(names.map(({ x }) => x))
    expectAligned(values.map(({ x }) => x))
    // The value column is as far as the longest name.
    expect(values[0]!.x).toBeGreaterThan(names[2]!.x + names[2]!.width - 1)
    // A saved height is for one line only: the node fits its rows.
    expect(Math.round((await boxIn(node, node.locator('.nodeBackground'))).height)).toBe(120)
  })

  test('the ＋ has a line of its own, and selecting moves nothing', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    const rows = locate.argumentRows(node)
    await expect(rows).toHaveCount(1)
    const plus = actions.addArgumentButtons(node)
    await expect(plus).toHaveCount(1)
    const before = { node: await box(node), rows: await boxesIn(node, rows) }
    const plusBox = await boxIn(node, plus)
    expect(plusBox.y).toBeGreaterThanOrEqual(before.rows[0]!.y + 24 + 4)
    expect(plusBox.y + plusBox.height).toBeLessThanOrEqual(before.node.height)
    await node.click({ position: { x: 14, y: 14 } })
    await expect(node).toBeSelected()
    await settled(node)
    expect((await box(node)).height).toBe(before.node.height)
    expect((await boxesIn(node, rows)).map(({ y }) => y)).toEqual(before.rows.map(({ y }) => y))
    expect(await boxIn(node, plus)).toEqual(plusBox)
  })

  test('a nested call, and an operator chain, stay on one line', async ({ page, editorPage }) => {
    await answerCalls(page)
    for (const name of ['nested', 'chained']) {
      const node = nodeAt(editorPage, name)
      const rows = locate.argumentRows(node)
      await expect(rows.getByTestId('argument-row-name')).toHaveText(['path', 'on_problems'])
      expect((await boxesIn(node, rows)).map(({ height }) => Math.round(height))).toEqual([24, 24])
    }
    await expect(locate.argumentRow(nodeAt(editorPage, 'nested'), 'path')).toContainText(
      'read_many',
    )
  })

  test('a drop-down opens under its value', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'data')
    const value = locate.argumentRowValue(locate.argumentRow(node, 'on_problems'))
    await value.click()
    const list = page.locator('.DropdownWidget')
    await expect(list).toBeVisible()
    const valueBox = await box(value)
    await expect
      .poll(async () => {
        const listBox = await box(list)
        // Kept within the node, a list wider than its value starts a little left of it.
        const middle = valueBox.x + valueBox.width / 2
        const covers = listBox.x < middle && middle < listBox.x + listBox.width
        return covers && listBox.y >= valueBox.y + valueBox.height
      })
      .toBe(true)
  })
})

test.describe('Rows of a nested call', () => {
  useNodes([{ binding: 'nested', argumentRows: true, openCalls: [NESTED_CALL] }])

  test('its arguments are lines under its name, further right', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'nested')
    const rows = locate.argumentRows(node)
    await expect(rows.getByTestId('argument-row-name')).toHaveText([
      'path',
      'paths',
      'format',
      'on_problems',
    ])
    const [path, paths, format, onProblems] = await boxesIn(
      node,
      rows.getByTestId('argument-row-name'),
    )
    expect(path!.y).toBeLessThan(paths!.y)
    expect(Math.round(paths!.y - path!.y)).toBe(28)
    expect(Math.round(format!.y - paths!.y)).toBe(28)
    expectAligned([paths!.x, format!.x])
    expect(paths!.x).toBeGreaterThan(path!.x + 20)
    // The call's own ＋ comes between its last argument and the node's next one.
    const plus = await boxIn(node, actions.addArgumentButtons(locate.argumentRow(node, 'path')))
    expect(plus.y).toBeGreaterThan(format!.y)
    expect(plus.y).toBeLessThan(onProblems!.y)
    expectAligned([path!.x, onProblems!.x])
  })
})

test.describe('A long first line', () => {
  useNodes(
    [{ binding: 'data', argumentRows: true }],
    MAIN.replace(
      "Data.read 'a.csv' format=Auto_Detect on_problems=Report_Warning",
      "[10, 20, 30, 40].fold init=5 function='x'",
    ),
  )

  test('leaves the values next to their names', async ({ editorPage }) => {
    await editorPage
    const node = nodeAt(editorPage, 'data')
    const rows = locate.argumentRows(node)
    await expect(rows).toHaveCount(2)
    await settled(node)
    const name = await boxIn(node, rows.nth(1).getByTestId('argument-row-name'))
    const value = await boxIn(node, rows.nth(1).getByTestId('argument-row-value'))
    expect(Math.round(value.x - (name.x + name.width))).toBe(12)
  })
})

test.describe('Arguments of a function that is not known', () => {
  useNodes(
    [{ binding: 'data', argumentRows: true }],
    MAIN.replace(
      "Data.read 'a.csv' format=Auto_Detect on_problems=Report_Warning",
      "unknown 'a' 'a longer text' named='c'",
    ),
  )

  test('have their values in the values’ column, and the arrow says whose they are', async ({
    editorPage,
  }) => {
    await editorPage
    const node = nodeAt(editorPage, 'data')
    await expect(locate.argumentRows(node)).toHaveCount(3)
    await settled(node)
    const texts = await boxesIn(node, node.getByTestId('widget-text-content'))
    expect(texts).toHaveLength(3)
    expectAligned(texts.map(({ x }) => x))
    await expect(locate.argumentRowsToggle(node)).toHaveAccessibleName(
      'Arguments of unknown in rows',
    )
  })
})

test.describe('A text editor in a row', () => {
  useNodes(
    [{ binding: 'data', argumentRows: true }],
    MAIN.replace(
      "Data.read 'a.csv' format=Auto_Detect",
      "Data.read 'a.csv\\nb.csv' format=Auto_Detect",
    ),
  )

  test('makes its line taller and pushes the lines after it down', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'data')
    const rows = locate.argumentRows(node)
    await expect(rows).toHaveCount(3)
    await expect.poll(async () => (await boxesIn(node, rows))[0]!.height).toBeGreaterThan(30)
    const boxes = await boxesIn(node, rows)
    expect(Math.round(boxes[1]!.y)).toBe(Math.round(boxes[0]!.y + boxes[0]!.height + 4))
  })
})

test.describe('What selection shows', () => {
  useNodes(
    [
      { binding: 'data', argumentRows: true },
      { binding: 'short', argumentRows: true },
    ],
    MAIN.replace(
      "Data.read 'a.csv' format=Auto_Detect on_problems=Report_Warning",
      'Data.peek_at',
    ).replace("short = Data.read 'a.csv'", "short = Data.read ['a.csv', 'b.csv']"),
  )

  test('a list keeps the room of its handles, which only fade in', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    const items = node.getByTestId('list-item-content')
    await expect(items).toHaveCount(2)
    await expect(node.getByRole('button', { name: 'Remove item' })).toHaveCount(0)
    await settled(node)
    const before = { node: await box(node), items: await boxesIn(node, items) }
    await node.click({ position: { x: 14, y: 14 } })
    await expect(node).toBeSelected()
    await expect(node.getByRole('button', { name: 'Remove item' })).toHaveCount(2)
    await settled(node)
    expect(await box(node)).toEqual(before.node)
    expect(await boxesIn(node, items)).toEqual(before.items)
  })

  test('an argument shown only on a selected node always has its line', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const argument = (name: string) => ({
      name,
      reprType: 'Standard.Base.Data.Numbers.Integer',
      isSuspended: false,
      hasDefault: true,
      defaultValue: '0',
    })
    await editorPage.mockSuggestion({
      type: 'method',
      module: 'Standard.Base.Data',
      name: 'peek_at',
      isStatic: true,
      arguments: [argument('peek'), argument('skip')],
      selfType: 'Standard.Base.Data',
      returnType: 'Standard.Base.Any.Any',
      documentation: ' ---\narguments:\n  peek: selected\n---\nA method with a selected argument.',
      annotations: [],
    })
    await mockMethodCallInfo(page, 'data', {
      methodPointer: { ...READ, name: 'peek_at' },
      notAppliedArguments: [0, 1],
    })
    const node = nodeAt(editorPage, 'data')
    const names = locate.argumentRows(node).getByTestId('argument-row-name')
    await expect(node).not.toBeSelected()
    await expect(names).toHaveText(['peek'])
    const height = (await box(node)).height
    await node.click({ position: { x: 14, y: 14 } })
    await expect(node).toBeSelected()
    await expect(names).toHaveText(['peek'])
    expect((await box(node)).height).toBe(height)
  })
})

test.describe('A node on one line', () => {
  useNodes([
    { binding: 'data', height: 90 },
    { binding: 'nested', openCalls: [NESTED_CALL] },
  ])

  test('has no rows, keeps its saved height, and does not open a nested call', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    await expect(nodeAt(editorPage, 'data').getByText('on_problems')).toBeVisible()
    // (Drawn twice for a moment, when the engine's answer changes the widget that draws it.)
    await expect(nodeAt(editorPage, 'nested').getByText('read_many')).toHaveCount(1)
    await expect(page.getByTestId('argument-row')).toHaveCount(0)
    expect((await box(nodeAt(editorPage, 'data'))).height).toBe(90)
  })
})

test.describe('Opening and closing', () => {
  useNodes([{ binding: 'data', height: 90 }])

  /** Select the node by its left edge, clear of its widgets. */
  async function select(node: Locator, ...modifiers: 'Shift'[]) {
    await node.click({ position: { x: 14, y: 14 }, modifiers })
    await expect(node).toBeSelected()
  }

  test('the arrow opens a selected node and closes it again', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    const arrow = locate.argumentRowsToggle(node)
    await expect(node.getByText('path')).toBeVisible()
    await expect(arrow).toHaveCount(0)
    await select(node)
    await expect(arrow).toHaveCount(1)
    await expect(arrow).toHaveAttribute('aria-expanded', 'false')
    // After the ＋, at the node's end.
    const plus = await boxIn(node, actions.addArgumentButtons(node))
    expect((await boxIn(node, arrow)).x).toBeGreaterThan(plus.x)
    const before = await box(node)

    await arrow.click()
    await expect(locate.argumentRows(node)).toHaveCount(1)
    await expect(arrow).toHaveAttribute('aria-expanded', 'true')
    const open = await box(node)
    expect([open.x, open.y]).toEqual([before.x, before.y])
    const arrowBox = await boxIn(node, arrow)
    expect(arrowBox.y + arrowBox.height).toBeLessThanOrEqual(32)
    expect(arrowBox.x + arrowBox.width).toBeGreaterThan(open.width - 12)
    // Open, it shows on a node that is not selected too.
    await actions.clickAtBackground(page)
    await expect(node).not.toBeSelected()
    await expect(arrow).toHaveCount(1)
    await arrow.click()
    await expect(locate.argumentRows(node)).toHaveCount(0)
    await expect.poll(async () => (await box(node)).height).toBe(32)
  })

  test('an open node is still open when the session is replaced', async ({
    page,
    editorPage,
    localApi,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'data')
    await select(node)
    await locate.argumentRowsToggle(node).click()
    await expect(locate.argumentRows(node)).toHaveCount(3)
    localApi.replaceServerSession()
    const toast = page.getByTestId('toast-host').getByText(TEXT.projectConnectionRestarted)
    await expect(toast).toBeVisible()
    await expect(locate.argumentRows(nodeAt(editorPage, 'data'))).toHaveCount(3)
    await expect(locate.argumentRows(page.locator('body'))).toHaveCount(3)
  })

  test('the arrow works from the keyboard, and keeps the focus', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    await select(node)
    const arrow = locate.argumentRowsToggle(node)
    await arrow.focus()
    await page.keyboard.press('Enter')
    await expect(locate.argumentRows(node)).toHaveCount(1)
    await expect(locate.componentBrowser(page)).toHaveCount(0)
    await expect(arrow).toBeFocused()
    await page.keyboard.press('Space')
    await expect(locate.argumentRows(node)).toHaveCount(0)
    await expect(node.locator('.GraphVisualization')).toHaveCount(0)
  })

  test('the shortcut as a UK keyboard sends it on Windows: AltGr with a character', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    await select(node)
    const press = (target: Locator) =>
      target.evaluate((element) => {
        const init = { key: 'é', code: 'KeyE', modifierAltGraph: true, bubbles: true }
        const event = new KeyboardEvent('keydown', { ...init, cancelable: true, composed: true })
        element.dispatchEvent(event)
        return event.defaultPrevented
      })
    expect(await press(page.locator('body'))).toBe(true)
    await expect(locate.argumentRows(node)).toHaveCount(1)
    // A text field keeps its character.
    expect(await press(node.getByTestId('widget-text-content').first())).toBe(false)
    await expect(locate.argumentRows(node)).toHaveCount(1)
  })

  test('clicked, the arrow does not take the keys of the graph', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    await select(node)
    await locate.argumentRowsToggle(node).click()
    await expect(locate.argumentRows(node)).toHaveCount(1)
    await page.keyboard.press('Space')
    await expect(node.locator('.GraphVisualization')).toHaveCount(1)
    await expect(locate.argumentRows(node)).toHaveCount(1)
  })

  test('closed from the keyboard, a node that is not selected keeps the focus', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'short')
    await select(node)
    const arrow = locate.argumentRowsToggle(node)
    await arrow.click()
    await actions.clickAtBackground(page)
    await expect(node).not.toBeSelected()
    await arrow.focus()
    await page.keyboard.press('Enter')
    await expect(locate.argumentRows(node)).toHaveCount(0)
    await expect(arrow).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(locate.argumentRows(node)).toHaveCount(1)
    // Left alone, a closed node that is not selected shows none.
    await page.keyboard.press('Enter')
    await expect(locate.argumentRows(node)).toHaveCount(0)
    await actions.clickAtBackground(page)
    await expect(arrow).toHaveCount(0)
  })

  test('something else written in an open node lets the nodes below it back', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'data')
    await select(node)
    await locate.argumentRowsToggle(node).click()
    await expect(locate.argumentRows(node)).toHaveCount(3)
    await expect.poll(async () => (await box(node)).height).toBe(120)
    await locate.graphNodeIcon(node as locate.Node).click({ modifiers: ['ControlOrMeta'] })
    await expect(locate.componentBrowserInput(page)).toBeFocused()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('42')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(locate.componentBrowser(page)).toHaveCount(0)
    // It is as any other node: its saved height is its own again.
    await expect.poll(async () => (await box(node)).height).toBe(90)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(locate.argumentRows(node)).toHaveCount(3)
    await expect.poll(async () => (await box(node)).height).toBe(120)
  })

  test('the menu opens and closes the node, which gets its saved height back', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'data')
    const choose = async () => {
      await locate.componentMenu(node).getByRole('button', { name: 'More' }).click()
      await locate
        .componentMenuMoreEntries(page)
        .getByRole('button', { name: 'Arguments in rows' })
        .click()
    }
    await select(node)
    await choose()
    await expect(locate.argumentRows(node)).toHaveCount(3)
    await expect.poll(async () => (await box(node)).height).toBe(120)
    await choose()
    await expect(locate.argumentRows(node)).toHaveCount(0)
    await expect.poll(async () => (await box(node)).height).toBe(90)
  })

  test('the shortcut opens the selected nodes that can, then closes them; one undo each', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const [data, short, below] = ['data', 'short', 'below'].map((name) => nodeAt(editorPage, name))
    const rows = async () => [
      await locate.argumentRows(data!).count(),
      await locate.argumentRows(short!).count(),
      await locate.argumentRows(below!).count(),
    ]
    await select(data!)
    await select(short!, 'Shift')
    await select(below!, 'Shift')
    await page.keyboard.press('ControlOrMeta+Alt+E')
    await expect.poll(rows).toEqual([3, 1, 0])
    await page.keyboard.press('ControlOrMeta+Alt+E')
    await expect.poll(rows).toEqual([0, 0, 0])
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(rows).toEqual([3, 1, 0])
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(rows).toEqual([0, 0, 0])
  })
})

test.describe('Opening a nested call', () => {
  useNodes([
    { binding: 'nested', argumentRows: true },
    { binding: 'chained', argumentRows: true },
  ])

  test('by its own arrow; closed and opened, the node remembers it', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'nested')
    const names = locate.argumentRows(node).getByTestId('argument-row-name')
    const path = locate.argumentRow(node, 'path')
    await expect(names).toHaveText(['path', 'on_problems'])
    // The node's own arrow, then the nested call's, whose node is not selected.
    await expect(locate.argumentRowsToggle(node)).toHaveCount(2)
    await locate.argumentRowsToggle(path).click()
    await expect(names).toHaveText(['path', 'paths', 'format', 'on_problems'])
    // Its line holds its name alone, and is where it was.
    expect(Math.round((await boxIn(node, path)).y)).toBe(32)
    await locate.argumentRowsToggle(node).first().click()
    await expect(names).toHaveCount(0)
    await node.click({ position: { x: 14, y: 14 } })
    // Closed, a nested call has no arrow of its own.
    await expect(locate.argumentRowsToggle(node)).toHaveCount(1)
    await locate.argumentRowsToggle(node).click()
    await expect(names).toHaveText(['path', 'paths', 'format', 'on_problems'])
    await locate.argumentRowsToggle(path).click()
    await expect(names).toHaveText(['path', 'on_problems'])
  })

  test('the arrows are reached with Tab, and axe finds nothing a closed node does not have', async ({
    page,
    editorPage,
  }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'nested')
    const selector = `[data-node-id="${await node.getAttribute('data-node-id')}"]`
    const path = locate.argumentRow(node, 'path')
    const own = locate.argumentRowsToggle(node).first()
    const nested = locate.argumentRowsToggle(path)
    await nested.click()
    await expect(locate.argumentRows(node)).toHaveCount(4)
    await own.focus()
    for (let i = 0; i < 12 && !(await locate.containsFocus(nested)); i++)
      await page.keyboard.press('Tab')
    await expect(nested).toBeFocused()

    const open = await axeRules(page, selector)
    await own.click()
    await expect(locate.argumentRows(node)).toHaveCount(0)
    const closed = await axeRules(page, selector)
    expect(open.filter((rule) => !closed.includes(rule))).toEqual([])
  })

  test('a call in an operator chain has no arrow', async ({ page, editorPage }) => {
    await answerCalls(page)
    const node = nodeAt(editorPage, 'chained')
    await expect(node.getByText('read_many')).toHaveCount(1)
    await expect(locate.argumentRowsToggle(node)).toHaveCount(1)
  })
})

test.describe('Dragging a value out of a row', () => {
  const ALL = ['path', 'format', 'on_problems']
  useNodes([
    { binding: 'nested', argumentRows: true },
    { binding: 'data', argumentRows: true },
  ])

  for (const { what, binding, from, expression } of [
    {
      what: 'a nested call, by its text',
      binding: 'nested',
      from: 'read_many',
      expression: 'read_many',
    },
    {
      what: 'a value, by its argument’s name',
      binding: 'data',
      from: 'path',
      expression: 'a.csv',
    },
  ])
    test(`${what}: it is a node of its own, connected to the row`, async ({ page, editorPage }) => {
      await answerCalls(page)
      const node = nodeAt(editorPage, binding)
      const names = locate.argumentRows(node).getByTestId('argument-row-name')
      await expect(names).toHaveText(binding === 'data' ? ALL : ['path', 'on_problems'])
      await settled(node)
      const before = await names.allTextContents()
      const { x, y } = await box(node.getByText(from, { exact: true }))
      await page.mouse.move(x + 4, y + 8)
      await page.mouse.down()
      await page.mouse.move(x + 60, y + 60, { steps: 5 })
      await page.mouse.move(x + 100, y + 220, { steps: 5 })
      await page.mouse.up()
      await expect(locate.graphNode(page)).toHaveCount(6)
      await expect(locate.graphNode(page).last()).toContainText(expression)
      await expect(names).toHaveText(before)
      await expect(node.getByTestId('row-input-arrow')).toHaveCount(1)
      await page.keyboard.press('ControlOrMeta+Z')
      await expect(locate.graphNode(page)).toHaveCount(5)
      await expect(node.getByTestId('row-input-arrow')).toHaveCount(0)
    })
})

test.describe('Edges into rows', () => {
  const EDGES_MAIN = `from Standard.Base import all

main =
    a = 1
    b = 2
    c = 3
    d = 4
    target = Data.read_many a format=b return=c on_problems=d
    listed = Data.read [a, b]
    held = Data.read (Data.read_many a format=b)
    closed = Data.read_many a format=b
    free = Data.read_many 'x' format=Auto_Detect
`
  const AT: Record<string, { x: number; y: number }> = {
    // Right of the target, above it, left of it and below it. Both `a` and `b` are right of the
    // lanes of `listed` and `held`.
    a: { x: 700, y: 0 },
    b: { x: 180, y: 0 },
    c: { x: -300, y: 0 },
    d: { x: 700, y: 560 },
    target: { x: 200, y: 200 },
    listed: { x: -300, y: 300 },
    held: { x: -300, y: 450 },
    closed: { x: 200, y: 700 },
    free: { x: 200, y: 900 },
  }
  const OPEN = ['target', 'listed', 'held', 'free']
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(EDGES_MAIN)
        setMockNodeStates([
          // The editor fixture waits for the first node to be at x = -16.
          ...Object.entries(AT).map(([binding, { x, y }]) => ({
            binding,
            position: { x: x - 716, y },
            argumentRows: OPEN.includes(binding),
          })),
        ])
      },
    },
  })

  async function answer(page: Page) {
    const all = { methodPointer: READ_MANY, notAppliedArguments: [] }
    await mockMethodCallInfo(page, 'target', all)
    await mockMethodCallInfo(page, 'listed', { methodPointer: READ, notAppliedArguments: [1, 2] })
    await mockMethodCallInfo(page, 'held', { methodPointer: READ, notAppliedArguments: [1, 2] })
    await mockMethodCallInfo(
      page,
      { binding: 'held', expr: 'Data.read_many a format=b' },
      { methodPointer: READ_MANY, notAppliedArguments: [2, 3] },
    )
    await mockMethodCallInfo(page, 'closed', { ...all, notAppliedArguments: [2, 3] })
    await mockMethodCallInfo(page, 'free', { ...all, notAppliedArguments: [2, 3] })
  }

  interface Point {
    x: number
    y: number
  }
  /** Points along the edges from the node `from` into `node`, from each source, on the screen. */
  async function pathsInto(page: Page, node: Locator, from?: string): Promise<Point[][]> {
    const target = await node.getAttribute('data-node-id')
    const source =
      from != null ?
        await locate.graphNodeByBinding(page, from).getAttribute('data-node-id')
      : undefined
    const filter = source != null ? `[data-source-node-id="${source}"]` : ''
    return page
      .locator(`.GraphEdge[data-target-node-id="${target}"]${filter} path.io`)
      .evaluateAll((paths) =>
        (paths as SVGPathElement[]).map((path) => {
          const length = path.getTotalLength()
          const toScreen = path.getScreenCTM()!
          return Array.from({ length: 201 }, (_, i) => {
            const { x, y } = path.getPointAtLength((length * i) / 200).matrixTransform(toScreen)
            return { x, y }
          })
        }),
      )
  }
  const end = (path: Point[]) => path.at(-1)!
  /** Where the path runs down (or up) beside the node before it goes into the row. */
  const lane = (path: Point[]) => {
    const { x, y } = end(path)
    return Math.min(...path.filter((p) => p.x < x && Math.abs(p.y - y) > 14).map((p) => p.x))
  }

  /** Every edge into `node` ends on its left border at the middle of its row's first line. */
  async function expectEndsOnRows(page: Page, node: Locator, bySource: Record<string, string>) {
    for (const [from, name] of Object.entries(bySource)) {
      await expect
        .poll(async () => {
          // All read anew each time: the view may still be panning.
          const scale = await sceneScale(node)
          const row = await box(locate.argumentRow(node, name))
          const { x } = await box(node)
          const [path] = await pathsInto(page, node, from)
          if (!path) return [NaN, NaN]
          return [Math.abs(end(path).x - x), Math.abs(end(path).y - (row.y + 12 * scale))]
        })
        .toEqual([expect.closeTo(0, 0), expect.closeTo(0, 0)])
    }
  }
  const TARGET_ROWS = { a: 'paths', b: 'format', c: 'return', d: 'on_problems' }

  test('end at their rows, from the left, each in its own lane', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'target')
    await expect(locate.argumentRows(node)).toHaveCount(4)
    await expectEndsOnRows(page, node, TARGET_ROWS)
    await expect(node.getByTestId('row-input-arrow')).toHaveCount(4)
    const { x } = await box(node)
    const [a, b, c, d] = await Promise.all(
      ['a', 'b', 'c', 'd'].map(async (from) => (await pathsInto(page, node, from))[0]!),
    )
    // The highest row is nearest the node, and each next one 14 px further out.
    expect(x - lane(a!)).toBeCloseTo(20, 0)
    expect(x - lane(b!)).toBeCloseTo(34, 0)
    expect(x - lane(d!)).toBeCloseTo(62, 0)
    // From a source left of the lanes: straight down from it, one turn.
    expect(lane(c!)).toBeLessThan(x - 200)
    const down = c!.filter((p) => p.x < lane(c!) + 1)
    expect(down.length).toBeGreaterThan(20)
  })

  test('two ports on one line, and the items of a closed list, share the line’s edge end', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    for (const [name, row] of [
      ['held', 'path'],
      ['listed', 'path'],
    ] as const) {
      const node = nodeAt(editorPage, name)
      await expect(locate.argumentRows(node)).toHaveCount(1)
      // The list opened with its node.
      if (name === 'listed') await node.getByTestId('toggle-list').click()
      await expect(node.getByTestId('list-row')).toHaveCount(0)
      await expectEndsOnRows(page, node, { a: row, b: row })
      const paths = await pathsInto(page, node)
      expect(paths).toHaveLength(2)
      expectAligned(paths.map(lane))
      await expect(node.getByTestId('row-input-arrow')).toHaveCount(1)
    }
  })

  test('a closed node keeps its edges from above', async ({ page, editorPage }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'closed')
    await expect.poll(async () => (await pathsInto(page, node)).length).toBe(2)
    await expect(node.getByTestId('row-input-arrow')).toHaveCount(0)
    const top = (await box(node)).y
    for (const path of await pathsInto(page, node)) {
      expect(end(path).y).toBeLessThan(top)
      expect(end(path).x).toBeGreaterThan((await box(node)).x + 10)
    }
  })

  test('the ends stay on the rows at another zoom, and when a line above grows', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'target')
    await expect(locate.argumentRows(node)).toHaveCount(4)
    await locate.graphEditor(page).hover({ position: { x: 500, y: 60 } })
    await page.keyboard.down('ControlOrMeta')
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 100)
    await page.keyboard.up('ControlOrMeta')
    await expect.poll(() => sceneScale(node)).toBeLessThan(0.9)
    await settled(node)
    await expectEndsOnRows(page, node, TARGET_ROWS)

    // The nested call of `held` is put in rows: the line of its second argument is a new one.
    const held = nodeAt(editorPage, 'held')
    await locate.argumentRowsToggle(locate.argumentRow(held, 'path')).click()
    await expect(locate.argumentRows(held)).toHaveCount(3)
    await expectEndsOnRows(page, held, { a: 'paths', b: 'format' })
    await locate.argumentRowsToggle(held).first().click()
    await expect(held.getByTestId('row-input-arrow')).toHaveCount(0)
  })

  for (const where of ['near its end', 'on the arrow in the node'] as const) {
    test(`a press ${where} disconnects the edge`, async ({ page, editorPage }) => {
      await answer(page)
      const node = nodeAt(editorPage, 'target')
      await expectEndsOnRows(page, node, TARGET_ROWS)
      const { x, y } = end((await pathsInto(page, node, 'b'))[0]!)
      if (where === 'near its end') await page.mouse.click(x - 5, y)
      else await page.mouse.click(x + 12, y)
      await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
      // Cancelled, it is where it was.
      await expectEndsOnRows(page, node, TARGET_ROWS)
    })
  }

  test('a selected node’s name and menu are at its first line, clear of every edge end', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'target')
    await expectEndsOnRows(page, node, TARGET_ROWS)
    await node.click({ position: { x: 14, y: 14 } })
    await expect(node).toBeSelected()
    const menu = locate.componentMenu(node)
    await expect(menu).toBeVisible()
    await settled(node)
    const name = await boxIn(node, node.locator('.binding'))
    expect(name.y + name.height / 2).toBeCloseTo(16, 0)
    // As far down as on a node of one line.
    const more = await boxIn(node, menu.getByRole('button', { name: 'More' }))
    expect(more.y + more.height / 2).toBeCloseTo(16, 0)
    // The name stands clear of the menu.
    expect(name.x + name.width).toBeLessThanOrEqual(more.x)

    const { x } = await box(node)
    const target = await node.getAttribute('data-node-id')
    for (const row of Object.values(TARGET_ROWS)) {
      const { y } = await box(locate.argumentRow(node, row))
      const at = (dx: number) =>
        page.evaluate(
          ({ x, y, target }) => {
            const found = document.elementFromPoint(x, y)
            if (found?.closest('.ComponentMenu')) return 'menu'
            if (found?.closest('[data-testid="row-input-arrow"]')) return 'arrow'
            const edge = found?.closest('.GraphEdge')
            return edge?.getAttribute('data-target-node-id') === target ? 'edge' : 'other'
          },
          { x: x + dx, y: y + 12, target },
        )
      expect(await at(12), `the arrow of ${row}`).toBe('arrow')
      expect(await at(-4), `the edge into ${row}`).not.toBe('menu')
    }
    // The end of the highest is the edge's own, and a press there is on it.
    const highest = await box(locate.argumentRow(node, 'paths'))
    await page.mouse.click(x - 4, highest.y + 12)
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
    await page.keyboard.press('Escape')
  })

  test('an open node edited in the component browser: cancelled, committed and undone', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'target')
    await expectEndsOnRows(page, node, TARGET_ROWS)
    // In the scene: the browser pans the view to fit.
    const places = () =>
      Promise.all(
        ['target', 'closed'].map((name) =>
          nodeAt(editorPage, name).evaluate((el) => {
            const { transform, height } = getComputedStyle(el)
            return { transform, height }
          }),
        ),
      )
    const before = await places()
    const edit = async () => {
      await locate.graphNodeIcon(node as locate.Node).click({ modifiers: ['ControlOrMeta'] })
      await expect(locate.componentBrowser(page)).toBeVisible()
      await expect(locate.componentBrowserInput(page)).toBeFocused()
    }

    await edit()
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toHaveCount(0)
    await expect(locate.argumentRows(node)).toHaveCount(4)
    await expectEndsOnRows(page, node, TARGET_ROWS)
    expect(await places()).toEqual(before)

    // The last argument is taken away: its line goes, and its edge.
    await edit()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('Data.read_many a format=b return=c')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(locate.componentBrowser(page)).toHaveCount(0)
    await expect(locate.argumentRows(node)).toHaveCount(3)
    await expect(node.getByTestId('row-input-arrow')).toHaveCount(3)
    await expectEndsOnRows(page, node, { a: 'paths', b: 'format', c: 'return' })

    await page.keyboard.press('ControlOrMeta+Z')
    await expect(locate.argumentRows(node)).toHaveCount(4)
    await expectEndsOnRows(page, node, TARGET_ROWS)
    await page.keyboard.press('Escape')
    await expect.poll(places).toEqual(before)
  })

  test('an edge dragged over a row is drawn as it is once dropped there', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const node = nodeAt(editorPage, 'free')
    await expect(locate.argumentRows(node)).toHaveCount(2)
    await expect(node.getByTestId('row-input-arrow')).toHaveCount(0)
    const port = await locate.outputPortCoordinates(page, nodeAt(editorPage, 'd') as locate.Node)
    await page.mouse.click(port.x, port.y)
    const row = locate.argumentRow(node, 'format')
    const { x, y, width } = await box(locate.argumentRowValue(row))
    await page.mouse.move(x + width / 2, y + 12)
    const dragged = page.getByTestId('mouse-edited-edge')
    const pathOf = (edge: Locator) => edge.locator('path.visible').first().getAttribute('d')
    await expect(node.getByTestId('row-input-arrow')).toHaveCount(1)
    await expect
      .poll(() => dragged.getAttribute('data-target-node-id'))
      .toBe(await node.getAttribute('data-node-id'))
    const before = await pathOf(dragged)
    await page.mouse.click(x + width / 2, y + 12)
    await expect(dragged).toHaveCount(0)
    const target = await node.getAttribute('data-node-id')
    const connected = page.locator(`.GraphEdge[data-target-node-id="${target}"]`)
    await expect(connected).toHaveCount(1)
    await expect.poll(() => pathOf(connected)).toBe(before)
    await expectEndsOnRows(page, node, { d: 'format' })
  })
})

test.describe('With a function frame', () => {
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(`from Standard.Base import all

main =
    prices = [12.5, 8, 20]
    other = 5
    result = prices.map item->
        gross = Data.read_many item format=other
        gross
`)
        setMockOpenFrames([{ binding: 'result', call: 1 }])
        setMockNodeStates([
          { binding: 'prices', position: { x: -16, y: 0 } },
          { binding: 'other', position: { x: 500, y: 0 } },
          { binding: 'result', position: { x: -16, y: 100 }, argumentRows: true },
          // As far left as a line of a frame is saved.
          { binding: 'gross', position: { x: 2, y: 80, inFrame: true }, argumentRows: true },
        ])
      },
    },
  })

  test('a node with its frame open is on one line, and its rows come back', async ({
    page,
    editorPage,
  }) => {
    const host = nodeAt(editorPage, 'result')
    await expect(locate.functionFrame(page)).toHaveCount(1)
    await expect(locate.argumentRows(host)).toHaveCount(0)
    await expect(locate.argumentRowsToggle(host)).toHaveCount(0)
    expect(Math.round((await boxIn(host, host.locator('.nodeBackground'))).height)).toBe(32)
    // Nor by the shortcut, or with the arrow of a selected node.
    await host.click({ position: { x: 14, y: 14 } })
    await expect(host).toBeSelected()
    await page.keyboard.press('ControlOrMeta+Alt+E')
    await expect(locate.argumentRowsToggle(host)).toHaveCount(0)

    await locate.frameToggle(host).click()
    await expect(locate.functionFrame(page)).toHaveCount(0)
    await expect(locate.argumentRows(host)).toHaveCount(1)
    await expect(locate.argumentRowsToggle(host)).toHaveCount(1)
    // The function's own arrow stays on its row.
    await expect(locate.frameToggle(locate.argumentRows(host))).toHaveCount(1)
    await locate.frameToggle(host).click()
    await expect(locate.functionFrame(page)).toHaveCount(1)
    await expect(locate.argumentRows(host)).toHaveCount(0)
  })

  test('edges into a body node’s rows arrive from the left, inside the frame', async ({
    page,
    editorPage,
  }) => {
    await editorPage
    const node = nodeAt(editorPage, 'gross')
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'Data.read_many item format=other' },
        update: { methodCall: { methodPointer: READ_MANY, notAppliedArguments: [2, 3] } },
      },
    ])
    await expect(locate.argumentRows(node)).toHaveCount(2)
    const frame = await box(locate.functionFrame(page))
    // Two lanes, 20 and 14 px, and their margin: the node is drawn that far in.
    await expect.poll(async () => (await box(node)).x - frame.x).toBe(40)
    const target = await node.getAttribute('data-node-id')
    const paths = page.locator(`.GraphEdge[data-target-node-id="${target}"] path.io`)
    await expect(paths).toHaveCount(2)
    const leftmost = await paths.evaluateAll((elements) =>
      (elements as SVGPathElement[]).map((path) => {
        const toScreen = path.getScreenCTM()!
        const length = path.getTotalLength()
        const points = Array.from({ length: 101 }, (_, i) =>
          path.getPointAtLength((length * i) / 100).matrixTransform(toScreen),
        )
        const last = points.at(-1)!
        return { left: Math.min(...points.map((p) => p.x)), x: last.x, y: last.y }
      }),
    )
    const nodeBox = await box(node)
    expect(leftmost.map(({ x }) => Math.round(x - nodeBox.x))).toEqual([0, 0])
    const rows = await Promise.all(
      ['paths', 'format'].map(async (name) => (await box(locate.argumentRow(node, name))).y + 12),
    )
    expect(leftmost.map(({ y }) => Math.round(y)).sort()).toEqual(rows.map(Math.round).sort())
    for (const { left } of leftmost) expect(left).toBeGreaterThan(frame.x)
  })
})

test.describe('Making room', () => {
  const ROOM_MAIN = `from Standard.Base import all

other =
    inside = 7
    inside

main =
    data = Data.read 'a.csv' format=Auto_Detect on_problems=Report_Warning
    under = 1
    nested = Data.read (${NESTED_CALL}) on_problems=Report_Warning
    below = 2
    aside = other
`
  /** Nothing overlaps but `aside`, which the user put where the open node's rows are. */
  const ROOM_AT: Record<string, { x: number; y: number }> = {
    data: { x: -16, y: 0 },
    under: { x: 0, y: 70 },
    nested: { x: -16, y: 400 },
    below: { x: 0, y: 545 },
    aside: { x: 200, y: 460 },
  }
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(ROOM_MAIN)
        setMockNodeStates(
          Object.entries(ROOM_AT).map(([binding, position]) => ({
            binding,
            position,
            argumentRows: binding === 'nested',
          })),
        )
      },
    },
  })

  async function answer(page: Page) {
    await mockMethodCallInfo(page, 'data', { methodPointer: READ, notAppliedArguments: [] })
    await mockMethodCallInfo(page, 'nested', { methodPointer: READ, notAppliedArguments: [1] })
    await mockMethodCallInfo(
      page,
      { binding: 'nested', expr: NESTED_CALL },
      { methodPointer: READ_MANY, notAppliedArguments: [2, 3] },
    )
  }
  /** Where the nodes are in the scene. */
  const places = async (editorPage: EditorPageActions) =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(ROOM_AT).map(async (name) => {
          const at = await nodeAt(editorPage, name).evaluate((el) => {
            const { e, f } = new DOMMatrix(getComputedStyle(el).transform)
            return { x: Math.round(e), y: Math.round(f) }
          })
          return [name, at] as const
        }),
      ),
    )
  const undo = (page: Page) => page.keyboard.press('ControlOrMeta+Z')

  test('an open project moves nothing; opening and closing push and let back, in one undo step each', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    await expect(locate.argumentRows(nodeAt(editorPage, 'nested'))).toHaveCount(2)
    await settled(nodeAt(editorPage, 'nested'))
    expect(await places(editorPage)).toEqual(ROOM_AT)

    const data = nodeAt(editorPage, 'data')
    await data.click({ position: { x: 14, y: 14 } })
    await locate.argumentRowsToggle(data).click()
    await expect(locate.argumentRows(data)).toHaveCount(3)
    // The node is 120 px high, and keeps the gap of 32 px at most that `under` had to it.
    await expect.poll(async () => (await places(editorPage))['under']).toEqual({ x: 0, y: 152 })
    expect(await places(editorPage)).toEqual({ ...ROOM_AT, under: { x: 0, y: 152 } })
    await locate.argumentRowsToggle(data).click()
    await expect.poll(() => places(editorPage)).toEqual(ROOM_AT)

    await undo(page)
    await expect(locate.argumentRows(data)).toHaveCount(3)
    await expect.poll(async () => (await places(editorPage))['under']).toEqual({ x: 0, y: 152 })
    await undo(page)
    await expect(locate.argumentRows(data)).toHaveCount(0)
    await expect.poll(() => places(editorPage)).toEqual(ROOM_AT)
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect(locate.argumentRows(data)).toHaveCount(3)
    await expect.poll(async () => (await places(editorPage))['under']).toEqual({ x: 0, y: 152 })
  })

  test('a nested call makes room too, and leaves alone what was put on the node', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const nested = nodeAt(editorPage, 'nested')
    await expect(locate.argumentRows(nested)).toHaveCount(2)
    await locate.argumentRowsToggle(locate.argumentRow(nested, 'path')).click()
    await expect(locate.argumentRows(nested)).toHaveCount(4)
    // Three lines more (84 px): 400 + 120 + 84, and the gap of 25 px that `below` had.
    await expect.poll(async () => (await places(editorPage))['below']!.y).toBe(629)
    expect((await places(editorPage))['aside']).toEqual(ROOM_AT['aside'])
    await undo(page)
    await expect(locate.argumentRows(nested)).toHaveCount(2)
    await expect.poll(() => places(editorPage)).toEqual(ROOM_AT)
  })

  test('at another zoom the room is the same, and an open node is dragged with the pointer', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const data = nodeAt(editorPage, 'data')
    await locate.graphEditor(page).hover({ position: { x: 600, y: 60 } })
    await page.keyboard.down('ControlOrMeta')
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 100)
    await page.keyboard.up('ControlOrMeta')
    await expect.poll(() => sceneScale(data)).toBeLessThan(0.9)
    await settled(data)
    const scale = await sceneScale(data)
    await data.click({ position: { x: 14 * scale, y: 14 * scale } })
    await locate.argumentRowsToggle(data).click()
    await expect(locate.argumentRows(data)).toHaveCount(3)
    await expect.poll(async () => (await places(editorPage))['under']!.y).toBe(152)

    const start = await box(data)
    const [x, y] = [start.x + 14 * scale, start.y + 14 * scale]
    await page.mouse.move(x, y)
    await page.mouse.down()
    // Up and to the right, away from every line it could snap to.
    await page.mouse.move(x + 60, y - 70, { steps: 6 })
    await page.mouse.move(x + 211, y - 137, { steps: 6 })
    await expect.poll(async () => Math.abs((await box(data)).x - start.x - 211)).toBeLessThan(17)
    await page.mouse.up()
    await expect.poll(async () => Math.abs((await box(data)).y - start.y + 137)).toBeLessThan(17)
    // Moved by hand, it lets go of what it pushed.
    await expect.poll(async () => (await places(editorPage))['under']).toEqual(ROOM_AT['under'])
    await undo(page)
    await expect.poll(async () => (await places(editorPage))['under']!.y).toBe(152)
    expect((await places(editorPage))['data']).toEqual(ROOM_AT['data'])
  })

  test('deleted in the code editor and back by undo, an open node makes room again', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const data = nodeAt(editorPage, 'data')
    await data.click({ position: { x: 14, y: 14 } })
    await locate.argumentRowsToggle(data).click()
    await expect.poll(async () => (await places(editorPage))['under']!.y).toBeGreaterThan(120)
    await settled(data)
    const pushed = await places(editorPage)
    await actions.clickAtBackground(page)
    await page.keyboard.press('ControlOrMeta+`')
    const line = page.locator('.CodeEditor .cm-line', { hasText: 'data = Data.read' })
    await line.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await page.keyboard.press('Delete')
    await expect(line).toHaveCount(0)
    await expect(data).toHaveCount(0)
    await expect
      .poll(() => nodeAt(editorPage, 'under').evaluate((el) => getComputedStyle(el).transform))
      .toBe(`matrix(1, 0, 0, 1, ${ROOM_AT['under']!.x}, ${ROOM_AT['under']!.y})`)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(data).toHaveCount(1)
    await answer(page)
    await expect(locate.argumentRows(data)).toHaveCount(3)
    await expect.poll(() => places(editorPage)).toEqual(pushed)
  })

  test('after a visit to a function, the nodes are where the user put them', async ({
    page,
    editorPage,
  }) => {
    await answer(page)
    const [data, under] = [nodeAt(editorPage, 'data'), nodeAt(editorPage, 'under')]
    await data.click({ position: { x: 14, y: 14 } })
    await locate.argumentRowsToggle(data).click()
    await expect.poll(async () => (await places(editorPage))['under']!.y).toBeGreaterThan(120)
    await settled(data)
    // Put closer than the gap it is pushed to, over the end of the rows.
    const at = await box(under)
    await page.mouse.move(at.x + 14, at.y + 14)
    await page.mouse.down()
    await page.mouse.move(at.x + 14, at.y - 12, { steps: 4 })
    await page.mouse.move(at.x + 14, at.y - 26, { steps: 4 })
    await page.mouse.up()
    await settled(under)
    const placed = await places(editorPage)
    expect(placed['under']!.y).toBeLessThan(135)
    await editorPage.mockUserDefinedFunctionInfo('aside', 'other').enterNode('aside')
    await expect(nodeAt(editorPage, 'inside')).toHaveCount(1)
    await editorPage.exitFunction()
    await answer(page)
    await expect(locate.argumentRows(data)).toHaveCount(3)
    await settled(data)
    await page.waitForTimeout(800)
    expect(await places(editorPage)).toEqual(placed)
  })

  test('selecting a node moves no neighbour', async ({ page, editorPage }) => {
    await answer(page)
    const nested = nodeAt(editorPage, 'nested')
    await expect(locate.argumentRows(nested)).toHaveCount(2)
    // The marks of the nested call's two queries, which the mock never answers, make it wider too.
    await expect(nested.getByTestId('widget-query-note-loading')).toHaveCount(2)
    await settled(nested)
    const width = (await box(nested)).width
    await nested.click({ position: { x: 14, y: 14 } })
    await expect(nested).toBeSelected()
    // The nested call's ＋ makes the node wider.
    await expect.poll(async () => (await box(nested)).width).toBeGreaterThan(width)
    await actions.clickAtBackground(page)
    await expect.poll(async () => (await box(nested)).width).toBe(width)
    expect(await places(editorPage)).toEqual(ROOM_AT)
  })
})

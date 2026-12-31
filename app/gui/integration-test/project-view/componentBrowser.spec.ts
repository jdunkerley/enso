import * as Ast from '@/util/ast/abstract'
import { expect, test, type Page } from 'integration-test/base'
import { editMockMain, mockModuleUpdateLog, mockSlotLog } from 'integration-test/mock/lsHandler'
import { mockExpressionUpdate } from './expressionUpdates'
import * as locate from './locate'

const ACCEPT_INPUT_SHORTCUT = `ControlOrMeta+Enter`

async function expectAndCancelBrowser(
  page: Page,
  expectedText: string,
  expectedLabel: string | null,
  expectedSelfArgument?: string,
) {
  await test.step(`expectAndCancelBrowser ${expectedText} ${expectedLabel} ${expectedSelfArgument}`, async () => {
    const nodeCount = await locate.graphNode(page).count()
    await expect(locate.componentBrowser(page)).toExist()
    await expect(locate.componentBrowserEntry(page)).toExist()
    await expect(page.locator('[data-transitioning]')).toHaveCount(0)
    if (expectedLabel != null) {
      await expect(page.getByTestId('component-editor-label')).toContainText(expectedLabel)
    } else {
      await expect(page.getByTestId('component-editor-label')).toBeHidden()
    }
    if (expectedSelfArgument != null) {
      await expect(locate.componentBrowser(page)).toHaveAttribute(
        'data-self-argument',
        expectedSelfArgument,
      )
    }
    await expect(locate.componentBrowserInput(page)).toHaveText(expectedText)
    await expect(locate.componentBrowserInput(page)).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(page.locator('[data-transitioning]')).toHaveCount(0)
    await expect(locate.graphNode(page)).toHaveCount(nodeCount)
  })
}

test('Different ways of opening Component Browser', async ({ editorPage, page }) => {
  await editorPage

  // Without source node

  // (+) button
  await locate.addNewNodeButton(page).click()
  await expectAndCancelBrowser(page, '', 'Input')
  // (+) button with selection (ignored)
  await locate.graphNodeByBinding(page, 'selected').click()
  await locate.addNewNodeButton(page).click()
  await expectAndCancelBrowser(page, '', 'Input')
  // Enter key
  await locate.graphEditor(page).click({ position: { x: 100, y: 500 } })
  await locate.graphEditor(page).press('Enter')
  await expectAndCancelBrowser(page, '', 'Input')

  // With source node

  // Enter key
  await mockExpressionUpdate(page, 'selected', {
    type: ['Standard.Table.Table.Table'],
  })
  await locate.graphNodeByBinding(page, 'selected').click()
  await locate.graphEditor(page).press('Enter')
  await expectAndCancelBrowser(page, '', 'Table', 'selected')
  // Click-drag the edge (click, move mouse, click again)
  let outputPort = await locate.outputPortCoordinates(
    page,
    locate.graphNodeByBinding(page, 'selected'),
  )
  await page.mouse.click(outputPort.x, outputPort.y)
  await locate.graphEditor(page).click({ position: { x: 100, y: 500 } })
  await expectAndCancelBrowser(page, '', 'Table', 'selected')

  // Double-clicking port
  // TODO[ao] Without timeout, even the first click would be treated as double due to previous
  // event. Probably we need a better way to simulate double clicks.
  await page.waitForTimeout(600)
  outputPort = await locate.outputPortCoordinates(page, locate.graphNodeByBinding(page, 'selected'))
  await page.mouse.click(outputPort.x, outputPort.y)
  await page.mouse.click(outputPort.x, outputPort.y)
  await expectAndCancelBrowser(page, '', 'Table', 'selected')

  // Dragging out an edge (click and hold, move mouse, release)
  await page.mouse.move(outputPort.x, outputPort.y)
  await page.waitForTimeout(600) // Avoid double clicks, see TODO above.
  await page.mouse.down({ button: 'left' })
  await page.mouse.move(outputPort.x + 300, outputPort.y + 400)
  await page.mouse.up({ button: 'left' })
  await expectAndCancelBrowser(page, '', 'Table', 'selected')
})

/** How far the wheel pans the graph in the test below, in px. */
const PANNED = 240

test('A second press makes a node from the port only on the port, not where the port was before the graph was panned', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'selected')
  const top = async () => (await node.boundingBox())!.y
  const port = await locate.outputPortCoordinates(page, node)
  // The first press starts an edge from the port.
  await page.mouse.click(port.x, port.y)
  await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
  const before = await top()
  await page.mouse.wheel(0, PANNED)
  await expect.poll(async () => Math.abs((await top()) - before)).toBeGreaterThan(PANNED / 2)
  // A press on the same place of the screen: the port is no longer there. It is a drop of the
  // edge on the empty graph, so the node is asked for at the pointer, not below its source.
  await page.mouse.click(port.x, port.y)
  await expect(locate.componentBrowser(page)).toHaveAttribute('data-self-argument', 'selected')
  const browser = (await locate.componentBrowser(page).boundingBox())!
  expect(Math.abs(browser.y - port.y)).toBeLessThan(PANNED / 4)
  /** Where a browser opened by a drop stands from the pointer. */
  const droppedAt = browser.x - port.x
  await page.keyboard.press('Escape')
  await expect(locate.componentBrowser(page)).toBeHidden()

  // Where the browser opened with Enter stands from its source.
  await node.locator('.grab-handle').click()
  await locate.graphEditor(page).press('Enter')
  await expect(locate.componentBrowser(page)).toHaveAttribute('data-self-argument', 'selected')
  const withEnter = (await locate.componentBrowser(page).boundingBox())!
  const sourceThen = (await node.boundingBox())!
  await page.keyboard.press('Escape')
  await expect(locate.componentBrowser(page)).toBeHidden()

  // On the port, where it is now, the second press is one: the node is asked for below its
  // source, as with Enter.
  await page.waitForTimeout(600)
  const again = await locate.outputPortCoordinates(page, node)
  await page.mouse.click(again.x, again.y)
  await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
  const start = await top()
  await page.mouse.wheel(0, -PANNED / 2)
  await expect.poll(async () => Math.abs((await top()) - start)).toBeGreaterThan(PANNED / 4)
  const moved = (await top()) - start
  await page.mouse.click(again.x, again.y + moved)
  await expect(locate.componentBrowser(page)).toHaveAttribute('data-self-argument', 'selected')
  const below = (await locate.componentBrowser(page).boundingBox())!
  const source = (await node.boundingBox())!
  expect(Math.round(below.x - source.x)).toBe(Math.round(withEnter.x - sourceThen.x))
  expect(Math.round(below.y - source.y)).toBe(Math.round(withEnter.y - sourceThen.y))
  // A drop at the pointer would have put it elsewhere.
  expect(Math.abs(below.x - (again.x + droppedAt))).toBeGreaterThan(10)
})

test.describe('Typing straight after opening Component Browser', () => {
  // These deliberately do not wait for the input to be focused: a user typing quickly after
  // opening the browser must not lose the first keys (#139).
  const TYPED = 'read_many'

  async function typeAndCancel(page: Page) {
    const nodeCount = await locate.graphNode(page).count()
    await page.keyboard.type(TYPED)
    await expect(locate.componentBrowserInput(page)).toHaveText(TYPED)
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(locate.graphNode(page)).toHaveCount(nodeCount)
  }

  test('(+) button, then accept', async ({ editorPage, page }) => {
    await editorPage
    const nodeCount = await locate.graphNode(page).count()
    await locate.addNewNodeButton(page).click()
    await page.keyboard.type(TYPED)
    await expect(locate.componentBrowserInput(page)).toHaveText(TYPED)
    await expect(locate.componentBrowserSelectedEntry(page)).toHaveText('Data.read_many')
    await page.keyboard.press('Enter')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
    await expect(locate.graphNode(page).last().locator('.WidgetToken')).toHaveText([
      'Data',
      '.',
      'read_many',
    ])
  })

  test('Enter on the graph', async ({ editorPage, page }) => {
    await editorPage
    await locate.graphEditor(page).click({ position: { x: 100, y: 500 } })
    await locate.graphEditor(page).press('Enter')
    await typeAndCancel(page)
  })

  test('Enter on a selected node', async ({ editorPage, page }) => {
    await editorPage
    await locate.graphNodeByBinding(page, 'selected').click()
    await locate.graphEditor(page).press('Enter')
    await typeAndCancel(page)
  })

  test('Dragging out an edge', async ({ editorPage, page }) => {
    await editorPage
    const outputPort = await locate.outputPortCoordinates(
      page,
      locate.graphNodeByBinding(page, 'selected'),
    )
    await page.mouse.move(outputPort.x, outputPort.y)
    await page.mouse.down({ button: 'left' })
    await page.mouse.move(outputPort.x + 300, outputPort.y + 400)
    await page.mouse.up({ button: 'left' })
    await typeAndCancel(page)
  })

  test('Editing a node', async ({ editorPage, page }) => {
    await editorPage
    const node = locate.graphNodeByBinding(page, 'data')
    await locate.graphNodeIcon(node).click({ modifiers: ['ControlOrMeta'] })
    await page.keyboard.press('End')
    await page.keyboard.type('_many')
    await expect(locate.componentBrowserInput(page)).toHaveText('Data.read_many')
    await page.keyboard.press('Enter')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(node.locator('.WidgetToken')).toHaveText(['Data', '.', 'read_many'])
  })
})

test('Opening Component Browser from output port buttons', async ({ editorPage, page }) => {
  await editorPage

  // Pan the graph up so that every node is guaranteed to be visible.
  await page.mouse.move(100, 100)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(100, -350)
  await page.mouse.up({ button: 'middle' })

  // Small (+) button shown when node is hovered
  const node = locate.graphNodeByBinding(page, 'table')
  await locate.graphNodeIcon(node).hover()
  const createNodeFromPortButton = await locate.createNodeFromPortButton(page, node)
  await expect(createNodeFromPortButton).toBeVisible()
  await createNodeFromPortButton.click({ force: true })
  await expectAndCancelBrowser(page, '', null, 'table')

  // Small (+) button shown when node is selected
  await page.keyboard.press('Escape')
  await node.click()
  await expect(createNodeFromPortButton).toBeVisible()
  await createNodeFromPortButton.click({ force: true })
  await expectAndCancelBrowser(page, '', null, 'table')

  // Small (+) button can be dragged
  const bbox = await createNodeFromPortButton.boundingBox()
  if (!bbox) throw new Error('Bounding box not found')
  await page.mouse.move(bbox.x, bbox.y)
  await page.mouse.down({ button: 'left' })
  await page.mouse.move(bbox.x + 300, bbox.y + 400)
  await page.mouse.up({ button: 'left' })
  await expectAndCancelBrowser(page, '', null, 'table')
})

test('Graph Editor pans to Component Browser', async ({ editorPage, page }) => {
  await editorPage

  // Select node, pan out of view of it, press Enter; should pan to show node and CB
  await locate.graphNodeByBinding(page, 'final').click()
  await page.mouse.move(700, 180)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(700, 1300)
  await page.mouse.up({ button: 'middle' })
  await expect(locate.graphNodeByBinding(page, 'final')).not.toBeInViewport()
  await locate.graphEditor(page).press('Enter')
  await expect(locate.graphNodeByBinding(page, 'final')).toBeInViewport()
  await expectAndCancelBrowser(page, '', null)

  // Dragging out an edge to the bottom of the viewport; when the CB pans into view, some nodes are out of view.
  await page.mouse.move(900, 1100)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(900, 360)
  await page.mouse.up({ button: 'middle' })
  await expect(locate.graphNodeByBinding(page, 'five')).toBeInViewport()
  const outputPort = await locate.outputPortCoordinates(
    page,
    locate.graphNodeByBinding(page, 'final'),
  )
  await page.mouse.click(outputPort.x, outputPort.y)
  await page.mouse.click(800, 1700)
  await expect(locate.graphNodeByBinding(page, 'five')).not.toBeInViewport()
  await expectAndCancelBrowser(page, '', null)
})

test.describe('Accepting suggestion', () => {
  async function checkAcceptSuggestion(
    page: Page,
    acceptSuggestion: () => Promise<void>,
    expected: string[],
  ) {
    await locate.addNewNodeButton(page).click()
    // The browser focuses its input as it opens (#139); checked here so a regression fails clearly.
    await expect(locate.componentBrowserInput(page)).toBeFocused()
    const nodeCount = await locate.graphNode(page).count()
    await acceptSuggestion()
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
    await expect(locate.graphNode(page).last().locator('.WidgetToken')).toHaveText(expected)
    await expect(locate.graphNode(page).last()).toBeSelected()
  }
  test('Accept suggestion by clicking entry', async ({ editorPage, page }) => {
    await editorPage
    await checkAcceptSuggestion(page, () => locate.componentBrowserEntry(page).nth(1).click(), [
      'Data',
      '.',
      'read_many',
    ])
  })
  test('Accept suggestion by clicking highlighted entry', async ({ editorPage, page }) => {
    await editorPage
    await checkAcceptSuggestion(
      page,
      () => locate.componentBrowserSelectedEntry(page).first().click(),
      ['Data', '.', 'read'],
    )
  })
  test('Accept suggestion with Enter', async ({ editorPage, page }) => {
    await editorPage
    await checkAcceptSuggestion(page, () => page.keyboard.press('Enter'), ['Data', '.', 'read'])
  })
})

test('Accepting any written input', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  const nodeCount = await locate.graphNode(page).count()
  await locate.componentBrowserInput(page).fill('re')
  await page.keyboard.press(ACCEPT_INPUT_SHORTCUT)
  await expect(locate.componentBrowser(page)).toBeHidden()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
  await expect(locate.graphNode(page).last().locator('.WidgetToken')).toHaveText('re')
})

test('Filling input with suggestion', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowser(page)).toExist()
  await expect(locate.componentBrowserEntry(page)).toExist()
  await expect(locate.componentBrowserInput(page)).toBeFocused()

  // Applying suggestion
  await page.keyboard.press('Shift+Enter')
  await expect(locate.componentBrowser(page)).toExist()
  await expect(locate.componentBrowserInput(page)).toHaveText('Data.read ')
})

test('Standard.Visualization is not listed', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowser(page)).toExist()
  // `truncate` is in Standard.Visualization, which the IDE uses internally.
  await locate.componentBrowserInput(page).fill('truncate')
  await expect(page.locator('[data-transitioning]')).toHaveCount(0)
  await expect(locate.componentBrowserEntry(page)).toHaveCount(0)
})

test('Filtering list', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await locate.componentBrowserInput(page).fill('re_ma')
  const segments = locate.componentBrowserEntry(page).locator('.component-label-segment')
  await expect(segments).toHaveText(['Data.', 're', 'ad', '_ma', 'ny'])
  const highlighted = locate.componentBrowserEntry(page).locator('.component-label-segment.match')
  await expect(highlighted).toHaveText(['re', '_ma'])
  // Filtered-out group are hidden, and the rest displays number of matched elements.
  await expect(page.locator('.groupEntry')).toHaveText(['all (1)', 'File (1)'])
})

test('Navigating components', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowserSelectedEntry(page)).toExist()
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveText('Data.read')
  await expect(page.locator('.documentationContent > p')).toHaveText([
    'Reads a file into Enso.',
    'Returns: Any',
  ])
  await page.keyboard.press('ArrowDown')
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveText('Data.read_many')
  await expect(page.locator('.documentationContent > p')).toHaveText([
    'Reads a list of files into Enso.',
    'Returns: Any',
  ])
  await page.getByRole('button', { name: 'Show Help' }).click()
  await expect(locate.rightDock(page)).toBeVisible()
})

test('Navigating groups', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowserSelectedEntry(page)).toExist()
  await expect(page.locator('.groupEntry')).toHaveText([
    'suggestions',
    'File',
    'Web',
    'DateTime',
    'Constants',
    'Conversions',
  ])
  await expect(locate.componentBrowserEntry(page)).toHaveText([
    'Data.read',
    'Data.read_many',
    'Data.fetch',
    'Table.input',
    'Data.post',
    'Date_Time.now',
  ])

  // Hover first group
  await page.locator('.groupEntry').nth(1).hover()
  // Wait for view update: "File" group has only two entries
  await expect(locate.componentBrowserEntry(page)).toHaveCount(2)
  await expect(locate.componentBrowserEntryByLabel(page, 'Data.read')).toExist()
  await expect(locate.componentBrowserEntryByLabel(page, 'Date_Time.now')).toHaveCount(0)
  await expect(locate.componentBrowserSelectedEntry(page)).toExist() // component list didn't lose focus.

  // Navigate to second group using arrows.
  await page.keyboard.press('Tab')
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveCount(0)
  await expect(page.locator('.groupEntry.selected')).toHaveText('Web')
  await expect(locate.componentBrowserEntryByLabel(page, 'Data.read')).toHaveCount(0)
  await expect(locate.componentBrowserEntryByLabel(page, 'Data.fetch')).toExist()
  await page.keyboard.press('Tab')
  await expect(locate.componentBrowserSelectedEntry(page)).toExist()
})

test('Editing existing nodes', async ({ editorPage, page }) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'data')
  const ADDED_PATH = '"/home/enso/Input.txt"'

  // Start node editing
  await locate.graphNodeIcon(node).click({ modifiers: ['ControlOrMeta'] })
  await expect(locate.componentBrowser(page)).toBeVisible()
  await expect(page.getByTestId('component-editor-label')).toBeHidden()
  const content = locate.componentBrowserInput(page)
  await expect(content).toHaveText('Data.read')
  await expect(content).toBeFocused()

  // Add argument and accept.
  await page.keyboard.press('End')
  await page.keyboard.type(` ${ADDED_PATH}`)
  await expect(content).toHaveText(`Data.read ${ADDED_PATH}`)
  await page.keyboard.press('Enter')
  await expect(locate.componentBrowser(page)).toBeHidden()
  await expect(node.locator('.WidgetToken')).toHaveText([
    'Data',
    '.',
    'read',
    /["\u{201C}]/u,
    /["\u{201D}]/u,
  ])
  await expect(node.getByTestId('widget-text-content')).toHaveText(ADDED_PATH.replaceAll('"', ''))

  // Edit again, using "edit" button
  await locate.graphNodeIcon(node).click()
  await node.getByTestId('more-button').click()
  await node.getByTestId('action:component.startEditing').click()
  await expect(locate.componentBrowser(page)).toBeVisible()
  await expect(content).toHaveText(`Data.read ${ADDED_PATH}`)
  await expect(content).toBeFocused()
  for (let i = 0; i < ADDED_PATH.length; ++i) await page.keyboard.press('Backspace')
  await expect(content).toHaveText('Data.read ')
  await page.keyboard.press('Enter')
  await expect(locate.componentBrowser(page)).toBeHidden()
  await expect(node.locator('.WidgetToken')).toHaveText(['Data', '.', 'read'])
  await expect(node.locator('.WidgetText')).toBeHidden()
})

// === Evaluations of the preview (#999) ===

/** The code of the one-shot evaluations asked for since `mark`: the engine runs for each. */
const evaluatedSince = (mark: number) =>
  mockSlotLog
    .slice(mark)
    .filter(({ op }) => op === 'attach')
    .flatMap(({ inFrame }) => inFrame ?? [])
/** The same, of the preview only: the code it was asked to show. */
const previewedSince = (mark: number) =>
  evaluatedSince(mark).flatMap((code) => code.split(' <| ')[1] ?? [])
const preview = (page: Page) => page.locator('.visualization-preview')

/** Longer than the preview waits after a key (200 ms), for an evaluation that must not come. */
const settle = (page: Page) => page.waitForTimeout(600)

/** Open the browser on the node `final`, which has a value, and wait for its preview. */
async function editFinal(page: Page) {
  await mockExpressionUpdate(page, 'final', { payload: { type: 'Value' } })
  const mark = mockSlotLog.length
  const node = locate.graphNodeByBinding(page, 'final')
  await locate.graphNodeIcon(node).click({ modifiers: ['ControlOrMeta'] })
  await expect(locate.componentBrowserInput(page)).toHaveText('Main.func1 prod')
  // The mock answers a node's own visualization with `node`, and an evaluation with its code.
  await expect(preview(page)).toContainText('visualizedExpr: "node"')
  return { mark, node }
}

test('Editing a node starts no run until its code is changed', async ({ editorPage, page }) => {
  await editorPage
  const updates = mockModuleUpdateLog.length
  const { mark, node } = await editFinal(page)
  await settle(page)
  // The preview is of the node's own value, which the engine has.
  expect(mockSlotLog.slice(mark).filter(({ op }) => op === 'attach')).toEqual([
    expect.objectContaining({
      node: await node.getAttribute('data-node-id'),
      inFrame: undefined,
    }),
  ])

  await locate.componentBrowserInput(page).fill('Main.func1 prod 1')
  await expect(preview(page)).toContainText('visualizedExpr: "Main.func1 prod 1"')
  await settle(page)
  expect(evaluatedSince(mark)).toHaveLength(1)

  await page.keyboard.press('Enter')
  await expect(locate.componentBrowser(page)).toBeHidden()
  await expect
    .poll(() => mockModuleUpdateLog.slice(updates).filter(({ codeChanged }) => codeChanged))
    .toHaveLength(1)
  expect(evaluatedSince(mark)).toHaveLength(1)
})

test('The preview of changed code follows an edit of what it reads', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { mark } = await editFinal(page)
  await locate.componentBrowserInput(page).fill('Main.func1 prod 1')
  await expect(preview(page)).toContainText('visualizedExpr: "Main.func1 prod 1"')
  await settle(page)
  const before = previewedSince(mark).length
  // Another window changes the node before it.
  editMockMain((module) => {
    const code = module.root()!.code()
    expect(code).toContain('prod = sum * 3')
    module.syncToCode(code.replace('prod = sum * 3', 'prod = sum * 4'))
  })
  await expect.poll(() => previewedSince(mark).length).toBe(before + 1)
  await settle(page)
  expect(previewedSince(mark)).toHaveLength(before + 1)
  // One that changes no code (a node moved) changes no value.
  editMockMain((module) => {
    const nodes = [...module.root()!.children()].filter((child) => child instanceof Ast.FunctionDef)
    module.getVersion(nodes[0]!).mutableNodeMetadata().set('position', { x: 1234, y: 5 })
  })
  await settle(page)
  expect(previewedSince(mark)).toHaveLength(before + 1)
})

test('A node that is computed again while it is edited is not evaluated', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const { mark } = await editFinal(page)
  await mockExpressionUpdate(page, 'final', { payload: { type: 'Pending' } })
  await settle(page)
  expect(evaluatedSince(mark)).toEqual([])
  await expect(preview(page)).toContainText('visualizedExpr: "node"')
  await mockExpressionUpdate(page, 'final', { payload: { type: 'Value' } })
  await settle(page)
  expect(evaluatedSince(mark)).toEqual([])
  // One that failed has no value to show: its code is evaluated, which tells why.
  await mockExpressionUpdate(page, 'final', {
    payload: { type: 'Panic', message: 'Failed', trace: [] },
  })
  await expect.poll(() => previewedSince(mark)).toEqual(['Main.func1 prod'])
})

test('Typing evaluates each previewed code once', async ({ editorPage, page }) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  await locate.componentBrowserInput(page).fill('4')
  const mark = mockSlotLog.length
  await page.keyboard.press('Shift+Enter')
  await expect(preview(page)).toContainText('visualizedExpr: "4"')
  await page.keyboard.type('5678')
  await expect(preview(page)).toContainText('visualizedExpr: "45678"')
  await settle(page)
  const previewed = previewedSince(mark)
  expect(previewed).toContain('4')
  expect(previewed).toContain('45678')
  expect(new Set(previewed).size).toBe(previewed.length)
})

test('Typing the arguments of a picked component does not evaluate the code before them again', async ({
  editorPage,
  page,
}) => {
  await editorPage
  await locate.addNewNodeButton(page).click()
  const content = locate.componentBrowserInput(page)
  await content.fill('Table.ne')
  await expect(locate.componentBrowserSelectedEntry(page)).toHaveText('Table.new')
  const picked = mockSlotLog.length
  await page.keyboard.press('Shift+Enter')
  await expect(content).toHaveText('Table.new ')
  await expect(locate.tableVisualization(page)).toBeVisible()
  await expect.poll(() => previewedSince(picked)).toContain('Table.new')
  // The table asks for its data with another row limit once it has some.
  await settle(page)
  const mark = mockSlotLog.length
  await page.keyboard.type('123456')
  await expect.poll(() => previewedSince(mark).at(-1)).toBe('Table.new 123456')
  await settle(page)
  const previewed = previewedSince(mark)
  expect(previewed).not.toContain('Table.new')
  expect(new Set(previewed).size).toBe(previewed.length)
})

test('Visualization preview: type-based visualization selection', async ({ editorPage, page }) => {
  await editorPage
  const nodeCount = await locate.graphNode(page).count()
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowser(page)).toExist()
  await expect(locate.componentBrowserEntry(page)).toExist()
  const content = locate.componentBrowserInput(page)
  await content.fill('Table.ne')
  await expect(content).toHaveText('Table.ne')
  await page.keyboard.press(`Shift+Enter`)
  await expect(locate.tableVisualization(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(locate.componentBrowser(page)).toBeHidden()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount)
})

test('Visualization preview: user visualization selection', async ({ editorPage, page }) => {
  await editorPage
  const nodeCount = await locate.graphNode(page).count()
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowser(page)).toExist()
  const content = locate.componentBrowserInput(page)
  await content.fill('4')
  await expect(content).toHaveText('4')
  await page.keyboard.press(`Shift+Enter`)
  await expect(locate.jsonVisualization(page)).toBeVisible()
  await expect(locate.jsonVisualization(page)).toContainText('visualizedExpr: "4"')
  await locate.toggleVisualizationSelectorButton(page).click()
  await page
    .getByTestId('visualization-selector-entries')
    .getByRole('button', { name: 'Table' })
    .click()
  await expect(locate.tableVisualization(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(locate.componentBrowser(page)).toBeHidden()
  await expect(locate.graphNode(page)).toHaveCount(nodeCount)
})

// TODO[#10949]: the record button on node is disabled.
test.skip('Component browser handling of overridden record-mode', async ({ editorPage, page }) => {
  await editorPage
  const node = locate.graphNodeByBinding(page, 'data')
  const ADDED_PATH = '"/home/enso/Input.txt"'
  const recordModeToggle = node.getByTestId('toggleRecord')
  const recordModeIndicator = node.getByTestId('recordingOverriddenButton')

  // Enable record mode for the node.
  await locate.graphNodeIcon(node).hover()
  await expect(recordModeToggle).toHaveClass(/toggledOff/)
  await recordModeToggle.click()
  await expect(recordModeToggle).toHaveClass(/toggledOn/)
  await page.keyboard.press('Escape')
  // TODO[ao]: The simple move near top-left corner not always works i.e. not always
  //  `pointerleave` event is emitted. Investigated in https://github.com/enso-org/enso/issues/9478
  //  once fixed, remember to change the second `await page.mouse.move(700, 1200, { steps: 20 })`
  //  line below.
  await page.mouse.move(700, 1200, { steps: 20 })
  await expect(recordModeIndicator).toBeVisible()
  await locate.graphNodeIcon(node).hover()
  await expect(recordModeToggle).toHaveClass(/toggledOn/)
  // Ensure editing in the component browser doesn't display the override expression.
  await locate.graphNodeIcon(node).click({ modifiers: ['ControlOrMeta'] })
  await expect(locate.componentBrowser(page)).toBeVisible()
  const content = locate.componentBrowserInput(page)
  await expect(content).toHaveText('Data.read')
  await expect(content).toBeFocused()
  // Ensure committing an edit doesn't change the override state.
  await page.keyboard.press('End')
  await content.pressSequentially(` ${ADDED_PATH}`)
  await page.keyboard.press('Enter')
  await expect(locate.componentBrowser(page)).toBeHidden()
  // See TODO above.
  await page.mouse.move(700, 1200, { steps: 20 })
  await expect(recordModeIndicator).toBeVisible()
  // Ensure after editing the node, editing still doesn't display the override expression.
  await locate.graphNodeIcon(node).click({ modifiers: ['ControlOrMeta'] })
  await expect(locate.componentBrowser(page)).toBeVisible()
  await expect(content).toHaveText(`Data.read ${ADDED_PATH}`)
})

/**
 * @file Creating a function (spec:
 * `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`, "Creating a function"): an
 * empty argument whose type is a function shows a `+`, and pressing it writes a function that
 * returns its first parameter and opens its frame, in one undo step.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as actions from 'integration-test/project-view/actions'
import * as locate from 'integration-test/project-view/locate'
import {
  argumentNames,
  frameBodyNodes as bodyNodes,
  frameCreateButton as createButton,
  functionFrame as frame,
  frameInputs,
  frameStepper,
  frameToggle,
  frameReturnEdge as returnEdge,
} from 'integration-test/project-view/locate'
import { mockMethodCallInfo } from './expressionUpdates'

const lines = (...code: string[]) => code.join('\n')

const CODE = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    mapped = prices.map',
  '    folded = prices.fold 0',
  '    unset = prices.fold',
  '    problems = prices.map on_problems=..Ignore',
  '    written = prices.map item-> item * 2',
  '',
)

/** `item` is bound already: a new function's parameter must not shadow it. */
const NAME_TAKEN = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    item = 5',
  '    mapped = prices.map',
  '',
)

test.afterEach(restoreMockMainFile)

/** The module's code, read from the code editor (opened if needed). */
async function moduleCode(page: Page): Promise<string> {
  if (!(await page.locator('.CodeEditor').isVisible())) {
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeVisible()
  }
  return page.evaluate(() => (window as any).__codeEditorApi.textContent())
}

/** Close the code editor if it is open: it covers the bottom of the graph. */
async function hideCodeEditor(page: Page) {
  if (!(await page.locator('.CodeEditor').isVisible())) return
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeHidden()
}

/** The engine says which method each node calls, and which of its arguments are not set. */
async function mockCalls(page: Page, calls: Record<string, [name: string, unset: number[]]>) {
  const module = 'Standard.Base.Data.Vector'
  for (const [binding, [name, notAppliedArguments]] of Object.entries(calls)) {
    await mockMethodCallInfo(page, binding, {
      methodPointer: { module, definedOnType: `${module}.Vector`, name },
      notAppliedArguments,
    })
    // The node draws its arguments' names once the call is known.
    await expect(argumentNames(locate.graphNodeByBinding(page, binding)).first()).toBeVisible()
  }
  // The old widgets have left and the new ones are at their size before anything is pressed.
  for (const binding of Object.keys(calls))
    await expect(locate.transitioningParts(locate.graphNodeByBinding(page, binding))).toHaveCount(0)
}

const ALL_CALLS: Record<string, [string, number[]]> = {
  mapped: ['map', [1]],
  folded: ['fold', [2]],
  unset: ['fold', [1, 2]],
  problems: ['map', [1]],
  written: ['map', []],
}

const boxOf = async (target: Locator) => (await target.boundingBox())!
const centreOf = async (target: Locator) => {
  const box = await boxOf(target)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Wait out the undo manager's capture time: edits closer together than it are one undo step, and a
 * user's separate actions are not.
 */
const pause = (page: Page) => page.waitForTimeout(700)

/** The frame of `host` is open, empty, and wired from its first parameter straight to `return`. */
async function expectPassThroughFrame(page: Page, host: Locator, parameters: string[]) {
  await expect(frame(page)).toHaveCount(1)
  await expect(frameInputs(host)).toHaveText(parameters)
  await expect(bodyNodes(page)).toHaveCount(0)
  await expect(frameStepper(frame(page)).first()).toContainText('call 1 of')
  // The first parameter is returned: the edge into `return` starts at the host's row (its chip).
  await expect(returnEdge(page)).toHaveCount(1)
  await expect(returnEdge(page)).toHaveAttribute(
    'data-source-node-id',
    (await host.getAttribute('data-node-id'))!,
  )
  // The `+` has made way for the frame's arrow.
  await expect(createButton(host)).toHaveCount(0)
  await expect(frameToggle(host)).toHaveCount(1)
  await expect(frameToggle(host)).toHaveAttribute('aria-expanded', 'true')
}

test.describe('an empty function argument', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(CODE) } })

  test('shows its quiet name and a +; pressing it writes the function and opens its frame; one undo removes both', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'mapped')
    // The argument: its name, quiet (not flagged as a missing value), then the `+`.
    await expect(argumentNames(host)).toHaveText(['function'])
    await expect(createButton(host)).toBeVisible()
    const name = argumentNames(host).first()
    const nameLook = await name.evaluate((element) => {
      const style = getComputedStyle(element)
      return { opacity: style.opacity, background: style.backgroundColor }
    })
    expect(nameLook).toEqual({ opacity: '0.6', background: 'rgba(0, 0, 0, 0)' })
    const nameBox = await boxOf(name)
    const plusBox = await boxOf(createButton(host))
    expect(plusBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width - 1)
    await expect(frameToggle(host)).toHaveCount(0)
    await expect(frame(page)).toHaveCount(0)

    await pause(page)
    await createButton(host).click()
    await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map item-> item\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item'])
    // The argument keeps its name, and the parameter's chip stands where the `+` was.
    await expect(argumentNames(host)).toHaveText(['function'])

    // The frame's state is not dropped as that of a node without a lambda (it is checked for a
    // second after the last change): the frame stays open.
    await page.waitForTimeout(1500)
    await expectPassThroughFrame(page, host, ['item'])

    // One undo removes the function and the frame.
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map\n')
    await hideCodeEditor(page)
    await expect(frame(page)).toHaveCount(0)
    await expect(frameToggle(host)).toHaveCount(0)
    await expect(createButton(host)).toBeVisible()
    // And one redo brings both back.
    await locate.graphEditor(page).press('ControlOrMeta+Shift+z')
    await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map item-> item\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item'])
  })

  test('Ctrl+click and Shift+click on the + and on the arrow of a function are the node', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const parts = [
      { node: 'mapped', part: createButton },
      { node: 'written', part: frameToggle },
    ]
    for (const { node, part } of parts) {
      const host = locate.graphNodeByBinding(page, node)
      await part(host).click({ modifiers: ['ControlOrMeta'] })
      await expect(locate.componentBrowser(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(locate.componentBrowser(page)).toBeHidden()
      // The Ctrl+click left the node selected: Shift+click takes it out again.
      await expect(host).toBeSelected()
      await pause(page)
      await part(host).click({ modifiers: ['Shift'] })
      await expect(host).not.toBeSelected()
      await expect(frame(page)).toHaveCount(0)
    }
    await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map\n')
  })

  test('a function of two parameters returns the first', async ({ editorPage, page }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'folded')
    await expect(argumentNames(host)).toHaveText(['init', 'function'])
    await createButton(host).click()
    await expect
      .poll(() => moduleCode(page))
      .toContain('    folded = prices.fold 0 accumulator-> item-> accumulator\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['accumulator', 'item'])
  })

  test('after an unset argument the function is written by name; an argument that takes no function has no +', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'unset')
    await expect(argumentNames(host)).toHaveText(['init', 'function'])
    // One `+`, in the `function` argument: `init` takes a value, not a function.
    await expect(createButton(host)).toHaveCount(1)
    const init = host.locator('.WidgetArgumentName').filter({ hasText: 'init' })
    await expect(createButton(init)).toHaveCount(0)
    const fn = host.locator('.WidgetArgumentName').filter({ hasText: 'function' })
    await createButton(fn).click()
    await expect
      .poll(() => moduleCode(page))
      .toContain('    unset = prices.fold function=accumulator-> item-> accumulator\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['accumulator', 'item'])
  })

  test('before an argument that is already written the function is put in parentheses', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'problems')
    await createButton(host).click()
    await expect
      .poll(() => moduleCode(page))
      .toContain('    problems = prices.map (item-> item) on_problems=..Ignore\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item'])
  })

  test('an argument that holds a function has no +', async ({ editorPage, page }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'written')
    await expect(argumentNames(host)).toHaveText(['function'])
    await expect(frameToggle(host)).toHaveCount(1)
    await expect(createButton(host)).toHaveCount(0)
    // Nor do the nodes with no call at all.
    await expect(createButton(locate.graphNodeByBinding(page, 'prices'))).toHaveCount(0)
    // Every other `+` of the graph is of an empty function argument: one per such node.
    await expect(createButton(page)).toHaveCount(4)
  })

  test('a node can be added to the new function with the gestures of the graph', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'mapped')
    await createButton(host).click()
    await expectPassThroughFrame(page, host, ['item'])
    await pause(page)
    // An edge dragged from the parameter's chip to the frame's empty space opens the browser there.
    const chip = await centreOf(frameInputs(host).first())
    const frameBox = await boxOf(frame(page).first())
    const to = { x: frameBox.x + 80, y: frameBox.y + frameBox.height - 60 }
    await page.mouse.move(chip.x, chip.y)
    await page.mouse.down()
    await page.mouse.move((chip.x + to.x) / 2, (chip.y + to.y) / 2, { steps: 5 })
    await page.mouse.move(to.x, to.y, { steps: 5 })
    await page.mouse.up()
    const browser = locate.componentBrowser(page)
    await expect(browser).toBeVisible()
    await expect(browser).toHaveAttribute('data-self-argument', 'item')
    await expect(locate.componentBrowserInput(page)).toBeFocused()
    await page.keyboard.insertText('abs')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(browser).toBeHidden()
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines('    mapped = prices.map item->', '        node1 = item.abs', '        item\n'),
      )
    await hideCodeEditor(page)
    // The function still returns its parameter: adding a node does not change the result.
    await expect(returnEdge(page)).toHaveAttribute(
      'data-source-node-id',
      (await host.getAttribute('data-node-id'))!,
    )
  })
})

test.describe('a new function’s parameters', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(NAME_TAKEN) } })

  test('take a number when their name is bound already', async ({ editorPage, page }) => {
    await editorPage
    await mockCalls(page, { mapped: ['map', [1]] })
    const host = locate.graphNodeByBinding(page, 'mapped')
    await createButton(host).click()
    await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map item1-> item1\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item1'])
  })
})

/** A function of the method has the name the declared type gives the parameter; it is no node. */
const LOCAL_FUNCTION = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    item n = n + 1',
  '    other = prices.map element-> element',
  '    mapped = prices.map',
  '',
)

test.describe('a new function’s parameters, beside a function of the method', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(LOCAL_FUNCTION) } })

  test('do not shadow a function defined in the method', async ({ editorPage, page }) => {
    await editorPage
    await mockCalls(page, { mapped: ['map', [1]] })
    const host = locate.graphNodeByBinding(page, 'mapped')
    await createButton(host).click()
    await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map item1-> item1\n')
    await hideCodeEditor(page)
    await expect(frameInputs(host)).toHaveText(['item1'])
  })
})

test.describe('an argument set after the function', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(CODE) } })

  /** The frame of `host` is still the node's, and is open or closed as asked. */
  async function expectFrameKept(page: Page, host: Locator, open: boolean) {
    await expect(frameToggle(host)).toHaveCount(1)
    await expect(frameToggle(host)).toHaveAttribute('aria-expanded', String(open))
    await expect(frame(page)).toHaveCount(open ? 1 : 0)
    // The state of a node without a lambda is dropped a second after the last change: not here.
    await page.waitForTimeout(1500)
    await expect(frameToggle(host)).toHaveCount(1)
    await expect(frameToggle(host)).toHaveAttribute('aria-expanded', String(open))
    await expect(frame(page)).toHaveCount(open ? 1 : 0)
  }

  test('keeps the new function the node’s frame, open: the function is put in parentheses', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'mapped')
    await createButton(host).click()
    await expectPassThroughFrame(page, host, ['item'])
    // The engine answers the edit: the function is set.
    await mockCalls(page, { mapped: ['map', []] })
    await pause(page)
    await actions.addArgument(page, host, 'on_problems')
    await expect
      .poll(() => moduleCode(page))
      .toContain('    mapped = prices.map (item-> item) on_problems=Report_Warning\n')
    await hideCodeEditor(page)
    await expectFrameKept(page, host, true)
    await expect(frameInputs(host)).toHaveText(['item'])
    await expect(argumentNames(host)).toHaveText(['function', 'on_problems'])
  })

  test('keeps a function the user wrote the node’s frame', async ({ editorPage, page }) => {
    await editorPage
    await mockCalls(page, ALL_CALLS)
    const host = locate.graphNodeByBinding(page, 'written')
    await expect(frameToggle(host)).toHaveAttribute('aria-expanded', 'false')
    await actions.addArgument(page, host, 'on_problems')
    await expect
      .poll(() => moduleCode(page))
      .toContain('    written = prices.map (item-> item * 2) on_problems=Report_Warning\n')
    await hideCodeEditor(page)
    // It was closed, and a widget's write leaves it closed.
    await expectFrameKept(page, host, false)
  })
})

/** `map_reporting` is `map` with its `on_problems` always shown: an unset argument with a widget. */
const LATER_ARGUMENT = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    mapped = prices.map',
  '    reported = prices.map_reporting',
  '',
)

test.describe('an argument set after a function made with +, then lines added to it', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(LATER_ARGUMENT) } })

  /** Add a node with `code` to the open frame: Enter with the pointer in the frame's empty space. */
  async function addNodeInFrame(page: Page, code: string) {
    await hideCodeEditor(page)
    const box = await boxOf(frame(page).first())
    await page.mouse.click(box.x + 14, box.y + box.height - 60)
    await locate.graphEditor(page).press('Enter')
    const browser = locate.componentBrowser(page)
    await expect(browser).toBeVisible()
    await expect(locate.componentBrowserInput(page)).toBeFocused()
    await page.keyboard.insertText(code)
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(browser).toBeHidden()
  }

  test('a function with a block body: the argument is written by name before it, and the frame stays open', async ({
    editorPage,
    page,
  }) => {
    // Real-engine run 2, defect 1: the block was put in parentheses, a syntax error.
    await editorPage
    await mockCalls(page, { mapped: ['map', [1]] })
    const host = locate.graphNodeByBinding(page, 'mapped')
    await createButton(host).click()
    await expectPassThroughFrame(page, host, ['item'])
    await mockCalls(page, { mapped: ['map', []] })
    await pause(page)
    await addNodeInFrame(page, 'item + 5')
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('    mapped = prices.map item->', '        sum1 = item + 5', '        item'))
    await hideCodeEditor(page)
    await pause(page)
    await actions.addArgument(page, host, 'on_problems')
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines(
          '    mapped = prices.map on_problems=Report_Warning item->',
          '        sum1 = item + 5',
          '        item',
          '    reported',
        ),
      )
    await hideCodeEditor(page)
    // The node is the same node, its frame open with its line; nothing is a syntax error.
    await expect(frameToggle(host)).toHaveAttribute('aria-expanded', 'true')
    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(frameInputs(host)).toHaveText(['item'])
    await expect(argumentNames(host)).toHaveText(['on_problems', 'function'])
    await expect(host.locator('.GraphNodeMessage')).toHaveCount(0)
    await page.waitForTimeout(1500)
    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(1)
    // One undo takes the argument away again.
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('    mapped = prices.map item->', '        sum1 = item + 5', '        item'))
  })

  test('an argument set from its widget is written by name, so the function can be given a line', async ({
    editorPage,
    page,
  }) => {
    // Real-engine run 2: written by position, the function could not be moved behind it.
    await editorPage
    await mockCalls(page, { reported: ['map_reporting', [1, 2]] })
    const host = locate.graphNodeByBinding(page, 'reported')
    await expect(argumentNames(host)).toHaveText(['function', 'on_problems'])
    await createButton(host).click()
    await expectPassThroughFrame(page, host, ['item'])
    await mockCalls(page, { reported: ['map_reporting', [2]] })
    await pause(page)
    const onProblems = host
      .locator('.WidgetTopLevelArgument')
      .filter({ has: page.getByText('on_problems') })
    await onProblems.locator('.WidgetSelection').first().click()
    await page
      .locator('.DropdownWidget:not([data-transitioning]) .item')
      .filter({ hasText: 'Ignore' })
      .click()
    await expect
      .poll(() => moduleCode(page))
      .toContain('    reported = prices.map_reporting (item-> item) on_problems=..Ignore\n')
    await hideCodeEditor(page)
    await expect(frameToggle(host)).toHaveAttribute('aria-expanded', 'true')
    await expect(frame(page)).toHaveCount(1)
    await pause(page)
    await addNodeInFrame(page, 'item + 5')
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines(
          '    reported = prices.map_reporting on_problems=..Ignore item->',
          '        sum1 = item + 5',
          '        item',
        ),
      )
    await hideCodeEditor(page)
    await expect(frame(page)).toHaveCount(1)
    await expect(page.getByTestId('toast-host').getByText(/Could not/)).toHaveCount(0)
  })
})

/** Functions the library declares otherwise: a required one, and optional ones. */
const DECLARED = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    looped = prices.each',
  '    sorted = prices.sort',
  '    ordered = prices.sort',
  '',
)
const DECLARED_CALLS: Record<string, [string, number[]]> = {
  looped: ['each', [1]],
  sorted: ['sort', [1, 2]],
  ordered: ['sort', [1, 2]],
}

test.describe('a function argument the library declares required or optional', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(DECLARED) } })

  test('a required one is not flagged as a missing value: its name is quiet beside the +', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, DECLARED_CALLS)
    const host = locate.graphNodeByBinding(page, 'looped')
    await expect(argumentNames(host)).toHaveText(['function'])
    await expect(createButton(host)).toBeVisible()
    // The argument is a required one (it would be flagged), and its name is drawn quiet.
    await expect(host.locator('.WidgetArgumentName.missing')).toHaveCount(1)
    const nameLook = await argumentNames(host)
      .first()
      .evaluate((element) => {
        const style = getComputedStyle(element)
        return { opacity: style.opacity, background: style.backgroundColor }
      })
    expect(nameLook).toEqual({ opacity: '0.6', background: 'rgba(0, 0, 0, 0)' })
    await createButton(host).click()
    await expect.poll(() => moduleCode(page)).toContain('    looped = prices.each item-> item\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item'])
  })

  test('an optional one (a function or Nothing) has a +', async ({ editorPage, page }) => {
    await editorPage
    await mockCalls(page, DECLARED_CALLS)
    const host = locate.graphNodeByBinding(page, 'sorted')
    await expect(argumentNames(host)).toHaveText(['on', 'by'])
    await expect(createButton(host)).toHaveCount(2)
    const on = host.locator('.WidgetArgumentName').filter({ hasText: 'on' })
    await createButton(on).click()
    await expect.poll(() => moduleCode(page)).toContain('    sorted = prices.sort item-> item\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item'])
  })

  test('an optional one of two unnamed parameters, after an unset argument', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await mockCalls(page, DECLARED_CALLS)
    const host = locate.graphNodeByBinding(page, 'ordered')
    const by = host.locator('.WidgetArgumentName').filter({ hasText: 'by' })
    await createButton(by).click()
    await expect.poll(() => moduleCode(page)).toContain('    ordered = prices.sort by=x-> y-> x\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['x', 'y'])
  })
})

/**
 * `arrange` hides `on` and `by`, its function arguments, until they are set, as the library's
 * `sort` does.
 */
const SORT = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    sorted = prices.arrange',
  '',
)

test.describe('a hidden argument that takes a function', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(SORT) } })

  test('is created from the ＋ menu, and its frame opens', async ({ editorPage, page }) => {
    await editorPage
    const module = 'Standard.Base.Data.Vector'
    await mockMethodCallInfo(page, 'sorted', {
      methodPointer: { module, definedOnType: `${module}.Vector`, name: 'arrange' },
      notAppliedArguments: [1, 2],
    })
    const host = locate.graphNodeByBinding(page, 'sorted')
    // Neither is on the node, so there is no `+`.
    await expect(createButton(host)).toHaveCount(0)
    const menu = await actions.openAddArgumentMenu(page, host)
    await expect(menu.getByRole('button', { name: /^Create function for/ })).toHaveText([
      'Create function for on',
      'Create function for by',
    ])
    await menu.getByRole('button', { name: 'Create function for on' }).click()
    await expect
      .poll(() => moduleCode(page))
      .toContain('    sorted = prices.arrange on=item-> item\n')
    await hideCodeEditor(page)
    await expectPassThroughFrame(page, host, ['item'])

    // The node's frame is this function's: no second one is offered.
    const again = await actions.openAddArgumentMenu(page, host)
    await expect(again.locator('.parameterItem .name').filter({ hasText: 'by' })).toHaveCount(1)
    await expect(again.getByRole('button', { name: /^Create function for/ })).toHaveCount(0)
  })
})

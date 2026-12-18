/**
 * @file Adding to an open function frame (spec:
 * `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`, "Adding a node", "Choosing
 * what the function returns", "Copy and paste"): nodes are created in a frame with the gestures and
 * the component browser of the main graph, `return` takes a dropped value, and paste writes into
 * the frame.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'
import {
  frameBodyNodes as bodyNodes,
  functionFrame as frame,
  frameInputs,
  frameReturn,
  frameStepper,
  selectedNodes,
} from 'integration-test/project-view/locate'
import { TEXT } from '../actions'
import { mockFrameBodyValues } from './expressionUpdates'
import { DELETE_KEY } from './keyboard'

const lines = (...code: string[]) => code.join('\n')

const BLOCK = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    rate = 1.2',
  '    result = prices.map item->',
  '        gross = item * rate',
  '        net = gross - 1',
  '        bonus = item + 2',
  '        net.round',
  '    total = result.sum',
  '',
)

/** The lambda of `BLOCK`, as the module's code has it. */
const LAMBDA = lines(
  '    result = prices.map item->',
  '        gross = item * rate',
  '        net = gross - 1',
  '        bonus = item + 2',
  '        net.round',
  '    total = result.sum',
)

const ONE_LINE = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    rate = 1.2',
  '    result = prices.map (item-> item * rate) on_problems=..Ignore',
  '    total = result.sum',
  '',
)

const PASS_THROUGH = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    result = prices.map item-> item',
  '    total = result.sum',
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

/**
 * Close the code editor if it is open: it covers the bottom of the graph, where a frame's `return`
 * may be, so it is closed before a gesture there.
 */
async function hideCodeEditor(page: Page) {
  if (!(await page.locator('.CodeEditor').isVisible())) return
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeHidden()
}

/** The body node of the line binding `binding`. */
function bodyNode(page: Page, binding: string) {
  return bodyNodes(page).filter({
    has: page.locator('.binding').getByText(binding, { exact: true }),
  })
}

/** The body node of the line without a binding whose code contains `text`. */
function bodyNodeWithText(page: Page, text: string) {
  return bodyNodes(page).filter({ hasText: text })
}

const boxOf = async (target: Locator) => (await target.boundingBox())!
const centreOf = async (target: Locator) => {
  const box = await boxOf(target)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Open the frame of `result` and wait until it has its body and the engine's answer. */
async function openFrame(page: Page, bodyLines: number) {
  await locate.frameToggle(locate.graphNodeByBinding(page, 'result')).click()
  await expect(bodyNodes(page)).toHaveCount(bodyLines)
  await expect(frameStepper(frame(page)).first()).toContainText('call 1 of')
  // The opening is an undo step of its own: changes made within half a second of each other are one
  // step, and a test acts faster than that.
  await page.waitForTimeout(600)
}

/**
 * A point of the frame's empty area: by its left edge, above the bottom row. Left of the lines and
 * of every edge (a press on the edge into `return` picks the edge up).
 */
async function frameEmptyPoint(page: Page) {
  const box = await boxOf(frame(page).first())
  return { x: box.x + 14, y: box.y + box.height - 60 }
}

/** Whether `inner` (a node, the component browser) starts inside the frame. */
async function startsInFrame(page: Page, inner: Locator) {
  const outer = await boxOf(frame(page).first())
  const box = await boxOf(inner)
  return (
    box.x >= outer.x &&
    box.x <= outer.x + outer.width &&
    box.y >= outer.y &&
    box.y <= outer.y + outer.height
  )
}

/** Press at `from`, move to `to` in steps, and release. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  release = true,
) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 })
  await page.mouse.move(to.x, to.y, { steps: 5 })
  if (release) await page.mouse.up()
}

/** A point of the canvas clear of the frame and of every node: below the frame, at its left. */
async function canvasPoint(page: Page) {
  const box = await boxOf(frame(page).first())
  return { x: Math.max(20, box.x - 150), y: box.y + box.height + 150 }
}

/**
 * Press the edge into `return` and drag its loose end to `to`. The press picks the edge up: it is
 * drawn following the pointer.
 */
async function dragReturnEdgeTo(page: Page, to: { x: number; y: number }) {
  await hideCodeEditor(page)
  const from = await pointOnReturnEdge(page)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x - 12, from.y - 12, { steps: 3 })
  await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
}

/** Type `code` in the open component browser and accept it as written. */
async function acceptCode(page: Page, code: string) {
  await expect(locate.componentBrowserInput(page)).toBeFocused()
  await page.keyboard.insertText(code)
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(locate.componentBrowser(page)).toBeHidden()
}

/** The open component browser is for a new node made from `source` (none: `undefined`). */
async function expectBrowserFrom(page: Page, source: string | undefined) {
  const browser = locate.componentBrowser(page)
  await expect(browser).toBeVisible()
  if (source != null) await expect(browser).toHaveAttribute('data-self-argument', source)
  else await expect(browser).not.toHaveAttribute('data-self-argument')
}

/** The edge into `return`, as drawn. */
const returnEdge = (page: Page) => page.getByTestId('frame-return-edge')

/**
 * A point on the edge into `return`, a little before its end, in page px, once the edge has come to
 * rest (the frame is laid out again after an edit).
 */
async function pointOnReturnEdge(page: Page) {
  const read = () =>
    returnEdge(page)
      .locator('path.edge.io')
      .evaluate((path: SVGPathElement) => {
        const point = path.getPointAtLength(path.getTotalLength() - 24)
        const matrix = path.getScreenCTM()!
        return {
          x: Math.round(point.x * matrix.a + point.y * matrix.c + matrix.e),
          y: Math.round(point.x * matrix.b + point.y * matrix.d + matrix.f),
        }
      })
  let last = await read()
  await expect
    .poll(async () => {
      const before = last
      await page.waitForTimeout(150)
      last = await read()
      return last.x === before.x && last.y === before.y
    })
    .toBe(true)
  return last
}

/** The node the edge into `return` starts from. */
async function returnedFrom(page: Page) {
  return await returnEdge(page).getAttribute('data-source-node-id')
}

test.describe('adding a node to a block-form function', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(BLOCK) } })

  test('the + under a selected body node opens the browser in the frame; the node is added before the returned line', async ({
    editorPage,
    page,
    localApi,
  }) => {
    await editorPage
    await openFrame(page, 4)
    // `bonus` is used by no line: its port offers the `+`, as an unconnected port does on the graph.
    // Moved aside first: in the stack the next line is where its `+` would be.
    const bonus = bodyNode(page, 'bonus')
    const handle = await centreOf(bonus.locator('.grab-handle'))
    await drag(page, handle, { x: handle.x + 260, y: handle.y })
    // Not at once: a click straight after the drag's release would count as a double click.
    await page.waitForTimeout(600)
    await bonus.locator('.grab-handle').click()
    await expect(bonus).toBeSelected()
    await (await locate.createNodeFromPortButton(page, bonus)).click()
    await expectBrowserFrom(page, 'bonus')
    expect(await startsInFrame(page, locate.componentBrowser(page))).toBe(true)
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines(
          '    result = prices.map item->',
          '        gross = item * rate',
          '        net = gross - 1',
          '        bonus = item + 2',
          '        node1 = bonus.abs',
          '        net.round',
          '    total = result.sum',
        ),
      )
    // The new node is a line of the frame, drawn in it, selected, and `return` is fed as before.
    const added = bodyNode(page, 'node1')
    await expect(added).toBeVisible()
    await expect(added).toBeSelected()
    expect(await startsInFrame(page, added)).toBe(true)
    expect(await returnedFrom(page)).toBe(
      await bodyNodeWithText(page, 'round').getAttribute('data-node-id'),
    )
    // Its place is saved: the stores made again from the document draw it where it was.
    const host = editorPage.locateNodes('result')
    const offset = async () => {
      const a = await boxOf(bodyNode(page, 'node1'))
      const b = await boxOf(host)
      return { x: Math.round(a.x - b.x), y: Math.round(a.y - b.y) }
    }
    const placed = await offset()
    localApi.replaceServerSession()
    await expect(
      page.getByTestId('toast-host').getByText(TEXT.projectConnectionRestarted),
    ).toBeVisible()
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect.poll(offset).toEqual(placed)
  })

  test('one undo removes a node added in a frame, and a redo brings it back', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const gross = bodyNode(page, 'gross')
    await gross.locator('.grab-handle').click()
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, 'gross')
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect.poll(() => moduleCode(page)).toContain('        node1 = gross.abs')
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect.poll(() => moduleCode(page)).toContain(LAMBDA)
    await locate.graphEditor(page).press('ControlOrMeta+Shift+z')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect.poll(() => moduleCode(page)).toContain('        node1 = gross.abs')
  })

  test('Enter with a body node selected opens the browser from it, filtered by its type in the frame’s call', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'item * rate' },
        update: { type: ['Standard.Base.Data.Numbers.Float'] },
      },
    ])
    const gross = bodyNode(page, 'gross')
    await gross.locator('.grab-handle').click()
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, 'gross')
    await expect(page.getByTestId('component-editor-label')).toContainText('Float')
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(bodyNodes(page)).toHaveCount(4)
    expect(await moduleCode(page)).toContain(LAMBDA)
  })

  test('an edge dragged from a body node to empty frame space opens the browser there', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const bonus = bodyNode(page, 'bonus')
    await bonus.hover()
    const from = await locate.outputPortCoordinates(page, bonus)
    const to = await frameEmptyPoint(page)
    await drag(page, from, to)
    await expectBrowserFrom(page, 'bonus')
    expect(await startsInFrame(page, locate.componentBrowser(page))).toBe(true)
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines('        bonus = item + 2', '        node1 = bonus.abs', '        net.round'),
      )
    expect(await startsInFrame(page, bodyNode(page, 'node1'))).toBe(true)
  })

  test('an edge dragged from a parameter chip to empty frame space creates a node from the parameter', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const chip = await centreOf(frameInputs(editorPage.locateNodes('result')).first())
    await drag(page, chip, await frameEmptyPoint(page))
    await expectBrowserFrom(page, 'item')
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '        node1 = item.abs', '        net.round'))
  })

  test('Enter with nothing selected and the pointer in the frame adds a node to the function', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await expect(selectedNodes(page)).toHaveCount(0)
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, undefined)
    expect(await startsInFrame(page, locate.componentBrowser(page))).toBe(true)
    await acceptCode(page, 'item + 5')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '        sum1 = item + 5', '        net.round'))
  })

  test('Enter with nothing selected and the pointer outside the frame adds a node to the method, as before', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const outside = await canvasPoint(page)
    await page.mouse.click(outside.x, outside.y)
    await expect(selectedNodes(page)).toHaveCount(0)
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, undefined)
    await acceptCode(page, '4 + 5')
    await expect(bodyNodes(page)).toHaveCount(4)
    const code = await moduleCode(page)
    expect(code).toContain(LAMBDA)
    expect(code).toMatch(/\n {4}sum1 = 4 \+ 5\n/)
  })

  test('a node created from the returned node continues it: the line is named and the new node is returned', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const returned = bodyNodeWithText(page, 'round')
    await returned.locator('.grab-handle').click()
    await expect(returned).toBeSelected()
    await locate.graphEditor(page).press('Enter')
    // The returned line has no name yet: the browser writes the one it will be given.
    await expectBrowserFrom(page, 'node1')
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines(
          '        bonus = item + 2',
          '        node1 = net.round',
          '        node1.abs',
          '    total = result.sum',
        ),
      )
    // `return` is fed by the new node.
    await expect
      .poll(() => returnedFrom(page))
      .toBe(await bodyNodeWithText(page, 'abs').getAttribute('data-node-id'))
    // One undo takes the new node and the name back.
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect.poll(() => moduleCode(page)).toContain(LAMBDA)
  })

  test('a value of the frame dropped on the canvas outside it creates nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const bonus = bodyNode(page, 'bonus')
    await bonus.hover()
    const from = await locate.outputPortCoordinates(page, bonus)
    await drag(page, from, await canvasPoint(page))
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    expect(await moduleCode(page)).toContain(LAMBDA)
  })
})

test.describe('adding a node to a one-line function', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(ONE_LINE) } })

  test('the lambda is rewritten to block form, its named argument kept, and one undo takes it back', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 1)
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, undefined)
    await acceptCode(page, 'item + 5')
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines(
          '    result = prices.map on_problems=..Ignore item->',
          '        sum1 = item + 5',
          '        item * rate',
          '    total = result.sum',
        ),
      )
    // The frame is still open on the same node, and the line that was the lambda is returned.
    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNode(page, 'sum1')).toBeVisible()
    expect(await returnedFrom(page)).toBe(
      await bodyNodeWithText(page, 'rate').getAttribute('data-node-id'),
    )
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect
      .poll(() => moduleCode(page))
      .toContain('    result = prices.map (item-> item * rate) on_problems=..Ignore')
  })
})

test.describe('a function that returns its parameter', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(PASS_THROUGH) } })

  test('has no node: the parameter’s chip is wired to `return`, and a node made from it is returned', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 0)
    const host = editorPage.locateNodes('result')
    await expect(returnEdge(page)).toHaveCount(1)
    expect(await returnedFrom(page)).toBe(await host.getAttribute('data-node-id'))
    const chip = await centreOf(frameInputs(host).first())
    const frameBox = await boxOf(frame(page).first())
    await drag(page, chip, { x: frameBox.x + 80, y: frameBox.y + frameBox.height - 60 })
    await expectBrowserFrom(page, 'item')
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect.poll(() => moduleCode(page)).toContain('    result = prices.map item-> item.abs\n')
    await expect
      .poll(() => returnedFrom(page))
      .toBe(await bodyNodes(page).first().getAttribute('data-node-id'))
  })
})

test.describe('`return` is a drop target', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(BLOCK) } })

  /** Drag the value of the body node `binding` onto `return`. */
  async function dropOnReturn(page: Page, binding: string) {
    await hideCodeEditor(page)
    const node = bodyNode(page, binding)
    await node.hover()
    const from = await locate.outputPortCoordinates(page, node)
    await drag(page, from, await centreOf(frameReturn(page)))
  }

  const RETURNS_GROSS = lines(
    '    result = prices.map item->',
    '        gross = item * rate',
    '        net = gross - 1',
    '        bonus = item + 2',
    '        node1 = net.round',
    '        gross',
    '    total = result.sum',
  )

  test('a body value dropped on `return` is returned; the old result stays as an unused node; undo and redo', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const wasReturned = await bodyNodeWithText(page, 'round').getAttribute('data-node-id')
    expect(await returnedFrom(page)).toBe(wasReturned)
    await dropOnReturn(page, 'gross')
    await expect.poll(() => moduleCode(page)).toContain(RETURNS_GROSS)
    // Four nodes still: the bare name `gross` is the edge into `return`, not a node, and the line
    // that was returned is a node with a name now.
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect(bodyNode(page, 'node1')).toBeVisible()
    expect(await bodyNode(page, 'node1').getAttribute('data-node-id')).toBe(wasReturned)
    await expect(returnEdge(page)).toHaveCount(1)
    await expect
      .poll(() => returnedFrom(page))
      .toBe(await bodyNode(page, 'gross').getAttribute('data-node-id'))
    await expect(locate.componentBrowser(page)).toBeHidden()
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect.poll(() => moduleCode(page)).toContain(LAMBDA)
    await expect.poll(() => returnedFrom(page)).toBe(wasReturned)
    await locate.graphEditor(page).press('ControlOrMeta+Shift+z')
    await expect.poll(() => moduleCode(page)).toContain(RETURNS_GROSS)
  })

  test('dropping the value that is already returned changes nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await dropOnReturn(page, 'gross')
    await expect.poll(() => moduleCode(page)).toContain(RETURNS_GROSS)
    await dropOnReturn(page, 'gross')
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    await expect(bodyNodes(page)).toHaveCount(4)
    expect(await moduleCode(page)).toContain(RETURNS_GROSS)
  })

  test('a parameter chip dropped on `return` returns the parameter', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const host = editorPage.locateNodes('result')
    await drag(page, await centreOf(frameInputs(host).first()), await centreOf(frameReturn(page)))
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        node1 = net.round', '        item', '    total = result.sum'))
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect.poll(() => returnedFrom(page)).toBe(await host.getAttribute('data-node-id'))
  })

  test('the edge dragged off `return` onto another node returns that node', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await dropOnReturn(page, 'gross')
    await expect.poll(() => moduleCode(page)).toContain(RETURNS_GROSS)
    // Press the edge where it enters `return`, and drop its loose end on `bonus`.
    await hideCodeEditor(page)
    await dragReturnEdgeTo(page, await centreOf(bodyNode(page, 'bonus').locator('.grab-handle')))
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        node1 = net.round', '        bonus', '    total = result.sum'))
    await expect
      .poll(() => returnedFrom(page))
      .toBe(await bodyNode(page, 'bonus').getAttribute('data-node-id'))
  })

  test('the edge dragged off `return` and dropped on nothing goes back', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await dropOnReturn(page, 'gross')
    await expect.poll(() => moduleCode(page)).toContain(RETURNS_GROSS)
    await hideCodeEditor(page)
    await dragReturnEdgeTo(page, await frameEmptyPoint(page))
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(returnEdge(page)).toHaveCount(1)
    expect(await moduleCode(page)).toContain(RETURNS_GROSS)
  })

  test('a value from outside the frame is not accepted by `return`', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const rate = editorPage.locateNodes('rate')
    await rate.hover()
    const from = await locate.outputPortCoordinates(page, rate)
    await drag(page, from, await centreOf(frameReturn(page)))
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    await expect(locate.componentBrowser(page)).toBeHidden()
    expect(await moduleCode(page)).toContain(LAMBDA)
  })

  test('deleting the returned node leaves `return` with no edge', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page, 4)
    await expect(returnEdge(page)).toHaveCount(1)
    await bodyNodeWithText(page, 'round').locator('.grab-handle').click()
    await expect(bodyNodeWithText(page, 'round')).toBeSelected()
    await page.keyboard.press(DELETE_KEY)
    await expect(bodyNodes(page)).toHaveCount(3)
    await expect(returnEdge(page)).toHaveCount(0)
    await expect(frameReturn(page)).toBeVisible()
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '    total = result.sum'))
  })

  test('deleting the node returned by name takes the name with it: `return` has no edge', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await dropOnReturn(page, 'bonus')
    await expect.poll(() => moduleCode(page)).toContain('        bonus\n    total')
    await bodyNode(page, 'bonus').locator('.grab-handle').click()
    await expect(bodyNode(page, 'bonus')).toBeSelected()
    await page.keyboard.press(DELETE_KEY)
    await expect(bodyNodes(page)).toHaveCount(3)
    await expect(returnEdge(page)).toHaveCount(0)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        node1 = net.round', '    total = result.sum'))
  })
})

test.describe('paste', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(BLOCK) } })

  const PASTED = lines(
    '    result = prices.map item->',
    '        gross = item * rate',
    '        net = gross - 1',
    '        bonus = item + 2',
    '        gross1 = item * rate',
    '        net.round',
    '    total = result.sum',
  )

  test('with the pointer in a frame, paste writes into the function; one undo removes it', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await bodyNode(page, 'gross').locator('.grab-handle').click()
    await expect(bodyNode(page, 'gross')).toBeSelected()
    await page.keyboard.press('ControlOrMeta+c')
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await expect(selectedNodes(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+v')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect.poll(() => moduleCode(page)).toContain(PASTED)
    expect(await startsInFrame(page, bodyNode(page, 'gross1'))).toBe(true)
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect.poll(() => moduleCode(page)).toContain(LAMBDA)
  })

  test('with a body node selected, paste writes into its function wherever the pointer is', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await bodyNode(page, 'gross').locator('.grab-handle').click()
    await expect(bodyNode(page, 'gross')).toBeSelected()
    await page.keyboard.press('ControlOrMeta+c')
    // The pointer over the canvas, the line still selected.
    const outside = await canvasPoint(page)
    await page.mouse.move(outside.x, outside.y)
    await expect(bodyNode(page, 'gross')).toBeSelected()
    await page.keyboard.press('ControlOrMeta+v')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect.poll(() => moduleCode(page)).toContain(PASTED)
    expect(await startsInFrame(page, bodyNode(page, 'gross1'))).toBe(true)
  })

  test('a node of the method is pasted into a frame', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page, 4)
    await editorPage.locateNodes('rate').locator('.grab-handle').click()
    await expect(editorPage.locateNodes('rate')).toBeSelected()
    await page.keyboard.press('ControlOrMeta+c')
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await page.keyboard.press('ControlOrMeta+v')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '        rate1 = 1.2', '        net.round'))
  })

  test('a line cut from a frame (copied, then deleted) is pasted on the main graph', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const nodes = await locate.graphNode(page).count()
    await bodyNode(page, 'bonus').locator('.grab-handle').click()
    await expect(bodyNode(page, 'bonus')).toBeSelected()
    await page.keyboard.press('ControlOrMeta+c')
    await expect(bodyNode(page, 'bonus')).toBeSelected()
    await locate.graphEditor(page).press(DELETE_KEY)
    await expect(bodyNodes(page)).toHaveCount(3)
    // The pointer over the canvas, nothing selected.
    const outside = await canvasPoint(page)
    await page.mouse.click(outside.x, outside.y)
    await expect(selectedNodes(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+v')
    await expect(locate.graphNode(page)).toHaveCount(nodes)
    await expect(bodyNodes(page)).toHaveCount(3)
    const code = await moduleCode(page)
    expect(code).toMatch(/\n {4}bonus1 = item \+ 2\n/)
    expect(code).toContain(
      lines(
        '    result = prices.map item->',
        '        gross = item * rate',
        '        net = gross - 1',
        '        net.round',
        '    total = result.sum',
      ),
    )
  })
})

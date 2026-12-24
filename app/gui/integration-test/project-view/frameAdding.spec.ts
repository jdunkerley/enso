/**
 * @file Adding to an open function frame (spec:
 * `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`, "Adding a node", "Choosing
 * what the function returns", "Copy and paste"): nodes are created in a frame with the gestures and
 * the component browser of the main graph, `return` takes a dropped value, and paste writes into
 * the frame.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  mockModuleUpdateLog,
  mockRequestLog,
  restoreMockMainFile,
  setMockMainFile,
} from 'integration-test/mock/lsHandler'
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
import { mockFrameBodyValues, mockMethodCallInfo } from './expressionUpdates'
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

/**
 * The engine says what `result` calls: `Vector.map`, whose parameters after `self` are `function`
 * and `on_problems`. A function written before named arguments is moved behind them (to become a
 * block) only when this shows that none of them is the parameter the function fills.
 */
async function mockMapCall(page: Page, editorPage: { locateNodes: (name: string) => Locator }) {
  await mockMethodCallInfo(page, 'result', {
    methodPointer: {
      module: 'Standard.Base.Data.Vector',
      definedOnType: 'Standard.Base.Data.Vector.Vector',
      name: 'map',
    },
    notAppliedArguments: [],
  })
  // The node draws its arguments' names once the call is known.
  await expect(
    editorPage.locateNodes('result').locator('.WidgetArgumentName > .name').first(),
  ).toBeVisible()
}

/** The edge drawn from a value into the open component browser. */
const browserEdge = (page: Page) => page.getByTestId('browser-edge')

/**
 * A point near the target end of the one edge into `node`, in page px, where a press picks that end
 * up (`GraphEdge.click`), once the edge has come to rest.
 */
async function pointAtEdgeEnd(page: Page, node: Locator) {
  const edge = (await locate.edgesToNode(page, node)).locator('.edge.io')
  await expect(edge).toHaveCount(1)
  const read = () =>
    edge.evaluate((path: SVGPathElement) => {
      const total = path.getTotalLength()
      for (let back = 3; back <= 9; back++) {
        const p = path.getPointAtLength(total - back).matrixTransform(path.getScreenCTM()!)
        // On the edge itself: a press on a port's band over it would start another edge.
        if (document.elementFromPoint(p.x, p.y) === path)
          return { x: Math.round(p.x), y: Math.round(p.y) }
      }
      return undefined
    })
  let last = await read()
  await expect
    .poll(async () => {
      const now = await read()
      const settled = now != null && last != null && now.x === last.x && now.y === last.y
      last = now
      return settled
    })
    .toBe(true)
  return last!
}

/** Press the edge into `node` by its target end and drop that end at `to`. */
async function dragEdgeEndTo(page: Page, node: Locator, to: { x: number; y: number }) {
  const from = await pointAtEdgeEnd(page, node)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x - 12, from.y - 12, { steps: 3 })
  await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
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

  test('an edge dragged from a parameter opens the browser filtered by the parameter’s type in the frame’s call', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    // The engine reports no value for the parameter itself, only for the places the body reads it.
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'item' },
        update: { type: ['Standard.Base.Data.Numbers.Float'] },
      },
    ])
    const host = editorPage.locateNodes('result')
    const chip = await centreOf(frameInputs(host).first())
    await drag(page, chip, await frameEmptyPoint(page))
    await expectBrowserFrom(page, 'item')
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

  test('a + appears under a parameter chip on hover; a click opens the browser in the frame and the node reads the parameter', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const chip = frameInputs(editorPage.locateNodes('result')).first()
    const add = frame(page).getByTestId('frame-input-add')
    await expect(add).toHaveCount(0)
    await chip.hover()
    await expect(add).toBeVisible()
    const addBox = await stableBoxOf(add)
    const chipBox = await boxOf(chip)
    // It hangs straight down under the chip: within the chip's extent, left of the edges that leave
    // the chip's bottom centre, on a straight stem (the same x at both ends) from the row to it.
    expect(addBox.y).toBeGreaterThan(chipBox.y + chipBox.height)
    expect(addBox.x).toBeGreaterThanOrEqual(chipBox.x)
    expect(addBox.x + addBox.width).toBeLessThan(chipBox.x + chipBox.width / 2)
    const stem = await boxOf(frame(page).getByTestId('frame-input-stem'))
    expect(stem.width).toBeLessThan(4)
    expect(Math.abs(stem.x + stem.width / 2 - (addBox.x + addBox.width / 2))).toBeLessThan(1)
    expect(stem.y + stem.height).toBeLessThanOrEqual(addBox.y + 3)
    expect(stem.y).toBeGreaterThan(chipBox.y + chipBox.height)
    // Clear of the first line of the body.
    const first = await boxOf(bodyNodes(page).first())
    expect(addBox.y + addBox.height).toBeLessThan(first.y)
    // Smaller than a component's (`bonus` is used by nothing: its button shows on hover).
    const bonus = bodyNode(page, 'bonus')
    await bonus.hover()
    const componentAdd = await locate.createNodeFromPortButton(page, bonus)
    const componentBox = await boxOf(componentAdd)
    expect(addBox.width).toBeLessThan(componentBox.width)
    expect(addBox.width).toBeGreaterThan(componentBox.width * 0.6)
    // The pointer away from the chip and its button: the button goes.
    const away = await frameEmptyPoint(page)
    await page.mouse.move(away.x, away.y)
    await expect(add).toHaveCount(0)
    // Over the chip, then over the button: it stays, and a click asks for a node from `item`.
    await chip.hover()
    await expect(add).toBeVisible()
    await add.hover()
    await add.click()
    await expectBrowserFrom(page, 'item')
    expect(await startsInFrame(page, locate.componentBrowser(page))).toBe(true)
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '        node1 = item.abs', '        net.round'))
    expect(await startsInFrame(page, bodyNode(page, 'node1'))).toBe(true)
  })

  test("the pointer on a parameter chip's bottom edge shows an arrow under it; dragging from it draws an edge from the parameter", async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const chip = frameInputs(editorPage.locateNodes('result')).first()
    const stub = page.getByTestId('output-suggested-edge')
    const add = frame(page).getByTestId('frame-input-add')
    await chip.hover()
    await expect(add).toBeVisible()
    await expect(stub).toHaveCount(0)
    // Just under the chip's bottom edge (the row's bottom is 4 scene px below the chip's).
    const scale = await sceneScale(page)
    const chipBox = await boxOf(chip)
    const at = { x: chipBox.x + chipBox.width * 0.7, y: chipBox.y + chipBox.height + 10 * scale }
    await page.mouse.move(at.x, at.y, { steps: 3 })
    await expect(stub).toHaveCount(1)
    await expect(add).toBeVisible()
    // A short line down to the pointer, at the pointer's x, under the arrow head.
    await expect
      .poll(async () => {
        const box = await boxOf(stub)
        return {
          atPointer: Math.abs(box.x + box.width / 2 - at.x) < 1.5,
          narrow: box.width <= 10 * scale,
          short: box.height <= 24 * scale,
          headBelowPointer: box.y + box.height > at.y,
        }
      })
      .toEqual({ atPointer: true, narrow: true, short: true, headBelowPointer: true })
    // Smaller than a component's stub: a thinner line and a smaller arrow head.
    const width = await stub
      .locator('path')
      .first()
      .evaluate((path) => getComputedStyle(path).strokeWidth)
    expect(width).toBe('3px')
    // Dragged from there: an edge from the parameter, which starts at the chip; dropped on the
    // frame's empty space, the browser opens in the frame with the parameter as its source.
    const to = await frameEmptyPoint(page)
    await drag(page, at, to, false)
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
    await expect(stub).toHaveCount(0)
    await expect(add).toHaveCount(0)
    await page.mouse.up()
    await expectBrowserFrom(page, 'item')
    expect(await startsInFrame(page, locate.componentBrowser(page))).toBe(true)
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '        node1 = item.abs', '        net.round'))
  })

  test('dragging off the + under a parameter chip draws an edge from the parameter', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const chip = frameInputs(editorPage.locateNodes('result')).first()
    const add = frame(page).getByTestId('frame-input-add')
    await chip.hover()
    await add.hover()
    const from = await centreOf(add)
    const to = await frameEmptyPoint(page)
    await drag(page, from, to, false)
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
    // No + while an edge is dragged.
    await expect(add).toHaveCount(0)
    await page.mouse.up()
    await expectBrowserFrom(page, 'item')
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(bodyNodes(page)).toHaveCount(4)
    expect(await moduleCode(page)).toContain(LAMBDA)
  })

  test('no + under the return chip, nor while an edge is dragged over a parameter chip', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const add = frame(page).getByTestId('frame-input-add')
    await hideCodeEditor(page)
    await frameReturn(frame(page)).hover()
    await expect(add).toHaveCount(0)
    // An edge dragged from a line, over the parameter's chip.
    const bonus = bodyNode(page, 'bonus')
    await bonus.hover()
    const from = await locate.outputPortCoordinates(page, bonus)
    const chip = await centreOf(frameInputs(editorPage.locateNodes('result')).first())
    await drag(page, from, chip, false)
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
    await expect(add).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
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

  test('a node created from the returned node leaves the result as it was: the line is named and still returned, by its name', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const returned = bodyNodeWithText(page, 'round')
    const returnedId = await returned.getAttribute('data-node-id')
    expect(await returnedFrom(page)).toBe(returnedId)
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
          '        node2 = node1.abs',
          '        node1',
          '    total = result.sum',
        ),
      )
    // `return` is still fed by the same node, now by its name; the new node is a line like any.
    await expect(bodyNodeWithText(page, 'abs')).toBeVisible()
    await expect.poll(() => returnedFrom(page)).toBe(returnedId)
    await expect(returnEdge(page)).toHaveCount(1)
    // One undo takes the new node, the name and the returned name back.
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect.poll(() => moduleCode(page)).toContain(LAMBDA)
    await expect.poll(() => returnedFrom(page)).toBe(returnedId)
  })

  test('the returned line, which has no name, has no output port and no + of its own: a node is made from it with Enter', async ({
    editorPage,
    page,
  }) => {
    // Review round 1 expected a `+` and a port that did nothing here. There is neither: output
    // ports are drawn for the names a node binds (as on the graph, where a line with no name has
    // none either), so no gesture starts at this line's port. A node is made from it with Enter
    // ("a node created from the returned node leaves the result as it was", above).
    await editorPage
    await openFrame(page, 4)
    const portsOf = async (node: Locator) =>
      page.locator(
        `.GraphNodeOutputPorts[data-output-ports-node-id="${await node.getAttribute('data-node-id')}"]`,
      )
    const returned = bodyNodeWithText(page, 'round')
    await returned.locator('.grab-handle').click()
    await expect(returned).toBeSelected()
    await expect(await portsOf(bodyNode(page, 'bonus'))).toHaveCount(1)
    await expect(await portsOf(returned)).toHaveCount(0)
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, 'node1')
  })

  test('a browser open in a frame while the connection is restarted still writes into the frame', async ({
    editorPage,
    page,
    localApi,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await expect(selectedNodes(page)).toHaveCount(0)
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, undefined)
    await expect(locate.componentBrowserInput(page)).toBeFocused()
    await page.keyboard.insertText('item + 5')
    localApi.replaceServerSession()
    await expect(
      page.getByTestId('toast-host').getByText(TEXT.projectConnectionRestarted),
    ).toBeVisible()
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect(locate.componentBrowser(page)).toBeVisible()
    await expect(locate.componentBrowserInput(page)).toHaveText('item + 5')
    await locate.componentBrowserInput(page).click()
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toContain(lines('        bonus = item + 2', '        sum1 = item + 5', '        net.round'))
  })

  test('a browser opened from the returned line, open while the connection is restarted, is still made from that line', async ({
    editorPage,
    page,
    localApi,
  }) => {
    await editorPage
    await openFrame(page, 4)
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'net.round' },
        update: { type: ['Standard.Base.Data.Numbers.Integer'] },
      },
    ])
    const returned = bodyNodeWithText(page, 'round')
    await returned.locator('.grab-handle').click()
    await expect(returned).toBeSelected()
    await locate.graphEditor(page).press('Enter')
    // The returned line has no name yet: the browser writes the one it will be given.
    await expectBrowserFrom(page, 'integer1')
    await expect(page.getByTestId('component-editor-label')).toContainText('Integer')
    await expect(browserEdge(page)).toHaveCount(1)
    localApi.replaceServerSession()
    // The new session's engine reports the line's type again (its expression has a new id).
    await expect(
      page.getByTestId('toast-host').getByText(TEXT.projectConnectionRestarted),
    ).toBeVisible()
    await expect(bodyNodes(page)).toHaveCount(4)
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'net.round' },
        update: { type: ['Standard.Base.Data.Numbers.Integer'] },
      },
    ])
    await expect(
      page.getByTestId('toast-host').getByText(TEXT.projectConnectionRestarted),
    ).toBeVisible()
    await expect(bodyNodes(page)).toHaveCount(4)
    // The browser is back as it was: made from the returned line, by the name it will be given,
    // with its edge from that line and the suggestions of its type.
    await expectBrowserFrom(page, 'integer1')
    await expect(browserEdge(page)).toHaveCount(1)
    await expect(page.getByTestId('component-editor-label')).toContainText('Integer')
    await locate.componentBrowserInput(page).click()
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toMatch(
        /\n {8}bonus = item \+ 2\n {8}integer1 = net\.round\n {8}\w+ = integer1\.abs\n {8}integer1\n {4}total = result\.sum/,
      )
  })

  test('the end of an edge lifted in a frame and dropped on the canvas outside it stays connected', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 4)
    const net = bodyNode(page, 'net')
    // Away from `gross`, so that the edge's end is clear of the band of its output port.
    const handle = await centreOf(net.locator('.grab-handle'))
    await drag(page, handle, { x: handle.x + 200, y: handle.y + 160 })
    await page.waitForTimeout(600)
    const moved = await moduleCode(page)
    await hideCodeEditor(page)
    await dragEdgeEndTo(page, net, await canvasPoint(page))
    // No node can be made from `gross` out there: nothing is created, and nothing is disconnected.
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect(await locate.edgesToNode(page, net)).toHaveCount(1)
    expect(await moduleCode(page)).toBe(moved)
    expect(moved).toContain(LAMBDA)
    await hideCodeEditor(page)
    // Dropped on empty space of its frame, the browser opens, as on the graph, and the edge is
    // disconnected in the edit that creates the node: one undo takes both back.
    await dragEdgeEndTo(page, net, await frameEmptyPoint(page))
    await expectBrowserFrom(page, 'gross')
    await expect(await locate.edgesToNode(page, net)).toHaveCount(0)
    await acceptCode(page, 'abs')
    await expect(bodyNodes(page)).toHaveCount(5)
    await expect
      .poll(() => moduleCode(page))
      .toMatch(/ {8}net = _ - 1\n(.*\n)* {8}node1 = gross\.abs\n/)
    await page.waitForTimeout(600)
    await locate.graphEditor(page).press('ControlOrMeta+z')
    await expect.poll(() => moduleCode(page)).toBe(moved)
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
    await mockMapCall(page, editorPage)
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

test.describe('a creation that is refused after the end of an edge was lifted', () => {
  // A function followed by an argument given by position has no block form: a second line is
  // refused.
  const POSITIONAL = ONE_LINE.replace(
    '(item-> item * rate) on_problems=..Ignore',
    '(item-> item + 1) 0',
  )
  test.use({ setupApi: { local: () => void setMockMainFile(POSITIONAL) } })

  test('the edge keeps its connection: the disconnect is part of the creation', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 1)
    const line = bodyNodes(page).first()
    const before = await moduleCode(page)
    expect(before).toContain('    result = prices.map (item-> item + 1) 0\n')
    await hideCodeEditor(page)
    // The end of the edge from `item` into the line, dropped on empty space of the frame: the
    // browser opens from `item`, and the edge is drawn into it, no longer into the line.
    await dragEdgeEndTo(page, line, await frameEmptyPoint(page))
    await expectBrowserFrom(page, 'item')
    await expect(await locate.edgesToNode(page, line)).toHaveCount(0)
    await acceptCode(page, 'abs')
    await expect(
      page.getByTestId('toast-host').getByText(/Could not add the component: A function followed/),
    ).toBeVisible()
    await expect(bodyNodes(page)).toHaveCount(1)
    expect(await moduleCode(page)).toBe(before)
    await hideCodeEditor(page)
    await expect(await locate.edgesToNode(page, line)).toHaveCount(1)
  })

  test('a browser that is cancelled leaves the edge disconnected, as on the graph', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page, 1)
    const line = bodyNodes(page).first()
    await dragEdgeEndTo(page, line, await frameEmptyPoint(page))
    await expectBrowserFrom(page, 'item')
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toBeHidden()
    await expect
      .poll(() => moduleCode(page))
      .toContain('    result = prices.map (item-> _ + 1) 0\n')
  })
})

test.describe('adding a node to a one-line function whose call the engine has not reported', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(ONE_LINE) } })

  test('the function is not moved on a guess: the user is told what to do, and nothing changes', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    // The engine has not said what `result` calls. The suggestion database has methods named
    // `map`, but which of them the line calls is the engine's to say: `on_problems` may be the
    // parameter the function fills, for all the editor knows.
    await openFrame(page, 1)
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await locate.graphEditor(page).press('Enter')
    await expectBrowserFrom(page, undefined)
    await acceptCode(page, 'item + 5')
    await expect(
      page
        .getByTestId('toast-host')
        .getByText(
          /Could not add the component: What the component calls is not known, so .* Run the component first, or move the function to the end of the call yourself/,
        ),
    ).toBeVisible()
    await expect(bodyNodes(page)).toHaveCount(1)
    expect(await moduleCode(page)).toContain(
      '    result = prices.map (item-> item * rate) on_problems=..Ignore',
    )
  })
})

test.describe('a function that returns its parameter, given a line from the parameter', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(PASS_THROUGH) } })

  test('a function typed from the chip, whose parameter has the chip’s name, does not replace the result', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await locate.frameToggle(locate.graphNodeByBinding(page, 'result')).click()
    await expect(frameStepper(frame(page)).first()).toContainText('call 1 of')
    await page.waitForTimeout(600)
    const host = editorPage.locateNodes('result')
    const chip = await centreOf(frameInputs(host).first())
    await drag(page, chip, await frameEmptyPoint(page))
    await expectBrowserFrom(page, 'item')
    // After the self argument `item`, the user types the rest of a function of its own `item`.
    await acceptCode(page, '-> item + 1')
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines(
          '    result = prices.map item->',
          '        node1 = item -> item + 1',
          '        item',
          '    total = result.sum',
        ),
      )
  })
})

/** The box of `target` once it has stopped moving (a button sliding in). */
async function stableBoxOf(target: Locator) {
  await target.elementHandle().then((element) => element!.waitForElementState('stable'))
  return boxOf(target)
}

/** Screen px per scene px: a body node's row is 32 scene px tall. */
async function sceneScale(page: Page) {
  const heights = await bodyNodes(page).evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().height),
  )
  return Math.min(...heights) / 32
}

/**
 * What every frame shows after a node is created or pasted in it: no line covers another, and none
 * is left of `column` (the x the stacked lines stand at, in page px).
 */
async function expectLinesApart(page: Page, column: number) {
  await expect
    .poll(async () => {
      const boxes = await Promise.all((await bodyNodes(page).all()).map(boxOf))
      const problems: string[] = []
      boxes.forEach((a, i) => {
        if (a.x < column - 0.5) problems.push(`line ${i} is ${column - a.x} px left of the column`)
        boxes.slice(i + 1).forEach((b, j) => {
          const apart =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y
          if (!apart) problems.push(`lines ${i} and ${i + 1 + j} overlap`)
        })
      })
      return problems
    })
    .toEqual([])
}

/**
 * The “add component” button of the selected line `node` is inside the frame and above its bottom
 * row (`return` and the call picker).
 */
async function expectAddButtonInFrame(page: Page, node: Locator) {
  await expect(node).toBeSelected()
  const button = await locate.createNodeFromPortButton(page, node)
  await expect(button).toBeVisible()
  await expect
    .poll(async () => {
      const box = await boxOf(button)
      const outer = await boxOf(frame(page).first())
      const bottomRow = Math.min(
        (await boxOf(frameReturn(page))).y,
        (await boxOf(frameStepper(frame(page)).first())).y,
      )
      return {
        insideLeft: box.x >= outer.x,
        insideRight: box.x + box.width <= outer.x + outer.width,
        aboveBottomRow: box.y + box.height <= bottomRow,
      }
    })
    .toEqual({ insideLeft: true, insideRight: true, aboveBottomRow: true })
}

test.describe('where a new node lands in a frame', () => {
  test.describe('a one-line function', () => {
    test.use({ setupApi: { local: () => void setMockMainFile(ONE_LINE) } })

    test('a node added at the pointer stands in the column, a line’s gap from the other, its + in the frame', async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await mockMapCall(page, editorPage)
      await openFrame(page, 1)
      const column = (await boxOf(bodyNodes(page).first())).x
      // By the frame's left edge, a little below the only line: left of the column, and nearer the
      // line than two lines of the stack are.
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
      await hideCodeEditor(page)
      await expectLinesApart(page, column)
      const scale = await sceneScale(page)
      const sum = bodyNode(page, 'sum1')
      const other = bodyNodeWithText(page, 'rate')
      await expect
        .poll(async () => {
          const [a, b] = [await boxOf(sum), await boxOf(other)]
          const [upper, lower] = a.y < b.y ? [a, b] : [b, a]
          return Math.round((lower.y - (upper.y + upper.height)) / scale)
        })
        .toBeGreaterThanOrEqual(40)
      expect(Math.round((await boxOf(sum)).x)).toBe(Math.round(column))
      await sum.locator('.grab-handle').click()
      await expectAddButtonInFrame(page, sum)
    })
  })

  test.describe('a block-form function', () => {
    test.use({ setupApi: { local: () => void setMockMainFile(BLOCK) } })

    /** Create a node from the selected line `source` with Enter, with the code `code`. */
    async function addFrom(page: Page, source: Locator, code: string) {
      await source.locator('.grab-handle').click()
      await expect(source).toBeSelected()
      await locate.graphEditor(page).press('Enter')
      await expect(locate.componentBrowser(page)).toBeVisible()
      await acceptCode(page, code)
    }

    test('a node made from a line whose place below is taken is the next line down, not beside the last one', async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await openFrame(page, 4)
      const column = (await boxOf(bodyNode(page, 'gross'))).x
      const scale = await sceneScale(page)
      const round = bodyNodeWithText(page, 'round')
      // Below `bonus` stands the returned line.
      await addFrom(page, bodyNode(page, 'bonus'), 'abs')
      await expect(bodyNodes(page)).toHaveCount(5)
      await expect
        .poll(() => moduleCode(page))
        .toContain(
          lines('        bonus = item + 2', '        node1 = bonus.abs', '        net.round'),
        )
      await hideCodeEditor(page)
      const added = bodyNode(page, 'node1')
      await expectLinesApart(page, column)
      // Under the returned line, in its column, a line's gap below it: on the bottom row of the
      // frame's lines, with its `+` in the frame, clear of `return` and the call picker.
      await expect
        .poll(async () => {
          const [a, b] = [await boxOf(added), await boxOf(round)]
          return { dx: Math.round(a.x - b.x), gap: Math.round((a.y - (b.y + b.height)) / scale) }
        })
        .toEqual({ dx: 0, gap: 40 })
      await added.locator('.grab-handle').click()
      await expectAddButtonInFrame(page, added)
      // Its name is drawn left of it, over no other line.
      const name = await boxOf(added.locator('.binding'))
      for (const line of await bodyNodes(page).all()) {
        const box = await boxOf(line)
        const covered =
          name.x < box.x + box.width &&
          box.x < name.x + name.width &&
          name.y < box.y + box.height &&
          box.y < name.y + name.height
        expect(covered).toBe(false)
      }
    })

    // Real-engine run 2, defect 4. Two presses on the port: the first starts an edge, and the
    // second, when it comes too late to count as a double click, drops that edge on its own port.
    for (const [gesture, pause] of [
      ['a double click', 0],
      ['two clicks', 350],
    ] as const) {
      test(`a node made by ${gesture} on a line’s output port is the next line down, as with Enter`, async ({
        editorPage,
        page,
      }) => {
        await editorPage
        await openFrame(page, 4)
        const column = (await boxOf(bodyNode(page, 'gross'))).x
        const scale = await sceneScale(page)
        const round = bodyNodeWithText(page, 'round')
        // Below `bonus` stands the returned line.
        const port = await locate.outputPortCoordinates(page, bodyNode(page, 'bonus'))
        await page.mouse.click(port.x, port.y)
        if (pause > 0) await page.waitForTimeout(pause)
        await page.mouse.click(port.x, port.y)
        await expectBrowserFrom(page, 'bonus')
        await acceptCode(page, 'abs')
        await expect(bodyNodes(page)).toHaveCount(5)
        await expect
          .poll(() => moduleCode(page))
          .toContain(
            lines('        bonus = item + 2', '        node1 = bonus.abs', '        net.round'),
          )
        await hideCodeEditor(page)
        const added = bodyNode(page, 'node1')
        await expectLinesApart(page, column)
        await expect
          .poll(async () => {
            const [a, b] = [await boxOf(added), await boxOf(round)]
            return { dx: Math.round(a.x - b.x), gap: Math.round((a.y - (b.y + b.height)) / scale) }
          })
          .toEqual({ dx: 0, gap: 40 })
      })
    }

    test('a line made from the returned line goes below the frame’s lines, so that no line stands over `return`', async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await openFrame(page, 4)
      const column = (await boxOf(bodyNode(page, 'gross'))).x
      await addFrom(page, bodyNode(page, 'bonus'), 'abs')
      await expect(bodyNodes(page)).toHaveCount(5)
      // The place below the returned line is now taken: add from the returned line.
      const returned = bodyNodeWithText(page, 'round')
      const returnedId = await returned.getAttribute('data-node-id')
      await addFrom(page, returned, 'negate')
      await expect(bodyNodes(page)).toHaveCount(6)
      await expect
        .poll(() => moduleCode(page))
        .toMatch(
          /\n {8}node1 = bonus\.abs\n {8}(\w+) = net\.round\n {8}\w+ = \1\.negate\n {8}\1\n {4}total = result\.sum/,
        )
      await hideCodeEditor(page)
      await expectLinesApart(page, column)
      // The result stays: `return` is fed by the line it was fed by.
      await expect.poll(() => returnedFrom(page)).toBe(returnedId)
      // The new line is the lowest, in the column; `return` is right of every line, so the edge
      // into it from any of them runs behind none.
      const added = bodyNodeWithText(page, 'negate')
      const returnBox = await boxOf(frameReturn(page))
      const addedBox = await boxOf(added)
      expect(Math.round(addedBox.x)).toBe(Math.round(column))
      for (const line of await bodyNodes(page).all()) {
        const box = await boxOf(line)
        expect(box.y).toBeLessThanOrEqual(addedBox.y)
        expect(box.x + box.width).toBeLessThan(returnBox.x)
      }
    })

    test('lines pasted by the frame’s left border are moved into the column together', async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await openFrame(page, 4)
      const scale = await sceneScale(page)
      // `gross` to the right: the first line copied is pasted at the pointer, `bonus` left of it.
      const gross = bodyNode(page, 'gross')
      const bonus = bodyNode(page, 'bonus')
      const column = (await boxOf(bonus)).x
      const handle = await centreOf(gross.locator('.grab-handle'))
      await drag(page, handle, { x: handle.x + 260 * scale, y: handle.y })
      await page.waitForTimeout(600)
      await gross.locator('.grab-handle').click()
      await expect(gross).toBeSelected()
      await bonus.locator('.grab-handle').click({ modifiers: ['Shift'] })
      await expect(selectedNodes(page)).toHaveCount(2)
      await page.keyboard.press('ControlOrMeta+c')
      const outer = await boxOf(frame(page).first())
      await page.mouse.move(outer.x + 60 * scale, outer.y + outer.height - 60 * scale)
      await page.keyboard.press('ControlOrMeta+v')
      await expect(bodyNodes(page)).toHaveCount(6)
      await expect
        .poll(() => moduleCode(page))
        .toContain(
          lines(
            '        bonus = item + 2',
            '        gross1 = item * rate',
            '        bonus1 = item + 2',
            '        net.round',
          ),
        )
      await hideCodeEditor(page)
      await expectLinesApart(page, column)
      // As they were copied: `bonus1` in the column, `gross1` as far right of it as `gross` is of
      // `bonus`.
      const [gross0, gross1, bonus0, bonus1] = await Promise.all(
        ['gross', 'gross1', 'bonus', 'bonus1'].map((name) => boxOf(bodyNode(page, name))),
      )
      expect(Math.round(bonus1!.x)).toBe(Math.round(column))
      expect(Math.round(gross1!.x - bonus1!.x)).toBe(Math.round(gross0!.x - bonus0!.x))
    })
  })
})

test.describe('what a creation in a frame sends', () => {
  const TWO_FRAMES = lines(
    'from Standard.Base import all',
    '',
    'main =',
    '    prices = [12.5, 8, 20]',
    '    result = prices.map item->',
    '        gross = item * 2',
    '        gross + 1',
    '    folded = prices.fold 0 acc-> item->',
    '        step = acc + item',
    '        step * 2',
    '',
  )
  test.use({ setupApi: { local: () => void setMockMainFile(TWO_FRAMES) } })

  // The engine runs once per edit of the code. A creation is one such edit whatever the function:
  // of one parameter (`map`) or of two, written curried (`fold`).
  for (const [host, source, added] of [
    ['result', 'gross', '        node1 = gross.abs'],
    ['folded', 'step', '        node1 = step.abs'],
  ] as const) {
    test(`one edit of the code and no request to the engine, in the frame of \`${host}\``, async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await locate.frameToggle(locate.graphNodeByBinding(page, host)).click()
      await expect(bodyNodes(page)).toHaveCount(2)
      await expect(frameStepper(frame(page)).first()).toContainText('call 1 of')
      await page.waitForTimeout(600)
      const source_ = bodyNode(page, source)
      await source_.locator('.grab-handle').click()
      await expect(source_).toBeSelected()
      const updates = mockModuleUpdateLog.length
      const requests = mockRequestLog.length
      await locate.graphEditor(page).press('Enter')
      await expectBrowserFrom(page, source)
      await acceptCode(page, 'abs')
      await expect(bodyNodes(page)).toHaveCount(3)
      // Long enough for anything that follows the creation (the layout of the nodes below a frame
      // that grew is an edit of positions alone, which runs nothing).
      await page.waitForTimeout(1500)
      expect(mockModuleUpdateLog.slice(updates).filter((update) => update.codeChanged)).toEqual([
        { codeChanged: true },
      ])
      expect(mockRequestLog.slice(requests)).toEqual([])
      expect(await moduleCode(page)).toContain(added)
    })
  }
})

test.describe("the + of a function's two parameters", () => {
  const FOLD = lines(
    'from Standard.Base import all',
    '',
    'main =',
    '    prices = [12.5, 8, 20]',
    '    folded = prices.fold 0 acc-> item->',
    '        step = acc + item',
    '        step * 2',
    '',
  )
  test.use({ setupApi: { local: () => void setMockMainFile(FOLD) } })

  test('each hangs under its own chip, they never overlap, and it stays while the pointer travels down to it', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await locate.frameToggle(locate.graphNodeByBinding(page, 'folded')).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page)).first()).toContainText('call 1 of')
    await hideCodeEditor(page)
    const chips = frameInputs(editorPage.locateNodes('folded'))
    await expect(chips).toHaveCount(2)
    const addOf = (index: number) =>
      frame(page).locator(`[data-testid="frame-input-add"][data-input-index="${index}"]`)
    const boxes = []
    for (const index of [0, 1]) {
      const chip = chips.nth(index)
      await chip.hover()
      await expect(addOf(index)).toBeVisible()
      // The other's goes.
      await expect(addOf(1 - index)).toHaveCount(0)
      const addBox = await stableBoxOf(addOf(index))
      const chipBox = await boxOf(chip)
      // Under its own chip, within its extent.
      expect(addBox.x).toBeGreaterThanOrEqual(chipBox.x)
      expect(addBox.x + addBox.width).toBeLessThanOrEqual(chipBox.x + chipBox.width)
      expect(addBox.y).toBeGreaterThan(chipBox.y + chipBox.height)
      boxes.push(addBox)
    }
    // The two never overlap: the second chip's is right of the first chip's.
    expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.width)
    // From the first chip straight down to its button: it stays all the way, and is the first's.
    const first = await boxOf(chips.first())
    const target = boxes[0]!
    const x = target.x + target.width / 2
    await page.mouse.move(x, first.y + first.height / 2)
    for (let y = first.y + first.height / 2; y < target.y + target.height / 2; y += 3) {
      await page.mouse.move(x, y)
      await expect(addOf(0)).toBeVisible()
      await expect(addOf(1)).toHaveCount(0)
    }
    await page.mouse.move(x, target.y + target.height / 2)
    const kept = await stableBoxOf(addOf(0))
    expect(Math.abs(kept.x - target.x)).toBeLessThan(1)
    // A click makes a node from `acc`.
    await addOf(0).click()
    await expectBrowserFrom(page, 'acc')
    await page.keyboard.press('Escape')
    await expect(locate.componentBrowser(page)).toBeHidden()
  })
})

test.describe('a function that returns its parameter', () => {
  test.use({ setupApi: { local: () => void setMockMainFile(PASS_THROUGH) } })

  test('has no node: the parameter’s chip is wired to `return`, and stays so when a node is made from it', async ({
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
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        lines('    result = prices.map item->', '        node1 = item.abs', '        item\n'),
      )
    // The function still returns its parameter: the edge into `return` starts at its chip.
    await expect(returnEdge(page)).toHaveCount(1)
    await expect.poll(() => returnedFrom(page)).toBe(await host.getAttribute('data-node-id'))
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

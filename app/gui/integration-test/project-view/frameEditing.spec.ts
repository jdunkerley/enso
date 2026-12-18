/**
 * @file Editing inside an open function frame (spec:
 * `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`, first part): the lines of
 * the lambda are selected, moved, edited, connected, deleted and copied as any node.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'
import {
  anyVisualization,
  frameBodyNodes as bodyNodes,
  functionFrame as frame,
  frameInputs,
  frameStepper,
  selectedNodes,
  toggleVisualizationButton,
} from 'integration-test/project-view/locate'
import { TEXT } from '../actions'
import { mockFrameBodyValues } from './expressionUpdates'
import { DELETE_KEY } from './keyboard'

const CODE = [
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
  '    late = 3',
  '    folded = prices.fold 0 acc-> x->',
  '        acc + x',
  '',
].join('\n')

test.afterEach(restoreMockMainFile)
test.use({
  setupApi: {
    local: () => {
      setMockMainFile(CODE)
    },
  },
})

/** The module's code, read from the code editor (opened if needed). */
async function moduleCode(page: Page): Promise<string> {
  if (!(await page.locator('.CodeEditor').isVisible())) {
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeVisible()
  }
  return page.evaluate(() => (window as any).__codeEditorApi.textContent())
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

/** Press on `target` (its grab handle, by default) and move by `dx`, `dy` in steps, then release. */
async function dragBy(page: Page, target: Locator, dx: number, dy: number) {
  const box = await boxOf(target)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 })
  await page.mouse.move(x + dx, y + dy, { steps: 5 })
  await page.mouse.up()
}

/**
 * Open the frame of `result` (opened by hand, it pushes the nodes in its way, as a frame open at
 * load does not), and wait until it has its body and the engine's answer.
 */
async function openFrame(page: Page) {
  await locate.frameToggle(locate.graphNodeByBinding(page, 'result')).click()
  await frameReady(page)
}

/** Wait until the open frame has its body and the engine's answer. */
async function frameReady(page: Page, lines = 4) {
  await expect(bodyNodes(page)).toHaveCount(lines)
  await expect(frameStepper(frame(page)).first()).toContainText('call 1 of')
}

/** A point of the frame's empty area: its bottom-left corner, left of the call picker. */
async function frameEmptyPoint(page: Page) {
  const frameBox = await boxOf(frame(page).first())
  return { x: frameBox.x + 12, y: frameBox.y + frameBox.height - 12 }
}

/** The positions of the body nodes, in page px. */
async function bodyPositions(page: Page) {
  return await bodyNodes(page).evaluateAll((nodes) =>
    nodes.map((node) => {
      const r = node.getBoundingClientRect()
      return { x: r.x, y: r.y }
    }),
  )
}

test.describe('selecting and moving', () => {
  test('a click selects a body node, and a click on the frame clears the selection', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const gross = bodyNode(page, 'gross')
    await gross.locator('.grab-handle').click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await expect(gross).toBeSelected()
    const empty = await frameEmptyPoint(page)
    await page.mouse.click(empty.x, empty.y)
    await expect(selectedNodes(page)).toHaveCount(0)
  })

  test('a rubber band started in a frame selects only its lines; started outside, only outside nodes', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    // From the frame's empty area to far below and right of it: the lines, never the host or the
    // nodes below the frame.
    const empty = await frameEmptyPoint(page)
    const host = await boxOf(editorPage.locateNodes('result'))
    const frameBox = await boxOf(frame(page).first())
    await page.mouse.move(empty.x, empty.y)
    await page.mouse.down()
    await page.mouse.move(frameBox.x + frameBox.width + 200, host.y + host.height + 2, {
      steps: 10,
    })
    await page.mouse.up()
    await expect(selectedNodes(page)).toHaveCount(4)
    await expect(bodyNodes(page).and(selectedNodes(page))).toHaveCount(4)
    // From above the graph, over the host and its frame: the outside nodes only.
    const prices = await boxOf(editorPage.locateNodes('prices'))
    await page.mouse.move(prices.x - 40, prices.y - 40)
    await page.mouse.down()
    await page.mouse.move(frameBox.x + frameBox.width + 40, frameBox.y + frameBox.height + 20, {
      steps: 10,
    })
    await page.mouse.up()
    await expect(editorPage.locateNodes('result')).toBeSelected()
    await expect(editorPage.locateNodes('prices')).toBeSelected()
    await expect(bodyNodes(page).and(selectedNodes(page))).toHaveCount(0)
  })

  test('a shift-click on a body node drops what was selected outside', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    await editorPage.locateNodes('rate').locator('.grab-handle').click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await bodyNode(page, 'gross')
      .locator('.grab-handle')
      .click({ modifiers: ['Shift'] })
    await expect(selectedNodes(page)).toHaveCount(1)
    await expect(bodyNode(page, 'gross')).toBeSelected()
  })

  test('Delete deletes the selected line, not the host, and an undo brings it back', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    await bodyNode(page, 'net').locator('.grab-handle').click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await page.keyboard.press(DELETE_KEY)
    await expect(bodyNodes(page)).toHaveCount(3)
    const code = await moduleCode(page)
    expect(code).not.toContain('net = gross - 1')
    // Its use is blanked, as for any deleted node.
    expect(code).toContain('        _.round')
    expect(code).toContain('result = prices.map item->')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(4)
    expect(await moduleCode(page)).toContain('net = gross - 1')
  })

  test('a dragged body node keeps its place, the frame grows and pushes the node below; undo and redo', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const before = await bodyPositions(page)
    const frameBefore = await boxOf(frame(page).first())
    const totalBefore = await boxOf(editorPage.locateNodes('total'))
    const codeBefore = await moduleCode(page)
    const net = bodyNode(page, 'net')
    await dragBy(page, net.locator('.grab-handle'), 220, 400)
    await expect
      .poll(async () => (await bodyPositions(page))[1]!.x - before[1]!.x)
      .toBeGreaterThan(190)
    const after = await bodyPositions(page)
    // Down by about as much (it may snap to a neighbour's edge on the way).
    expect(after[1]!.y - before[1]!.y).toBeGreaterThan(370)
    // The other lines stay where they were.
    expect(after[0]).toEqual(before[0])
    expect(after[2]).toEqual(before[2])
    expect(after[3]).toEqual(before[3])
    // The frame grows to hold it, and the node below is pushed down.
    await expect
      .poll(async () => (await boxOf(frame(page).first())).height)
      .toBeGreaterThan(frameBefore.height + 100)
    await expect
      .poll(async () => (await boxOf(editorPage.locateNodes('total'))).y)
      .toBeGreaterThan(totalBefore.y + 100)
    // A move changes no code.
    expect(await moduleCode(page)).toBe(codeBefore)

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await bodyPositions(page))[1]).toEqual(before[1])
    await expect
      .poll(async () => (await boxOf(frame(page).first())).height)
      .toBeCloseTo(frameBefore.height, 0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(async () => (await bodyPositions(page))[1]).toEqual(after[1])
  })

  test('a drag stops at the frame’s left edge and at the node’s row', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const host = await boxOf(editorPage.locateNodes('result'))
    const frameBox = await boxOf(frame(page).first())
    const gross = bodyNode(page, 'gross')
    const start = await boxOf(gross)
    await dragBy(page, gross.locator('.grab-handle'), -600, -600)
    await expect.poll(async () => (await boxOf(gross)).x).toBeLessThan(start.x)
    const end = await boxOf(gross)
    expect(end.x).toBeGreaterThanOrEqual(frameBox.x)
    expect(end.y).toBeGreaterThanOrEqual(host.y + host.height - 1)
    // It is still drawn inside the frame, which has not moved.
    expect(await boxOf(frame(page).first())).toEqual(frameBox)
  })

  test('Align Right on three lines of a frame no one edited puts each at the right edge', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const lines = [bodyNode(page, 'gross'), bodyNode(page, 'net'), bodyNode(page, 'bonus')]
    await lines[0]!.locator('.grab-handle').click()
    for (const line of lines.slice(1))
      await line.locator('.grab-handle').click({ modifiers: ['Shift'] })
    await expect(selectedNodes(page)).toHaveCount(3)
    const before = await Promise.all(lines.map(boxOf))
    const right = Math.max(...before.map((box) => box.x + box.width))
    // Lines of different widths: more than one of them moves.
    expect(before.filter((box) => box.x + box.width < right - 1).length).toBeGreaterThan(1)
    const roundBefore = await boxOf(bodyNodes(page).nth(3))
    const selectionMenu = page.locator('.SelectionMenu')
    await selectionMenu.getByRole('button', { name: 'Align' }).click()
    await page.getByRole('button', { name: 'Align Right', exact: true }).click()
    for (const [index, line] of lines.entries()) {
      await expect
        .poll(async () => {
          const box = await boxOf(line)
          return Math.round(box.x + box.width)
        })
        .toBeCloseTo(right, 0)
      expect((await boxOf(line)).y).toBeCloseTo(before[index]!.y, 0)
    }
    // The line not aligned stays where it was drawn.
    expect(await boxOf(bodyNodes(page).nth(3))).toEqual(roundBefore)
  })

  test('two lines of a frame dragged together both move with the pointer', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const before = await bodyPositions(page)
    await bodyNode(page, 'net').locator('.grab-handle').click()
    await bodyNode(page, 'bonus')
      .locator('.grab-handle')
      .click({ modifiers: ['Shift'] })
    await expect(selectedNodes(page)).toHaveCount(2)
    await dragBy(page, bodyNode(page, 'net').locator('.grab-handle'), 260, 300)
    await expect
      .poll(async () => (await bodyPositions(page))[1]!.x - before[1]!.x)
      .toBeGreaterThan(230)
    const after = await bodyPositions(page)
    // Both by the same offset (snapping moves them together); the others stay.
    const offset = { x: after[1]!.x - before[1]!.x, y: after[1]!.y - before[1]!.y }
    expect(offset.y).toBeGreaterThan(270)
    expect(after[2]!.x - before[2]!.x).toBeCloseTo(offset.x, 0)
    expect(after[2]!.y - before[2]!.y).toBeCloseTo(offset.y, 0)
    expect(after[0]).toEqual(before[0])
    expect(after[3]).toEqual(before[3])
  })

  for (const { ending, cancel } of [
    { ending: 'brought back to its start', cancel: false },
    { ending: 'cancelled (the pointer is lost)', cancel: true },
  ]) {
    test(`a drag ${ending} leaves a frame no one edited so: its lines stack again`, async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await openFrame(page)
      const before = await bodyPositions(page)
      const handle = bodyNode(page, 'net').locator('.grab-handle')
      const box = await boxOf(handle)
      const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 200, start.y + 150, { steps: 10 })
      await expect.poll(async () => (await bodyPositions(page))[1]!.x).toBeGreaterThan(before[1]!.x)
      if (cancel) {
        // The browser takes the pointer away (a touch interrupted, a system dialog).
        await handle.dispatchEvent('pointercancel', { pointerId: 1, isPrimary: true })
      } else {
        await page.mouse.move(start.x, start.y, { steps: 10 })
        // Released once it is back at its start (the snap animation has settled).
        await expect.poll(() => bodyPositions(page)).toEqual(before)
      }
      await page.mouse.up()
      await expect.poll(() => bodyPositions(page)).toEqual(before)
      // No place was kept: with the first line deleted, the others close up in code order.
      await bodyNode(page, 'gross').locator('.grab-handle').click()
      await page.keyboard.press(DELETE_KEY)
      await expect(bodyNodes(page)).toHaveCount(3)
      await expect
        .poll(async () => (await boxOf(bodyNode(page, 'net'))).y)
        .toBeCloseTo(before[0]!.y, 0)
    })
  }

  test('a moved body node keeps its place in the frame when the host moves and when the session is replaced', async ({
    editorPage,
    page,
    localApi,
  }) => {
    await editorPage
    await openFrame(page)
    const net = bodyNode(page, 'net')
    await dragBy(page, net.locator('.grab-handle'), 200, 0)
    const host = editorPage.locateNodes('result')
    const offset = async () => {
      const a = await boxOf(bodyNode(page, 'net'))
      const b = await boxOf(editorPage.locateNodes('result'))
      return { x: Math.round(a.x - b.x), y: Math.round(a.y - b.y) }
    }
    await expect.poll(offset).not.toEqual({ x: 0, y: 0 })
    const inFrame = await offset()
    // The host moves; its lines go with it.
    await dragBy(page, host.locator('.grab-handle'), 0, 120)
    await expect.poll(async () => (await boxOf(host)).y).toBeGreaterThan(0)
    await expect.poll(offset).toEqual(inFrame)
    // The stores are made again from the document: the place is read back from the metadata.
    localApi.replaceServerSession()
    await expect(
      page.getByTestId('toast-host').getByText(TEXT.projectConnectionRestarted),
    ).toBeVisible()
    await frameReady(page)
    await expect.poll(offset).toEqual(inFrame)
  })
})

test.describe('editing a line', () => {
  test('a widget of a body node edits the lambda', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page)
    const number = bodyNode(page, 'net').getByRole('textbox')
    await expect(number).toHaveValue('1')
    await number.click()
    await number.fill('5')
    await page.keyboard.press('Enter')
    await expect.poll(() => moduleCode(page)).toContain('        net = gross - 5')
    const code = await moduleCode(page)
    // The rest of the lambda and the outside nodes are as they were.
    expect(code).toContain('        gross = item * rate')
    expect(code).toContain('    rate = 1.2')
  })

  test('the code of a body node is edited in the component browser', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const gross = bodyNode(page, 'gross')
    await gross.locator('.grab-handle').click({ modifiers: ['ControlOrMeta'] })
    const input = locate.componentBrowserInput(page)
    await expect(input).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.insertText('item * 3')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(() => moduleCode(page)).toContain('        gross = item * 3')
    await expect(bodyNodes(page)).toHaveCount(4)
  })

  test('a body node is recoloured, and only it', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page)
    const gross = bodyNode(page, 'gross')
    const net = bodyNode(page, 'net')
    const grossBefore = await gross.getAttribute('style')
    const netBefore = await net.getAttribute('style')
    await gross.locator('.grab-handle').click({ button: 'right' })
    await page.getByTestId('contextMenu').getByText('Color Component').click()
    const ring = page.locator('.ComponentMenu .ColorRing .gradient')
    await expect(ring).toBeVisible()
    const r = await boxOf(ring)
    await page.mouse.move(r.x + r.width * 0.85, r.y + r.height / 2)
    await page.mouse.click(r.x + r.width * 0.85, r.y + r.height / 2)
    await expect.poll(() => gross.getAttribute('style')).not.toBe(grossBefore)
    expect(await net.getAttribute('style')).toBe(netBefore)
  })

  test('a comment is added to a body line, inside the lambda', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page)
    const gross = bodyNode(page, 'gross')
    await gross.locator('.grab-handle').click({ button: 'right' })
    await page.getByTestId('contextMenu').getByText('Add Comment').click()
    const comment = locate.nodeCommentContent(gross)
    await expect(comment).toBeFocused()
    await page.keyboard.type('the gross price')
    await page.keyboard.press('Enter')
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        '    result = prices.map item->\n        ## the gross price\n        gross = item * rate',
      )
  })
})

test.describe('edges', () => {
  /** Drag from `from` to the centre of `to`, in steps, and release. */
  async function dragEdge(page: Page, from: { x: number; y: number }, to: Locator) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    const box = await boxOf(to)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 })
  }

  test('a parameter chip connects to a port of a body node', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page)
    const chip = await boxOf(frameInputs(editorPage.locateNodes('result')).first())
    const port = bodyNode(page, 'gross')
      .locator('.WidgetToken')
      .filter({ hasText: /^rate$/ })
    await dragEdge(page, { x: chip.x + chip.width / 2, y: chip.y + chip.height / 2 }, port)
    await page.mouse.up()
    await expect.poll(() => moduleCode(page)).toContain('        gross = item * item')
  })

  test('a line connected to an earlier line is moved before it', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page)
    // `bonus` (the third line) into `rate` of `gross` (the first): `bonus` moves above it.
    const bonus = bodyNode(page, 'bonus')
    await bonus.hover()
    const from = await locate.outputPortCoordinates(page, bonus)
    const port = bodyNode(page, 'gross')
      .locator('.WidgetToken')
      .filter({ hasText: /^rate$/ })
    await dragEdge(page, from, port)
    await page.mouse.up()
    await expect
      .poll(() => moduleCode(page))
      .toContain(
        [
          '    result = prices.map item->',
          '        bonus = item + 2',
          '        gross = item * bonus',
          '        net = gross - 1',
          '        net.round',
        ].join('\n'),
      )
  })

  test('an outside value connected to a body line moves the host after it', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const late = editorPage.locateNodes('late')
    // Clear of the frame's bottom edge, where the host's own port is.
    await dragBy(page, late.locator('.grab-handle'), 500, 150)
    await late.hover()
    const from = await locate.outputPortCoordinates(page, late)
    const port = bodyNode(page, 'net').getByRole('textbox')
    await dragEdge(page, from, port)
    await page.mouse.up()
    await expect.poll(() => moduleCode(page)).toContain('        net = gross - late')
    const code = await moduleCode(page)
    expect(code.indexOf('    late = 3')).toBeLessThan(code.indexOf('    result = prices.map'))
    // The edge crosses the frame's border into the body node.
    await expect(await locate.edgesFromNode(page, late)).toHaveCount(1)
  })

  test('an edge in a frame is deleted as any edge: the use is taken off the port', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const net = bodyNode(page, 'net')
    // Away from `gross`, so that the edge is long enough to click clear of its output port.
    await dragBy(page, net.locator('.grab-handle'), 200, 160)
    const edge = (await locate.edgesToNode(page, net)).locator('.edge.io')
    await expect(edge).toHaveCount(1)
    // A point of the edge's path, on screen, where nothing covers it.
    const point = await edge.evaluate((path: SVGPathElement) => {
      for (let f = 0.5; f > 0.1; f -= 0.05) {
        const p = path
          .getPointAtLength(path.getTotalLength() * f)
          .matrixTransform(path.getScreenCTM()!)
        if (document.elementFromPoint(p.x, p.y) === path) return { x: p.x, y: p.y }
      }
      return undefined
    })
    expect(point).toBeDefined()
    await page.mouse.click(point!.x, point!.y, { button: 'right' })
    await page.getByTestId('contextMenu').getByText('Delete Selected Connection').click()
    await expect(await locate.edgesToNode(page, net)).toHaveCount(0)
    const code = await moduleCode(page)
    // The port is blanked, as a disconnected port of any node is.
    expect(code).toContain('        net = _ - 1\n')
  })

  test('a body value dragged over an outside port is not accepted, and its drop changes nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const before = await moduleCode(page)
    const gross = bodyNode(page, 'gross')
    await gross.hover()
    const from = await locate.outputPortCoordinates(page, gross)
    const port = editorPage.locateNodes('rate').getByRole('textbox')
    await dragEdge(page, from, port)
    // The port does not take the edge, as any port that cannot take a connection.
    await expect(editorPage.locateNodes('rate').locator('.WidgetPort.newToConnect')).toHaveCount(0)
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    expect(await moduleCode(page)).toBe(before)
    await expect(locate.componentBrowser(page)).toBeHidden()
  })

  test('a body value of one frame is not accepted by a line of another frame', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    await locate.frameToggle(editorPage.locateNodes('folded')).click()
    await expect(bodyNodes(page)).toHaveCount(5)
    const before = await moduleCode(page)
    const gross = bodyNode(page, 'gross')
    await gross.hover()
    const from = await locate.outputPortCoordinates(page, gross)
    const port = bodyNodeWithText(page, 'acc').locator('.WidgetToken').filter({ hasText: /^x$/ })
    await dragEdge(page, from, port)
    await expect(bodyNodeWithText(page, 'acc').locator('.WidgetPort.newToConnect')).toHaveCount(0)
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    expect(await moduleCode(page)).toBe(before)
  })
  test('the host’s own value is not accepted by a line of its frame, and its drop logs nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const errors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    const before = await moduleCode(page)
    // The code editor would cover the frame's bottom edge.
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeHidden()
    // From the host's output port: its band on the frame's bottom edge.
    const frameBox = await boxOf(frame(page).first())
    await page.mouse.move(5, 5)
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height + 10)
    const net = bodyNode(page, 'net')
    await dragEdge(
      page,
      { x: frameBox.x + frameBox.width / 2, y: frameBox.y + frameBox.height + 10 },
      net.getByRole('textbox'),
    )
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached()
    // The port does not take the edge, as any port that cannot take a connection.
    await expect(net.locator('.WidgetPort.newToConnect')).toHaveCount(0)
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    expect(await moduleCode(page)).toBe(before)
    await expect(locate.componentBrowser(page)).toBeHidden()
    // Refused before any edit: no error is shown or logged.
    await expect(page.getByText(/circular dependency/)).toHaveCount(0)
    expect(errors.filter((text) => /connect|circular|AST edit/i.test(text))).toEqual([])
  })
})

test.describe('a lambda inside a body line', () => {
  const NESTED_CODE = [
    'from Standard.Base import all',
    '',
    'main =',
    '    prices = [12.5, 8, 20]',
    '    result = prices.map item->',
    '        again = prices.map item-> item + 11',
    '        again.sum',
    '',
  ].join('\n')
  test.use({ setupApi: { local: () => setMockMainFile(NESTED_CODE) } })

  /** Drag from `from` to the centre of `to`, in steps, without releasing. */
  async function dragEdge(page: Page, from: { x: number; y: number }, to: Locator) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    const box = await boxOf(to)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 })
  }

  test('a parameter is not accepted inside a lambda that takes its name; another value is', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await locate.frameToggle(locate.graphNodeByBinding(page, 'result')).click()
    await frameReady(page, 2)
    const again = bodyNode(page, 'again')
    const port = again.getByRole('textbox')
    const before = await moduleCode(page)
    const chip = await boxOf(frameInputs(editorPage.locateNodes('result')).first())
    await dragEdge(page, { x: chip.x + chip.width / 2, y: chip.y + chip.height / 2 }, port)
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached()
    // `item` written there would mean the inner lambda's own parameter: the port does not take it.
    await expect(again.locator('.WidgetPort.newToConnect')).toHaveCount(0)
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    expect(await moduleCode(page)).toBe(before)
    // A value whose name nothing there takes is connected to the same port.
    const prices = editorPage.locateNodes('prices')
    await prices.hover()
    const from = await locate.outputPortCoordinates(page, prices)
    await dragEdge(page, from, port)
    await page.mouse.up()
    await expect
      .poll(() => moduleCode(page))
      .toContain('        again = prices.map item-> item + prices')
  })
})

test.describe('a suspended parameter', () => {
  const SUSPENDED_CODE = [
    'from Standard.Base import all',
    '',
    'main =',
    '    prices = [12.5, 8, 20]',
    '    rate = 1.2',
    '    result = prices.map (~item)->',
    '        gross = item * rate',
    '        gross.round',
    '',
  ].join('\n')
  test.use({ setupApi: { local: () => setMockMainFile(SUSPENDED_CODE) } })

  test('the chip of `~item` draws its edge into the body and connects to a port', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    const host = editorPage.locateNodes('result')
    await locate.frameToggle(host).click()
    await frameReady(page, 2)
    const gross = bodyNode(page, 'gross')
    const hostId = await host.getAttribute('data-node-id')
    const grossId = await gross.getAttribute('data-node-id')
    // The edge from the parameter into `gross` comes out under the chip, not from the host.
    const edge = page.locator(
      `.GraphEdge[data-source-node-id="${hostId}"][data-target-node-id="${grossId}"] path`,
    )
    await expect(edge.first()).toBeAttached()
    await expect
      .poll(async () => {
        const chipBox = await boxOf(frameInputs(host).first())
        const ends = await edge.first().evaluate((path: SVGPathElement) =>
          [0, path.getTotalLength()].map((at) => {
            const p = path.getPointAtLength(at).matrixTransform(path.getScreenCTM()!)
            return { x: p.x, y: p.y }
          }),
        )
        return ends.some(
          (end) =>
            end.x >= chipBox.x &&
            end.x <= chipBox.x + chipBox.width &&
            // It leaves the row's bottom edge, just below the chip.
            end.y >= chipBox.y + chipBox.height &&
            end.y - (chipBox.y + chipBox.height) < 30,
        )
      })
      .toBe(true)
    const chip = await boxOf(frameInputs(host).first())
    // Dragged from the chip, the parameter's name is written at the port.
    const port = gross.locator('.WidgetToken').filter({ hasText: /^rate$/ })
    await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2)
    await page.mouse.down()
    const portBox = await boxOf(port)
    await page.mouse.move(portBox.x + portBox.width / 2, portBox.y + portBox.height / 2, {
      steps: 10,
    })
    await page.mouse.up()
    await expect.poll(() => moduleCode(page)).toContain('        gross = item * item')
  })
})

test.describe('a port that refuses a value, on the main graph with no frame open', () => {
  const REFUSING_CODE = [
    'from Standard.Base import all',
    '',
    'main =',
    '    prices = [12.5, 8, 20]',
    '    rate = 1.2',
    '    doubled = rate * 2',
    '    result = prices.map rate-> rate + 44',
    '',
  ].join('\n')
  test.use({ setupApi: { local: () => setMockMainFile(REFUSING_CODE) } })

  /** The `44` port of `result`: inside the lambda that takes `rate`. */
  const refusingPort = (page: Page) =>
    locate.graphNodeByBinding(page, 'result').getByRole('textbox')

  /** After a drop: no edge dragged, no component browser, the code unchanged. */
  async function expectNothingChanged(page: Page, before: string) {
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    await expect(locate.componentBrowser(page)).toBeHidden()
    expect(await moduleCode(page)).toBe(before)
  }

  test('a new edge from `rate` dropped on the `44` changes nothing and opens nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    const before = await moduleCode(page)
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeHidden()
    const rate = locate.graphNodeByBinding(page, 'rate')
    await rate.hover()
    const from = await locate.outputPortCoordinates(page, rate)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    const port = await boxOf(refusingPort(page))
    await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2, { steps: 10 })
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached()
    // `rate` written there would mean the lambda's parameter: the port does not take it.
    await expect(
      locate.graphNodeByBinding(page, 'result').locator('.WidgetPort.newToConnect'),
    ).toHaveCount(0)
    await page.mouse.up()
    await expectNothingChanged(page, before)
  })

  test('the moved end of a connection dropped on the `44` keeps its connection and opens nothing', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    const before = await moduleCode(page)
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeHidden()
    // Away from `rate`, so that the edge is long enough to press near its end.
    await editorPage.dragNode('doubled', { x: 300, y: 0 })
    const doubled = locate.graphNodeByBinding(page, 'doubled')
    const edge = (await locate.edgesToNode(page, doubled)).locator('.edge.io')
    await expect(edge).toHaveCount(1)
    // A point of the edge just above its arrow, where a press takes the edge's end.
    const end = await edge.evaluate((path: SVGPathElement) => {
      for (let back = 4; back < 10; back++) {
        const p = path
          .getPointAtLength(path.getTotalLength() - back)
          .matrixTransform(path.getScreenCTM()!)
        if (document.elementFromPoint(p.x, p.y) === path) return { x: p.x, y: p.y }
      }
      return undefined
    })
    expect(end).toBeDefined()
    await page.mouse.move(end!.x, end!.y)
    await page.mouse.down()
    const port = await boxOf(refusingPort(page))
    await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2, { steps: 10 })
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached()
    await page.mouse.up()
    await expectNothingChanged(page, before)
    await expect(await locate.edgesToNode(page, doubled)).toHaveCount(1)
  })
})

test.describe('Delete and Connect Around a value a case reads', () => {
  const caseCode = (main: string[]) =>
    ['from Standard.Base import all', '', 'main =', '    prices = [12.5, 8, 20]', ...main, ''].join(
      '\n',
    )

  test.describe('in a frame', () => {
    test.use({
      setupApi: {
        local: () =>
          setMockMainFile(
            caseCode([
              '    result = prices.map item->',
              '        step = item.abs',
              '        picked = case step of',
              '            item -> item + 1',
              '        picked',
            ]),
          ),
      },
    })

    test('the scrutinee takes the frame’s parameter, and the line goes', async ({
      editorPage,
      page,
    }) => {
      await editorPage
      await locate.frameToggle(locate.graphNodeByBinding(page, 'result')).click()
      // Two nodes: the last line, the bare name `picked`, is the edge into `return`.
      await frameReady(page, 2)
      const step = bodyNode(page, 'step')
      await step.locator('.grab-handle').click()
      await step.locator('.grab-handle').click({ button: 'right' })
      await page.getByTestId('contextMenu').getByText('Delete and Connect Around').click()
      await expect
        .poll(() => moduleCode(page))
        .toContain(
          '    result = prices.map item->\n        picked = case item of\n            item -> item + 1\n        picked\n',
        )
      await expect(bodyNodes(page)).toHaveCount(1)
    })
  })

  test.describe('on the main graph', () => {
    test.use({
      setupApi: {
        local: () =>
          setMockMainFile(
            caseCode([
              '    step = prices.length',
              '    picked = case step of',
              '        x -> x + 1',
              '    picked',
            ]),
          ),
      },
    })

    test('the scrutinee takes the input, and the node goes', async ({ editorPage, page }) => {
      await editorPage
      const step = locate.graphNodeByBinding(page, 'step')
      await locate.graphNodeIcon(step).click()
      await locate.graphNodeIcon(step).click({ button: 'right' })
      await page.getByTestId('contextMenu').getByText('Delete and Connect Around').click()
      await expect
        .poll(() => moduleCode(page))
        .toContain('    prices = [12.5, 8, 20]\n    picked = case prices of\n        x -> x + 1\n')
      await expect(locate.graphNodeByBinding(page, 'step')).toHaveCount(0)
    })
  })
})

test.describe('copying', () => {
  test('copied body lines paste on the main graph, the frame unchanged', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const nodes = await locate.graphNode(page).count()
    await bodyNode(page, 'gross').locator('.grab-handle').click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+c')
    // Nothing selected and the pointer over the canvas, below the frame at its left: with a line of the
    // frame still selected the paste would go into the frame (`frameAdding.spec.ts`).
    const frameBox = await boxOf(frame(page).first())
    await page.mouse.click(Math.max(20, frameBox.x - 150), frameBox.y + frameBox.height + 150)
    await expect(selectedNodes(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+v')
    await expect(locate.graphNode(page)).toHaveCount(nodes + 1)
    await expect(bodyNodes(page)).toHaveCount(4)
    const code = await moduleCode(page)
    // A new line of the method with the copied code; the lambda is as it was.
    expect(code).toMatch(/\n {4}gross1 = item \* rate\n/)
    expect(code).toContain(
      '    result = prices.map item->\n        gross = item * rate\n        net = gross - 1',
    )
  })
})

test.describe('a line that grows pushes the lines below it, as a node does on the graph', () => {
  interface Box {
    x: number
    y: number
    width: number
    height: number
  }
  const intersects = (a: Box, b: Box) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

  /** What a body node draws on screen: the node, its visualization and its message. */
  async function drawnBoxes(node: Locator): Promise<Box[]> {
    const parts = [node, anyVisualization(node), node.locator('.GraphNodeMessage')]
    const boxes: Box[] = []
    for (const part of parts)
      for (const one of await part.all()) {
        const box = await one.boundingBox()
        if (box) boxes.push(box)
      }
    return boxes
  }

  /** Whether anything `upper` draws covers the node `lower`. */
  async function covers(upper: Locator, lower: Locator) {
    const target = await boxOf(lower)
    return (await drawnBoxes(upper)).some((box) => intersects(box, target))
  }

  /** Give the lines places: a drag of the first one to the right saves the places of all. */
  async function placeLines(page: Page) {
    await dragBy(page, bodyNode(page, 'gross').locator('.grab-handle'), 60, 0)
    await expect.poll(async () => (await bodyPositions(page))[0]!.x).toBeGreaterThan(0)
  }

  test('a resized line of an untouched frame pushes the line below, which returns on undo', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    // A pause, as a user makes: the opening is an undo step of its own (edits within the undo
    // manager's capture time of each other are one).
    await page.waitForTimeout(700)
    const before = await bodyPositions(page)
    const gross = bodyNode(page, 'gross')
    const net = bodyNode(page, 'net')
    await gross.hover()
    const handle = gross.locator('.ResizeHandle.bottom').first()
    const handleBox = await boxOf(handle)
    const x = handleBox.x + handleBox.width / 2
    const y = handleBox.y + handleBox.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 60, { steps: 5 })
    await page.mouse.move(x, y + 120, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await boxOf(gross)).height).toBeGreaterThan(100)
    // `net` is drawn below the grown node, and every line below it is clear of the one above.
    await expect.poll(() => covers(gross, net)).toBe(false)
    expect(await covers(net, bodyNode(page, 'bonus'))).toBe(false)
    expect(await covers(bodyNode(page, 'bonus'), bodyNodes(page).nth(3))).toBe(false)
    expect((await bodyPositions(page))[1]!.y).toBeGreaterThan(before[1]!.y + 60)

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await boxOf(gross)).height).toBeLessThan(60)
    // Back at their places: the frame is as no one had touched it.
    await expect.poll(() => bodyPositions(page)).toEqual(before)
  })

  test("a middle line's visualization pushes the line below in a frame with saved places; closed, it returns", async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    await placeLines(page)
    const placed = await bodyPositions(page)
    const net = bodyNode(page, 'net')
    const bonus = bodyNode(page, 'bonus')
    await net.hover()
    await toggleVisualizationButton(net).click()
    await expect(anyVisualization(net)).toBeVisible()
    await expect.poll(() => covers(net, bonus)).toBe(false)
    expect(await covers(bonus, bodyNodes(page).nth(3))).toBe(false)
    expect((await bodyPositions(page))[2]!.y).toBeGreaterThan(placed[2]!.y)
    await net.hover()
    await toggleVisualizationButton(net).click()
    await expect(anyVisualization(net)).toHaveCount(0)
    await expect.poll(() => bodyPositions(page)).toEqual(placed)
  })

  test('a click on a pushed line saves nothing: closed, the visualization above lets it back to its place', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    await placeLines(page)
    const placed = await bodyPositions(page)
    const gross = bodyNode(page, 'gross')
    const net = bodyNode(page, 'net')
    await gross.hover()
    await toggleVisualizationButton(gross).click()
    await expect(anyVisualization(gross)).toBeVisible()
    await expect.poll(async () => (await bodyPositions(page))[1]!.y).toBeGreaterThan(placed[1]!.y)
    // A click selects the pushed line; it does not move it.
    const pushed = await bodyPositions(page)
    await net.locator('.grab-handle').click()
    await expect(selectedNodes(page)).toHaveCount(1)
    expect(await bodyPositions(page)).toEqual(pushed)
    await gross.hover()
    await toggleVisualizationButton(gross).click()
    await expect(anyVisualization(gross)).toHaveCount(0)
    await expect.poll(() => bodyPositions(page)).toEqual(placed)
  })

  test('dropping a line of an untouched frame while its visualization pushes the lines below saves their places: closed, they come back', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const untouched = await bodyPositions(page)
    const gross = bodyNode(page, 'gross')
    await gross.hover()
    await toggleVisualizationButton(gross).click()
    await expect(anyVisualization(gross)).toBeVisible()
    await expect
      .poll(async () => (await bodyPositions(page))[1]!.y)
      .toBeGreaterThan(untouched[1]!.y)
    const pushed = await bodyPositions(page)
    /** How far each line below is from the bottom of the visualization above. */
    const belowVisualization = async () => {
      const visualization = await boxOf(anyVisualization(gross))
      const bottom = visualization.y + visualization.height
      return (await bodyPositions(page)).slice(1).map(({ y }) => y - bottom)
    }
    const gaps = await belowVisualization()
    // The first saved place in the frame: the lines below are saved where they are when nothing
    // has grown, and are drawn as before, the same distance under the visualization (the drop
    // snaps the dragged line, which takes the lines it pushes with it).
    await dragBy(page, gross.locator('.grab-handle'), 60, 0)
    await expect.poll(async () => (await bodyPositions(page))[0]!.x).toBeGreaterThan(pushed[0]!.x)
    await expect.poll(belowVisualization).toEqual(gaps)
    await gross.hover()
    await toggleVisualizationButton(gross).click()
    await expect(anyVisualization(gross)).toHaveCount(0)
    await expect.poll(async () => (await bodyPositions(page)).slice(1)).toEqual(untouched.slice(1))
  })

  test('an error message under a line pushes the line below; gone, the line returns', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    await placeLines(page)
    const placed = await bodyPositions(page)
    const gross = bodyNode(page, 'gross')
    const net = bodyNode(page, 'net')
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'item * rate' },
        update: {
          payload: { type: 'Panic', message: 'Type error in the sampled call', trace: [] },
        },
      },
    ])
    await frameStepper(frame(page)).first().getByRole('button', { name: 'Next call' }).click()
    await expect(gross.locator('.GraphNodeMessage')).toContainText('Type error')
    await expect.poll(() => covers(gross, net)).toBe(false)
    expect((await bodyPositions(page))[1]!.y).toBeGreaterThan(placed[1]!.y)
    await mockFrameBodyValues(page, [
      { expression: { binding: 'result', expr: 'item * rate' }, update: {} },
    ])
    await frameStepper(frame(page)).first().getByRole('button', { name: 'Previous call' }).click()
    await expect(gross.locator('.GraphNodeMessage')).toHaveCount(0)
    await expect.poll(() => bodyPositions(page)).toEqual(placed)
  })
})

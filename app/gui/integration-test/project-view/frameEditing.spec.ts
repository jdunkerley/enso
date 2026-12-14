/**
 * @file Editing inside an open function frame (spec:
 * `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`, first part): the lines of
 * the lambda are selected, moved, edited, connected, deleted and copied as any node.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'
import {
  frameBodyNodes as bodyNodes,
  functionFrame as frame,
  frameInputs,
  frameStepper,
  selectedNodes,
} from 'integration-test/project-view/locate'
import { TEXT } from '../actions'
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

test.describe('the frame’s node and the nodes around it', () => {
  /**
   * The bindings of the outside nodes drawn over the box of `host` and its open frame, as on
   * screen.
   */
  async function nodesOverFrame(page: Page, host: string) {
    return page.evaluate((host) => {
      const binding = (node: Element) => node.querySelector('.binding')?.textContent?.trim()
      const nodes = [...document.querySelectorAll('.GraphNode')]
      const hostNode = nodes.find((node) => binding(node) === host)!
      const frameBox = document.querySelector('[data-testid="function-frame"]')!
      const a = hostNode.getBoundingClientRect()
      const b = frameBox.getBoundingClientRect()
      const box = {
        left: Math.min(a.left, b.left),
        top: Math.min(a.top, b.top),
        right: Math.max(a.right, b.right),
        bottom: Math.max(a.bottom, b.bottom),
      }
      return nodes
        .filter(
          (node) => node !== hostNode && node.getAttribute('data-testid') !== 'frame-body-node',
        )
        .filter((node) => {
          const r = node.getBoundingClientRect()
          return (
            r.left < box.right && box.left < r.right && r.top < box.bottom && box.top < r.bottom
          )
        })
        .map((node) => binding(node) ?? node.textContent)
    }, host)
  }

  test('the host dragged away and back leaves no node over its frame', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const codeBefore = await moduleCode(page)
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeHidden()
    expect(await nodesOverFrame(page, 'result')).toEqual([])
    const host = editorPage.locateNodes('result')
    const start = await boxOf(host)
    await dragBy(page, host.locator('.grab-handle'), 300, 0)
    await expect.poll(async () => (await boxOf(host)).x).toBeGreaterThan(start.x + 250)
    await dragBy(page, host.locator('.grab-handle'), -300, 0)
    await expect.poll(async () => (await boxOf(host)).x).toBeLessThan(start.x + 50)
    await expect.poll(() => nodesOverFrame(page, 'result')).toEqual([])
    // A move changes no code.
    expect(await moduleCode(page)).toBe(codeBefore)
  })

  test('a node dropped onto an open frame is moved out of it', async ({ editorPage, page }) => {
    await editorPage
    await openFrame(page)
    const codeBefore = await moduleCode(page)
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeHidden()
    const late = editorPage.locateNodes('late')
    const frameBox = await boxOf(frame(page).first())
    const lateBox = await boxOf(late)
    // Its grab handle onto the middle of the frame.
    const handle = await boxOf(late.locator('.grab-handle'))
    await dragBy(
      page,
      late.locator('.grab-handle'),
      frameBox.x + frameBox.width / 2 - (handle.x + handle.width / 2),
      frameBox.y + frameBox.height / 2 - (handle.y + handle.height / 2),
    )
    await expect.poll(async () => (await boxOf(late)).y).not.toBeCloseTo(lateBox.y, 0)
    await expect.poll(() => nodesOverFrame(page, 'result')).toEqual([])
    expect(await moduleCode(page)).toBe(codeBefore)
  })

  /** Whether two page boxes overlap. */
  function overlap(a: Box, b: Box) {
    return (
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    )
  }
  type Box = Awaited<ReturnType<typeof boxOf>>

  test('the host dropped down onto nodes: closing its frame lets home every node it does not cover', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    const names = ['total', 'late', 'folded']
    const nodes = names.map((name) => editorPage.locateNodes(name))
    const boxes = () => Promise.all(nodes.map(boxOf))
    // Where the user left them: the frame opened by hand pushes them, as their homes.
    const homes = await boxes()
    await openFrame(page)
    const host = editorPage.locateNodes('result')
    const start = await boxOf(host)
    await dragBy(page, host.locator('.grab-handle'), 0, 420)
    await expect.poll(async () => (await boxOf(host)).y).toBeGreaterThan(start.y + 400)
    await expect.poll(() => nodesOverFrame(page, 'result')).toEqual([])
    const dropped = await boxes()
    await locate.frameToggle(host).click()
    await expect(bodyNodes(page)).toHaveCount(0)
    const closedHost = await boxOf(host)
    // Every node whose home the closed host does not cover is back home; none is under the host.
    const free = homes.map((home) => !overlap(home, closedHost))
    expect(free.filter(Boolean).length).toBeGreaterThan(0)
    await expect
      .poll(async () =>
        (await boxes()).flatMap((box, i) =>
          free[i] ? [Math.round(box.x - homes[i]!.x), Math.round(box.y - homes[i]!.y)] : [],
        ),
      )
      .toEqual(free.flatMap((isFree) => (isFree ? [0, 0] : [])))
    for (const box of await boxes()) expect(overlap(box, closedHost)).toBe(false)
    // Undo takes back the closing alone: the frame and the nodes below it are as after the drop.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(4)
    await expect
      .poll(async () => (await boxes()).map((box, i) => Math.round(box.y - dropped[i]!.y)))
      .toEqual(names.map(() => 0))
  })

  test('a node created from the host’s output on its frame’s empty area is put below the frame', async ({
    editorPage,
    page,
  }) => {
    await editorPage
    await openFrame(page)
    const nodeCount = await locate.graphNode(page).count()
    // From the host's output port, its band on the frame's bottom edge, to the frame's empty area.
    const frameBox = await boxOf(frame(page).first())
    const port = { x: frameBox.x + frameBox.width / 2, y: frameBox.y + frameBox.height + 10 }
    const empty = await frameEmptyPoint(page)
    await page.mouse.move(5, 5)
    await page.mouse.move(port.x, port.y)
    await page.mouse.down()
    await page.mouse.move(empty.x, empty.y, { steps: 10 })
    await page.mouse.up()
    const input = locate.componentBrowserInput(page)
    await expect(input).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    // The source, `result.`, is kept in front of what is typed.
    await page.keyboard.insertText('length')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(locate.graphNode(page)).toHaveCount(nodeCount + 1)
    // A main-graph node: drawn below the frame, not over it.
    await expect.poll(() => nodesOverFrame(page, 'result')).toEqual([])
    expect(await moduleCode(page)).toMatch(/\n {4}\w+ = result\.length\n/)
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
      await frameReady(page, 3)
      const step = bodyNode(page, 'step')
      await step.locator('.grab-handle').click()
      await step.locator('.grab-handle').click({ button: 'right' })
      await page.getByTestId('contextMenu').getByText('Delete and Connect Around').click()
      await expect
        .poll(() => moduleCode(page))
        .toContain(
          '    result = prices.map item->\n        picked = case item of\n            item -> item + 1\n        picked\n',
        )
      await expect(bodyNodes(page)).toHaveCount(2)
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
    // The pointer over the graph, left of everything.
    await page.mouse.move(40, 400)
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

import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  dropMockExecutionContexts,
  mockCallSampleRefused,
  mockCallSampleRequests,
  restoreMockMainFile,
  setMockCallSampleDelay,
  setMockCallSampleFailed,
  setMockCallSampleTotal,
  setMockCallSamplingUnsupported,
  setMockMainFile,
  setMockOpenFrames,
} from 'integration-test/mock/lsHandler'
import {
  anyVisualization,
  frameBodyNodes as bodyNodes,
  containsFocus,
  functionFrame as frame,
  frameCallsNotReportedLabel,
  frameFailedChip,
  frameInputs,
  frameNotRunLabel,
  frameStepper,
  frameSummary,
  frameToggle,
  selectedNodes,
  toggleVisualizationButton,
} from 'integration-test/project-view/locate'
import { mockExpressionUpdate, mockMethodCallInfo } from './expressionUpdates'

/**
 * A lambda written as an argument opens into a read-only frame of nodes below its node (spec:
 * `docs/superpowers/specs/2026-12-10-function-frames-design.md`, delivery step 3).
 */
test.describe('Function frames', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    rate = 1.2',
            '    result = prices.map item->',
            '        gross = item * rate',
            '        gross.round',
            '    indexed = prices.map_with_index index-> item-> index * item',
            '    scaled = prices.map ((price) -> price * 2)',
            '',
          ].join('\n'),
        ),
    },
  })

  const ITEM_RATE = /item\s*\*\s*rate/

  test('a block lambda shows its parameters and steps; a one-line lambda stays as code', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await expect(frameSummary(result)).toHaveText('item -> 2 steps')
    await expect(result).not.toContainText('gross.round')
    await expect(frameToggle(result)).toBeVisible()

    const indexed = editorPage.locateNodes('indexed')
    await expect(frameSummary(indexed)).toHaveCount(0)
    await expect(indexed).toContainText(/index\s*->\s*item\s*->\s*index\s*\*\s*item/)
    await expect(frameToggle(indexed)).toBeVisible()
    await expect(frame(page)).toHaveCount(0)
  })

  test('open, step through the calls and close', async ({ editorPage, page }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()

    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(bodyNodes(page).nth(0)).toContainText('item')
    await expect(bodyNodes(page).nth(1)).toContainText('round')
    await expect(frameInputs(frame(page))).toHaveText(['item'])
    // Opening selects the first call.
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(1)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    await expect(stepper.getByRole('button', { name: 'Previous call' })).toBeDisabled()

    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(2)
    await expect(stepper).toContainText('call 2 of 3')

    // A typed number picks the call too.
    await stepper.getByTestId('frame-call').click()
    const typed = stepper.getByRole('spinbutton', { name: 'Call number' })
    await typed.fill('3')
    await typed.press('Enter')
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(3)
    await expect(stepper.getByRole('button', { name: 'Next call' })).toBeDisabled()

    // The body nodes are read-only: a click selects nothing and opens no editor.
    await bodyNodes(page).nth(0).click()
    await expect(selectedNodes(page)).toHaveCount(0)

    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(0)
    await expect(frame(page)).toHaveCount(0)
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(null)
    await expect(frameSummary(result)).toHaveText('item -> 2 steps')
  })

  test('a lambda in parentheses opens too, its parenthesised parameter is a chip', async ({
    editorPage,
    page,
  }) => {
    const scaled = editorPage.locateNodes('scaled')
    await frameToggle(scaled).click()
    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(frameInputs(frame(page))).toHaveText(['price'])
    // The engine is asked about the lambda itself.
    await expect.poll(() => mockCallSampleRequests.at(-1)?.call).toBe(1)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
  })

  test('a curried lambda has an input per parameter', async ({ editorPage, page }) => {
    const indexed = editorPage.locateNodes('indexed')
    await frameToggle(indexed).click()
    await expect(frameInputs(frame(page))).toHaveText(['index', 'item'])
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toContainText('index')
  })

  test('a body that never ran shows `not run`', async ({ editorPage, page }) => {
    setMockCallSampleTotal(0)
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameNotRunLabel(frame(page))).toHaveText('not run')
    await expect(frameStepper(frame(page))).toHaveCount(0)
    // Its body nodes show no value from an earlier run.
    await expect(bodyNodes(page).first()).toHaveClass(/frameNoValues/)
  })

  test('an engine without call sampling opens the frame with no stepper and does not dim the body', async ({
    editorPage,
    page,
  }) => {
    setMockCallSamplingUnsupported(true)
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect.poll(() => mockCallSampleRequests.length).toBeGreaterThan(0)
    await expect(frameCallsNotReportedLabel(frame(page))).toHaveText('calls not reported')
    await expect(frameStepper(frame(page))).toHaveCount(0)
    // No sample will come: the body nodes show what the engine sends, not a pending state.
    for (const node of await bodyNodes(page).all())
      await expect(node).not.toHaveClass(/frameNoValues/)
  })

  test('the failed calls are counted in a chip beside the stepper, clear of it', async ({
    editorPage,
    page,
  }) => {
    setMockCallSampleFailed(1)
    await frameToggle(editorPage.locateNodes('result')).click()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    const chip = frameFailedChip(frame(page))
    await expect(chip).toHaveText('1 failed')
    // Display only: it takes no pointer, and stepping goes on beside it.
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 2 of 3')
    await expect(chip).toHaveText('1 failed')
    const boxes = async () => ({
      stepper: (await stepper.boundingBox())!,
      chip: (await chip.boundingBox())!,
      frame: (await frame(page).boundingBox())!,
    })
    const { stepper: s, chip: c, frame: f } = await boxes()
    expect(c.x).toBeGreaterThanOrEqual(s.x + s.width)
    expect(c.x + c.width).toBeLessThanOrEqual(f.x + f.width)
    // The longest labels at the narrowest frame: a three-digit call and count.
    await stepper.getByTestId('frame-call').click()
    setMockCallSampleTotal(120)
    setMockCallSampleFailed(112)
    const typed = stepper.getByRole('spinbutton', { name: 'Call number' })
    await typed.fill('1')
    await typed.press('Enter')
    await expect(chip).toHaveText('112 failed')
    const wide = await boxes()
    expect(wide.chip.x).toBeGreaterThanOrEqual(wide.stepper.x + wide.stepper.width)
    expect(wide.chip.x + wide.chip.width).toBeLessThanOrEqual(wide.frame.x + wide.frame.width)
  })

  test('the failed chip stays, dimmed, while the answer to a step is awaited', async ({
    editorPage,
    page,
  }) => {
    setMockCallSampleFailed(1)
    await frameToggle(editorPage.locateNodes('result')).click()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    const chip = frameFailedChip(frame(page))
    await expect(chip).toHaveText('1 failed')
    await expect(chip).toHaveCSS('opacity', '1')
    setMockCallSampleDelay(1500)
    await stepper.getByRole('button', { name: 'Next call' }).click()
    // The answer is out: the stepper has no sample yet, and the count is still there.
    await expect(chip).toHaveText('1 failed')
    await expect(chip).not.toHaveCSS('opacity', '1')
    await expect(stepper).toContainText('call 2 of 3')
    await expect(chip).toHaveCSS('opacity', '1')
    await expect(chip).toHaveText('1 failed')
  })

  test('a count cut short by a failing call does not move the chosen call', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 3 of 3')
    // The lambda is being edited: its body fails on the first call, and the engine counts one.
    setMockCallSampleTotal(1)
    setMockCallSampleFailed(1)
    await stepper.getByRole('button', { name: 'Previous call' }).click()
    await expect(stepper).toContainText('call 1 of 1')
    await page.waitForTimeout(500)
    // Still the call chosen (2), not clamped to the one the count stopped at.
    expect(mockCallSampleRequests.map((request) => request.call).at(-1)).toBe(2)
    setMockCallSampleTotal(3)
    setMockCallSampleFailed(0)
  })

  test('no chip while no call failed', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await expect(frameFailedChip(frame(page))).toHaveCount(0)
  })

  test('hover works in a body node, editing does not', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const node = bodyNodes(page).nth(0)
    await expect(node).toContainText(ITEM_RATE)
    const port = node.getByText('rate', { exact: true })
    // Hover reaches the widgets: ports highlight, tooltips show.
    await port.hover({ timeout: 3000 })
    await expect.poll(() => port.evaluate((el) => el.matches(':hover'))).toBe(true)

    // But nothing edits the lambda, drags the node or selects it.
    const before = await node.boundingBox()
    await port.click()
    await port.dblclick()
    await page.keyboard.type('x')
    await page.mouse.down()
    await page.mouse.move((before?.x ?? 0) + 150, (before?.y ?? 0) + 80, { steps: 5 })
    await page.mouse.up()
    await expect(node).toContainText(ITEM_RATE)
    await expect(selectedNodes(page)).toHaveCount(0)
    expect(await node.boundingBox()).toEqual(before)
    await expect(bodyNodes(page)).toHaveCount(2)
  })
})

test.describe('Function frames: editing widgets', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    result = prices.map item->',
            '        label = "abc"',
            '        label + item.to_text',
            '',
          ].join('\n'),
        ),
    },
  })

  test('the widgets of a body node take no editing input', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const node = bodyNodes(page).nth(0)
    await expect(node).toContainText('abc')
    const text = node.getByText('abc')
    await text.click()
    await text.dblclick()
    await page.keyboard.type('xyz')
    await page.keyboard.press('Enter')
    await expect(node).toContainText('abc')
    await expect(node).not.toContainText('xyz')
    expect(await containsFocus(bodyNodes(page))).toBe(false)
    await expect(selectedNodes(page)).toHaveCount(0)
  })
})

test.describe('Function frames: keyboard', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    result = prices.map item->',
            '        double = item * 2',
            '        double + 1',
            '',
          ].join('\n'),
        ),
    },
  })

  test('Tab does not reach an editing widget of a body node, and typing changes nothing', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    // The number is an input: its value is not text.
    const number = body.nth(0).getByRole('textbox')
    await expect(number).toHaveValue('2')
    const insideBody = () => containsFocus(body)
    // Walk the whole tab order twice, typing at every stop.
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab')
      expect(await insideBody()).toBe(false)
      await page.keyboard.type('7')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Backspace')
    }
    await page.keyboard.press('Enter')
    await expect(number).toHaveValue('2')
    await expect(body.nth(1).getByRole('textbox')).toHaveValue('1')
    await expect(body.nth(0)).toContainText('item')
    await expect(body).toHaveCount(2)
  })
})

test.describe('Function frames: layout', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    result = prices.map item->',
            '        gross = Data.read',
            '        gross.round',
            '    after = 42',
            '',
          ].join('\n'),
        ),
    },
  })

  /** The rectangles of `a` and `b` on the page, and whether they overlap. */
  async function overlap(a: Locator, b: Locator) {
    const boxA = await a.boundingBox()
    const boxB = await b.boundingBox()
    if (!boxA || !boxB) return { overlapsX: false, overlaps: false }
    const overlapsX = boxA.x < boxB.x + boxB.width && boxB.x < boxA.x + boxA.width
    const overlapsY = boxA.y < boxB.y + boxB.height && boxB.y < boxA.y + boxA.height
    return { overlapsX, overlaps: overlapsX && overlapsY }
  }

  test('a frame opened with a body visualization shown leaves the node below uncovered', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    // Show the first body node's visualization from its menu.
    await body.nth(0).hover()
    await toggleVisualizationButton(body.nth(0)).click()
    await expect(anyVisualization(body.nth(0))).toBeVisible()
    await expect.poll(async () => (await overlap(frame(page), after)).overlaps).toBe(false)

    // Closed, then opened again: the frame opens at an estimate (its body nodes are not measured
    // yet, nor their visualizations counted), then grows to its measured size.
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(0)
    await frameToggle(result).click()
    await expect(anyVisualization(body.nth(0))).toBeVisible()
    // The node below is in the frame's column, so a frame that grew over it would cover it.
    expect((await overlap(frame(page), after)).overlapsX).toBe(true)
    await expect.poll(async () => (await overlap(frame(page), after)).overlaps).toBe(false)
    // And it stays clear once everything has settled.
    await page.waitForTimeout(1000)
    expect((await overlap(frame(page), after)).overlaps).toBe(false)
  })

  /** The rectangle of `target` on the page; it must be drawn. */
  async function box(target: Locator) {
    const rect = await target.boundingBox()
    expect(rect, 'drawn').not.toBeNull()
    return rect!
  }

  test('the frame is attached to its node: the node sits on its top edge, at its left', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    const node = await box(result)
    const frameBox = await box(frame(page))
    // The frame's top edge runs through the node: no gap between them.
    expect(frameBox.y).toBeGreaterThan(node.y)
    expect(frameBox.y).toBeLessThan(node.y + node.height)
    // Its left edge lines up with the node's, and the node does not hang off its right.
    expect(Math.abs(frameBox.x - node.x)).toBeLessThanOrEqual(4)
    expect(frameBox.x + frameBox.width).toBeGreaterThan(node.x + node.width)
    // The frame's content starts below the node.
    expect((await box(frameStepper(frame(page)))).y).toBeGreaterThanOrEqual(node.y + node.height)
    expect((await overlap(result, frameInputs(frame(page)).first())).overlaps).toBe(false)
    // The node is drawn above the frame's border and tint: where both are, the node is on top. The
    // frame takes no pointer events, so it is made to for the probe.
    const nodeOnTop = await frame(page).evaluate(
      (frameElement, { x, y }) => {
        const el = frameElement as HTMLElement
        const before = el.style.pointerEvents
        el.style.pointerEvents = 'auto'
        try {
          const top = document.elementFromPoint(x, y)
          return top != null && !el.contains(top) && top.closest('.GraphNode') != null
        } finally {
          el.style.pointerEvents = before
        }
      },
      { x: node.x + node.width / 2, y: node.y + node.height - 4 },
    )
    expect(nodeOnTop).toBe(true)
  })

  test('an error message of the host hangs below its frame, whenever it appears or goes', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.waitForTimeout(700)
    const quiet = await box(frame(page))
    const afterQuiet = (await box(after)).y

    // The host's call fails: its message hangs below the frame, which stays attached to the node.
    await mockExpressionUpdate(page, 'result', {
      payload: { type: 'Panic', message: 'Type error: expected `that` to be Number', trace: [] },
    })
    const message = result.locator('.GraphNodeMessage')
    await expect(message).toBeVisible()
    await expect
      .poll(async () => (await box(message)).y)
      .toBeGreaterThanOrEqual(quiet.y + quiet.height)
    expect(await box(frame(page))).toEqual(quiet)
    expect((await overlap(message, frame(page))).overlaps).toBe(false)
    // The nodes below made room for the message.
    await expect.poll(async () => (await overlap(message, after)).overlaps).toBe(false)
    const messageBox = await box(message)
    expect((await box(after)).y).toBeGreaterThanOrEqual(messageBox.y + messageBox.height)

    // The message goes: what it pushed comes back.
    await mockExpressionUpdate(page, 'result', { payload: { type: 'Value' } })
    await expect(message).toHaveCount(0)
    expect(await box(frame(page))).toEqual(quiet)
    await expect.poll(async () => (await box(after)).y).toBe(afterQuiet)
  })

  test("the host's own visualization hangs below its frame and its message", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.waitForTimeout(700)
    const afterQuiet = (await box(after)).y

    await result.hover()
    await toggleVisualizationButton(result).click()
    const visualization = anyVisualization(result)
    await expect(visualization).toBeVisible()
    const frameBox = await box(frame(page))
    const below = async (target: Locator, y: number) => (await box(target)).y >= y
    await expect.poll(() => below(visualization, frameBox.y + frameBox.height)).toBe(true)
    expect((await overlap(visualization, frame(page))).overlaps).toBe(false)
    // The node below made room for the visualization.
    await expect.poll(async () => (await overlap(visualization, after)).overlaps).toBe(false)
    expect((await overlap(frame(page), after)).overlaps).toBe(false)

    // With a message too: the frame, then the message, then the visualization.
    await mockExpressionUpdate(page, 'result', {
      payload: { type: 'Panic', message: 'Type error: expected `that` to be Number', trace: [] },
    })
    const message = result.locator('.GraphNodeMessage')
    await expect(message).toBeVisible()
    const messageBox = await box(message)
    expect(messageBox.y).toBeGreaterThanOrEqual(frameBox.y + frameBox.height)
    await expect.poll(() => below(visualization, messageBox.y + messageBox.height)).toBe(true)
    expect((await overlap(message, visualization)).overlaps).toBe(false)
    await expect.poll(async () => (await overlap(visualization, after)).overlaps).toBe(false)
    expect((await overlap(message, after)).overlaps).toBe(false)

    // Hidden again, and the message gone: the node below returns.
    await mockExpressionUpdate(page, 'result', { payload: { type: 'Value' } })
    await expect(message).toHaveCount(0)
    await result.hover()
    await toggleVisualizationButton(result).click()
    await expect(visualization).toHaveCount(0)
    await expect.poll(async () => (await box(after)).y).toBe(afterQuiet)
  })

  test('a frame, with its controls, is drawn above the edges', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    // The paint order of a node of the page: the z-index of the stacking context it is in.
    const layerOf = (target: Locator) =>
      target.evaluate((element) => {
        for (let el: Element | null = element; el; el = el.parentElement) {
          const style = getComputedStyle(el)
          if (style.position !== 'static' && style.zIndex !== 'auto') return Number(style.zIndex)
        }
        return 0
      })
    const edges = await page
      .locator('.overlay.behindNodes')
      .first()
      .evaluate((el) => Number(getComputedStyle(el).zIndex))
    expect(await layerOf(frameStepper(frame(page)))).toBeGreaterThan(edges)
    expect(await layerOf(frameInputs(frame(page)).first())).toBeGreaterThan(edges)
    expect(await layerOf(frame(page))).toBeGreaterThan(edges)
  })

  test('the message of a body node is inside the frame, clear of the output port', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await mockExpressionUpdate(
      page,
      { binding: 'result', expr: 'Data.read' },
      {
        payload: {
          type: 'Panic',
          message: 'Type error: expected `that` to be Number, but got Text.',
          trace: [],
        },
      },
    )
    const message = body.nth(0).locator('.GraphNodeMessage')
    await expect(message).toBeVisible()
    await page.waitForTimeout(700)
    const inside = async () => {
      const box = (await message.boundingBox())!
      const frameBox = (await frame(page).boundingBox())!
      return {
        right: box.x + box.width <= frameBox.x + frameBox.width,
        bottom: box.y + box.height <= frameBox.y + frameBox.height,
      }
    }
    await expect.poll(inside).toEqual({ right: true, bottom: true })
    // The second line starts below the message, and the nodes below are clear of the frame.
    const messageBox = (await message.boundingBox())!
    expect((await body.nth(1).boundingBox())!.y).toBeGreaterThanOrEqual(
      messageBox.y + messageBox.height,
    )
    await expect.poll(async () => (await overlap(frame(page), after)).overlaps).toBe(false)
  })

  test('stepping keeps the frame and its neighbours where they are while the answer is awaited', async ({
    editorPage,
    page,
  }) => {
    // Longer than a frame waits before it shrinks: a frame that shrank meanwhile would be laid out.
    setMockCallSampleDelay(1200)
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    // The engine says what `Data.read` calls: its widgets show the argument not applied, so the
    // node is laid out from that information.
    const narrow = (await body.nth(0).boundingBox())!.width
    await mockMethodCallInfo(
      page,
      { binding: 'result', expr: 'Data.read' },
      {
        methodPointer: {
          module: 'Standard.Base.Data',
          definedOnType: 'Standard.Base.Data',
          name: 'read',
        },
        notAppliedArguments: [0, 1, 2],
      },
    )
    await expect.poll(async () => (await body.nth(0).boundingBox())!.width).toBeGreaterThan(narrow)
    // Settled: the frame has grown and pushed what is below.
    await page.waitForTimeout(1000)
    const boxes = async () => ({
      body: await body.nth(0).boundingBox(),
      frame: await frame(page).boundingBox(),
      after: await after.boundingBox(),
    })
    const before = await boxes()

    await stepper.getByRole('button', { name: 'Next call' }).click()
    // While call 2 is awaited (the body pending), and once it has come, nothing moves or resizes.
    for (let i = 0; i < 15; i++) {
      expect(await boxes()).toEqual(before)
      await page.waitForTimeout(100)
    }
    await expect(stepper).toContainText('call 2 of 3')
    await page.waitForTimeout(700)
    expect(await boxes()).toEqual(before)
  })

  test('a body visualization is not shown while the answer to a step is awaited', async ({
    editorPage,
    page,
  }) => {
    setMockCallSampleDelay(1200)
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    await body.nth(0).hover()
    await toggleVisualizationButton(body.nth(0)).click()
    await expect(anyVisualization(body.nth(0))).toBeVisible()
    const frameBox = await frame(page).boundingBox()
    // It would show call 1's data under call 2: hidden until call 2 is answered.
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(anyVisualization(body.nth(0))).toHaveCount(0)
    expect(await frame(page).boundingBox()).toEqual(frameBox)
    await expect(stepper).toContainText('call 2 of 3')
    await expect(anyVisualization(body.nth(0))).toBeVisible()
    expect(await frame(page).boundingBox()).toEqual(frameBox)
  })
})

/**
 * The engine selects calls only on a context that exists and has had its stack pushed (the mock is
 * strict about that: it refuses a request earlier), so the IDE must send the selection of a frame
 * that was open when the project was loaded only then, and again for a context made anew.
 */
test.describe('Function frames: selections and the execution context', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      // `result` has its frame saved open, as a reopened project has it.
      local: () => {
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    result = prices.map item->',
            '        gross = item * 2',
            '        gross.round',
            '',
          ].join('\n'),
        )
        setMockOpenFrames([{ binding: 'result', call: 2 }])
      },
    },
  })

  test('a frame open at load gets its samples once the context is ready', async ({
    editorPage,
    page,
  }) => {
    await expect(bodyNodes(page)).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 2 of 3')
    await expect(stepper.getByRole('button', { name: 'Next call' })).toBeEnabled()
    await expect(stepper.getByRole('button', { name: 'Previous call' })).toBeEnabled()
    // Nothing was sent too early.
    expect(mockCallSampleRefused).toEqual([])
    expect(mockCallSampleRequests.at(-1)?.call).toBe(2)
    await expect(frameSummary(editorPage.locateNodes('result'))).toHaveCount(0)
  })

  test('a context made anew is told the selection again', async ({ editorPage, page }) => {
    await expect(editorPage.locateNodes('result')).toBeVisible()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 2 of 3')
    const before = mockCallSampleRequests.length
    // The engine forgets its contexts; the next request finds none and the IDE creates it again.
    dropMockExecutionContexts()
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 3 of 3')
    expect(mockCallSampleRequests.length).toBeGreaterThan(before)
    expect(mockCallSampleRequests.at(-1)?.call).toBe(3)
    // The only refusal is the one the dropped context deserved; none is for an empty stack.
    expect(mockCallSampleRefused.every(({ reason }) => reason === 'no such context')).toBe(true)
  })
})

/**
 * The host's value leaves from the frame's output port (delivery step 3): no edge from the host
 * runs through the frame, and the port takes the interactions of the host's output.
 */
test.describe('Function frames: the host edge', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    rate = 1.2',
            '    result = prices.map item->',
            '        gross = item * rate',
            '        gross.round',
            '    total = result.sum',
            '    other = result.length',
            '',
          ].join('\n'),
        ),
    },
  })

  interface Point {
    x: number
    y: number
  }

  /** The points (in page coordinates) of every edge from `from` to `to`, start first. */
  async function edgePoints(page: Page, from: Locator, to: Locator): Promise<Point[][]> {
    const sourceId = await from.getAttribute('data-node-id')
    const targetId = await to.getAttribute('data-node-id')
    return await page
      .locator(`.GraphEdge[data-source-node-id="${sourceId}"][data-target-node-id="${targetId}"]`)
      .evaluateAll((groups) =>
        groups.map((group) => {
          const path = group.querySelector('path')!
          const matrix = path.getScreenCTM()!
          const length = path.getTotalLength()
          const points: Point[] = []
          for (let i = 0; i <= 100; i++) {
            const p = path.getPointAtLength((length * i) / 100).matrixTransform(matrix)
            points.push({ x: p.x, y: p.y })
          }
          return points
        }),
      )
  }

  /** How far from the port's centre (10px wide) an edge may start, on the side it leaves from. */
  const PORT_REACH = 12

  const center = (box: { x: number; y: number; width: number; height: number }) => ({
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  })

  test('every edge leaves from the frame’s output port, none runs through the frame', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const nodeBox = (await result.boundingBox())!
    // Closed: the edge starts at the node.
    for (const name of ['total', 'other']) {
      const [closed] = await edgePoints(page, result, editorPage.locateNodes(name))
      expect(closed?.[0]!.y).toBeGreaterThan(nodeBox.y)
      expect(closed![0]!.y).toBeLessThanOrEqual(nodeBox.y + nodeBox.height + 1)
    }

    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(1)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const frameBox = (await frame(page).boundingBox())!
    const port = center((await frame(page).getByTestId('frame-output-port').boundingBox())!)
    // The port is at the bottom of the frame.
    expect(port.y).toBeGreaterThan(frameBox.y + frameBox.height - 12)
    for (const name of ['total', 'other']) {
      const edges = await edgePoints(page, result, editorPage.locateNodes(name))
      expect(edges).toHaveLength(1)
      const points = edges[0]!
      // An edge leaving sideways starts on the port's side: within its width of the centre.
      expect(Math.abs(points[0]!.x - port.x)).toBeLessThanOrEqual(PORT_REACH)
      expect(Math.abs(points[0]!.y - port.y)).toBeLessThanOrEqual(PORT_REACH)
      // Nothing of it above the port lies inside the frame.
      for (const p of points) {
        const insideFrame =
          p.x > frameBox.x + 1 &&
          p.x < frameBox.x + frameBox.width - 1 &&
          p.y > frameBox.y + 1 &&
          p.y < port.y - 6
        expect(insideFrame, `${name}: (${p.x}, ${p.y}) is inside the frame`).toBe(false)
      }
    }
    // Closed again, back at the node.
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(0)
    const [again] = await edgePoints(page, result, editorPage.locateNodes('total'))
    expect(again![0]!.y).toBeLessThanOrEqual(nodeBox.y + nodeBox.height + 1)
  })

  test('the port highlights on hover and a new edge is dragged out of it', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    const port = frame(page).getByTestId('frame-output-port')
    await expect(port).not.toHaveAttribute('data-hovered', 'true')
    await port.hover()
    await expect(port).toHaveAttribute('data-hovered', 'true')

    const start = center((await port.boundingBox())!)
    await page.mouse.down()
    await page.mouse.move(start.x + 150, start.y + 20, { steps: 5 })
    const dragged = page.getByTestId('mouse-edited-edge')
    await expect(dragged).toBeAttached()
    const edgeStart = await dragged
      .locator('path')
      .first()
      .evaluate((path: SVGPathElement) => {
        const p = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!)
        return { x: p.x, y: p.y }
      })
    expect(Math.abs(edgeStart.x - start.x)).toBeLessThanOrEqual(PORT_REACH)
    expect(Math.abs(edgeStart.y - start.y)).toBeLessThanOrEqual(PORT_REACH)
    // The body is read-only: no node of the frame offers an output port.
    await expect(bodyNodes(page)).toHaveCount(2)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(dragged).toBeAttached({ attached: false })
  })
})

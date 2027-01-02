import { waitForAnimationsToSettle } from 'integration-test/accessibility'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  clearMockExecutionContexts,
  mockCallSampleCall,
  mockCallSampleRefused,
  mockCallSampleRequests,
  mockExecutionCounts,
  mockRequestLog,
  mockSlotLog,
  restoreMockMainFile,
  setMockBodyVisualization,
  setMockCallSampleDelay,
  setMockCallSampleFailed,
  setMockCallSamplesFeatureMissing,
  setMockCallSampleStatus,
  setMockCallSampleTotal,
  setMockCallSamplingUnsupported,
  setMockMainFile,
  setMockOpenFrames,
  visualizationSlotsOf,
} from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'
import {
  anyVisualization,
  frameBodyNodes as bodyNodes,
  componentBrowser,
  functionFrame as frame,
  frameCallsNotReportedLabel,
  frameFailedChip,
  frameInputs,
  frameNotFoundLabel,
  frameNotRunLabel,
  frameReturn,
  frameStepper,
  frameSummary,
  frameToggle,
  resizeHandle,
  selectedNodes,
  toggleVisualizationButton,
  transitioningParts,
} from 'integration-test/project-view/locate'
import { mockExpressionUpdate, mockFrameBodyValues, mockMethodCallInfo } from './expressionUpdates'
import { DELETE_KEY } from './keyboard'

/** The gap between two parameter chips in the node's row (`WidgetFunctionFrame.vue`), in px at scale 1. */
const CHIP_GAP = 6
/** The gap above the `return` chip (`frameLayout.ts`): it is docked on the frame's bottom edge. */
const RETURN_GAP = 80
/** The height of an input chip (`FrameInputChip.vue`, 24px with its border) in scene px. */
const CHIP_HEIGHT = 24

/** The module's code, read from the code editor (opened if needed). */
async function codeOf(page: Page): Promise<string> {
  if (!(await page.locator('.CodeEditor').isVisible())) {
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeVisible()
  }
  return page.evaluate(() => (window as any).__codeEditorApi.textContent())
}

/**
 * A lambda written as an argument opens into a frame of nodes below its node (spec:
 * `docs/superpowers/specs/2026-12-10-function-frames-design.md`, delivery step 3). Editing inside
 * it is in `frameEditing.spec.ts`.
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
    await expect(frameInputs(result)).toHaveText(['item'])
    // Opening selects the first call.
    await expect.poll(() => mockCallSampleCall()).toBe(1)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    await expect(stepper.getByRole('button', { name: 'Previous call' })).toBeDisabled()

    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect.poll(() => mockCallSampleCall()).toBe(2)
    await expect(stepper).toContainText('call 2 of 3')

    // A typed number picks the call too.
    await stepper.getByTestId('frame-call').click()
    const typed = stepper.getByRole('spinbutton', { name: 'Call number' })
    await typed.fill('3')
    await typed.press('Enter')
    await expect.poll(() => mockCallSampleCall()).toBe(3)
    await expect(stepper.getByRole('button', { name: 'Next call' })).toBeDisabled()

    // A click on a body node selects it, as on any node, and opens no editor.
    await bodyNodes(page).nth(0).click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await expect(componentBrowser(page)).toBeHidden()

    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(0)
    await expect(frame(page)).toHaveCount(0)
    await expect.poll(() => mockCallSampleCall()).toBe(null)
    await expect(frameSummary(result)).toHaveText('item -> 2 steps')
  })

  test('undoing the opening of a frame closes it, whatever calls were stepped through since', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 2 of 3')
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 3 of 3')
    // The calls are view state, not steps of the undo stack: one undo undoes the opening.
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(frame(page)).toHaveCount(0)
    await expect(frameSummary(result)).toHaveText('item -> 2 steps')
    // And redo opens it again, on the call the frame was left at.
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect(frame(page)).toHaveCount(1)
    await expect(frameStepper(frame(page))).toContainText('call 3 of 3')
  })

  test('a lambda in parentheses opens too, its parenthesised parameter is a chip', async ({
    editorPage,
    page,
  }) => {
    const scaled = editorPage.locateNodes('scaled')
    await frameToggle(scaled).click()
    await expect(frame(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(frameInputs(scaled)).toHaveText(['price'])
    // The engine is asked about the lambda itself.
    await expect.poll(() => mockCallSampleCall()).toBe(1)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
  })

  test('a curried lambda has an input per parameter', async ({ editorPage, page }) => {
    const indexed = editorPage.locateNodes('indexed')
    await frameToggle(indexed).click()
    await expect(frameInputs(indexed)).toHaveText(['index', 'item'])
    await expect(bodyNodes(page)).toHaveCount(1)
    await expect(bodyNodes(page)).toContainText('index')
  })

  test("the chips of a curried lambda sit in the node's row with the same gap at any zoom", async ({
    editorPage,
    page,
  }) => {
    const indexed = editorPage.locateNodes('indexed')
    await frameToggle(indexed).click()
    const chips = frameInputs(indexed)
    await expect(chips).toHaveText(['index', 'item'])
    // In scene units: the page is scaled by the zoom, so the chip's height (24) gives the scale.
    const gap = async () => {
      const first = (await chips.nth(0).boundingBox())!
      const second = (await chips.nth(1).boundingBox())!
      return (second.x - (first.x + first.width)) / (first.height / CHIP_HEIGHT)
    }
    await expect.poll(gap).toBeGreaterThanOrEqual(CHIP_GAP - 0.5)
    await expect.poll(gap).toBeLessThanOrEqual(CHIP_GAP + 0.5)
    // Zoomed out, the same.
    await page.keyboard.down('Control')
    await page.mouse.move(600, 300)
    await page.mouse.wheel(0, 400)
    await page.keyboard.up('Control')
    await page.waitForTimeout(500)
    await expect.poll(gap).toBeGreaterThanOrEqual(CHIP_GAP - 0.5)
    await expect.poll(gap).toBeLessThanOrEqual(CHIP_GAP + 0.5)
  })

  test('a body that never ran shows `not run`', async ({ editorPage, page }) => {
    setMockCallSampleTotal(0)
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameNotRunLabel(frame(page))).toHaveText('not run')
    await expect(frameStepper(frame(page))).toHaveCount(0)
    // Quiet like the picker: in the picker's place, with no background of its own.
    const label = await frameNotRunLabel(frame(page)).boundingBox()
    const frameBox = (await frame(page).boundingBox())!
    expect(label!.x + label!.width).toBeLessThanOrEqual(frameBox.x + frameBox.width - 8)
    expect(
      await frameNotRunLabel(frame(page)).evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe('rgba(0, 0, 0, 0)')
    // The return chip is dimmed with the rest.
    await expect(frameReturn(frame(page))).toHaveCSS('opacity', '0.55')
    // Its body nodes show no value from an earlier run.
    await expect(bodyNodes(page).first()).toHaveAttribute('data-no-values')
  })

  /** The lambda the open frame asks the engine about. */
  const sampledLambda = async () => {
    await expect
      .poll(() => mockCallSampleRequests.at(-1)?.selections[0]?.expressionId)
      .toBeDefined()
    return mockCallSampleRequests.at(-1)!.selections[0]!.expressionId
  }

  test('a lambda the run did not evaluate shows `not run`, and a new one is asked for later', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    setMockCallSampleStatus(await sampledLambda(), 'notEvaluated')
    await expect(frameNotRunLabel(frame(page))).toHaveText('not run')
    await expect(frameStepper(frame(page))).toHaveCount(0)
    await expect(bodyNodes(page).first()).toHaveAttribute('data-no-values')
    // The next run evaluates it: the stepper is back.
    setMockCallSampleStatus(await sampledLambda(), undefined)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await expect(frameNotRunLabel(frame(page))).toHaveCount(0)
  })

  test('a lambda the engine cannot find shows `not found`, quietly, in the picker place', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    setMockCallSampleStatus(await sampledLambda(), 'notFound')
    const label = frameNotFoundLabel(frame(page))
    await expect(label).toHaveText('not found')
    await expect(frameStepper(frame(page))).toHaveCount(0)
    // The frame stays open, with its body shown without values.
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(bodyNodes(page).first()).toHaveAttribute('data-no-values')
    // Like `not run`: no background of its own, inside the frame at the right.
    expect(await label.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgba(0, 0, 0, 0)',
    )
    const labelBox = (await label.boundingBox())!
    const frameBox = (await frame(page).boundingBox())!
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width - 8)
  })

  test("a body node shows the sampled call's value and its error from the snapshot", async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    // The engine's snapshot has a value for the second line and an error for the first.
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'item * rate' },
        update: {
          payload: { type: 'Panic', message: 'Type error in the sampled call', trace: [] },
        },
      },
      {
        expression: { binding: 'result', expr: 'gross.round' },
        update: { type: ['Standard.Base.Data.Numbers.Integer'] },
      },
    ])
    await expect(body.nth(0).locator('.GraphNodeMessage')).toContainText(
      'Type error in the sampled call',
    )
    await expect(body.nth(1)).not.toHaveAttribute('data-pending')
    await expect(body.nth(0)).not.toHaveAttribute('data-no-values')
    // A step is answered with a new snapshot: the same values, for the next call.
    await frameStepper(frame(page)).getByRole('button', { name: 'Next call' }).click()
    await expect(frameStepper(frame(page))).toContainText('call 2 of 3')
    await expect(body.nth(0).locator('.GraphNodeMessage')).toContainText(
      'Type error in the sampled call',
    )
    // The next run fixes the first line: its error goes.
    await mockFrameBodyValues(page, [
      { expression: { binding: 'result', expr: 'item * rate' }, update: {} },
    ])
    await expect(body.nth(0).locator('.GraphNodeMessage')).toHaveCount(0)
  })

  test('a step gives a body node a new visualization slot, once the call is sampled', async ({
    editorPage,
    page,
  }) => {
    setMockCallSampleDelay(800)
    // The snapshot has a value for the first line, and none for the second (not run in the call).
    await mockFrameBodyValues(
      page,
      [{ expression: { binding: 'result', expr: 'item * rate' }, update: {} }],
      [{ expression: { binding: 'result', expr: 'gross.round' }, reason: 'notExecuted' }],
    )
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    const nodeId = (await body.nth(0).getAttribute('data-node-id'))!
    const unavailableId = (await body.nth(1).getAttribute('data-node-id'))!
    await expect.poll(() => visualizationSlotsOf(nodeId).length).toBeGreaterThan(0)
    // An expression with no value asks for no data: its slot would stay pending for ever.
    expect(visualizationSlotsOf(unavailableId)).toEqual([])
    const first = visualizationSlotsOf(nodeId)
    // A step: no slot while the call is awaited (its data would be call 1's), then a new one.
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect.poll(() => visualizationSlotsOf(nodeId).length).toBe(0)
    await expect(stepper).toContainText('call 2 of 3')
    await expect.poll(() => visualizationSlotsOf(nodeId).length).toBeGreaterThan(0)
    expect(visualizationSlotsOf(nodeId).filter((key) => first.includes(key))).toEqual([])
  })

  test('two calls deliver different data to a body visualization, and a late answer to the earlier call is not taken', async ({
    editorPage,
    page,
  }) => {
    // The engine evaluates a body visualization from the stored sample of the call.
    setMockBodyVisualization((call) => ({ shown: `data-of-call-${call}` }))
    setMockCallSampleDelay(600)
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await mockFrameBodyValues(page, [
      { expression: { binding: 'result', expr: 'item * rate' }, update: {} },
    ])
    await expect(stepper).toContainText('call 1 of 3')
    await body.nth(0).hover()
    await toggleVisualizationButton(body.nth(0)).click()
    await expect(anyVisualization(body.nth(0))).toContainText('data-of-call-1', { timeout: 15000 })
    // A step, and at once another: the answers come in order of the runs, the first under an older
    // revision than the selection by then. Only the call chosen last is shown, and never call 1's.
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 3 of 3')
    await expect(anyVisualization(body.nth(0))).toContainText('data-of-call-3', { timeout: 15000 })
    await expect(anyVisualization(body.nth(0))).not.toContainText('data-of-call-1')
    await expect(anyVisualization(body.nth(0))).not.toContainText('data-of-call-2')
    // Back to the first call: its data again.
    await stepper.getByRole('button', { name: 'Previous call' }).click()
    await stepper.getByRole('button', { name: 'Previous call' }).click()
    await expect(anyVisualization(body.nth(0))).toContainText('data-of-call-1', { timeout: 15000 })
  })

  test('a step sends one setCallSamples and moves the slots, and nothing that runs the program again', async ({
    editorPage,
    page,
  }) => {
    setMockBodyVisualization((call) => ({ shown: `data-of-call-${call}` }))
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await mockFrameBodyValues(page, [
      { expression: { binding: 'result', expr: 'item * rate' }, update: {} },
    ])
    await body.nth(0).hover()
    await toggleVisualizationButton(body.nth(0)).click()
    await expect(anyVisualization(body.nth(0))).toContainText('data-of-call-1', { timeout: 15000 })
    // Quiet: whatever the opening sent has been answered.
    await page.waitForTimeout(1500)
    const requestsBefore = mockRequestLog.length
    const slotsBefore = mockSlotLog.length
    const runsBefore = mockExecutionCounts.runs

    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(anyVisualization(body.nth(0))).toContainText('data-of-call-2', { timeout: 15000 })
    await page.waitForTimeout(1500)

    // To the language server, a step is one request: the new selection. The calls of the frame are
    // metadata (a metadata-only edit never executes: `ydoc-server`'s `nodeMetadata.test.ts`), and no
    // id map, recompute or edit goes with it.
    expect(mockRequestLog.slice(requestsBefore)).toEqual(['executionContext/setCallSamples'])
    // One run answers it.
    expect(mockExecutionCounts.runs - runsBefore).toBe(1)
    // The slots of the body's expressions are detached while the call is awaited and attached once
    // when it is answered: each slot detached is replaced by one, none churns twice.
    const ops = mockSlotLog.slice(slotsBefore)
    const attached = ops.filter((op) => op.op === 'attach')
    const detached = ops.filter((op) => op.op === 'detach')
    expect(attached.length).toBe(detached.length)
    expect(new Set(attached.map((op) => op.slot)).size).toBe(attached.length)
    // (A detached slot is gone, with the expression it was for: only the count is known.)
    expect(detached.length).toBeGreaterThan(0)
  })

  test('a failing body node shows what an ordinary node with the same panic shows', async ({
    editorPage,
    page,
  }) => {
    const panic = { type: 'Panic' as const, message: 'Type error in the call', trace: [] }
    // An ordinary node: the error bar, and its visualization when it is shown.
    const rate = editorPage.locateNodes('rate')
    await mockExpressionUpdate(page, 'rate', { payload: panic })
    await rate.hover()
    await toggleVisualizationButton(rate).click()
    await expect(rate.locator('.GraphNodeMessage')).toBeVisible()
    await expect(anyVisualization(rate)).toBeVisible()

    // A body node with the same panic in the sampled call: the same two things, no more.
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'item * rate' },
        // Another text: a node whose input fails with the same message shows only an icon.
        update: { payload: { ...panic, message: 'Type error in the sampled call' } },
      },
    ])
    await expect(body.nth(0).locator('.GraphNodeMessage')).toHaveCount(1)
    await body.nth(0).hover()
    await toggleVisualizationButton(body.nth(0)).click()
    await expect(anyVisualization(body.nth(0))).toHaveCount(1)
    await expect(body.nth(0).locator('.GraphNodeMessage')).toHaveCount(1)
  })

  test('a body node the call did not observe says why, on the node and in its visualization, with no spinner', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await mockFrameBodyValues(
      page,
      [{ expression: { binding: 'result', expr: 'item * rate' }, update: {} }],
      [{ expression: { binding: 'result', expr: 'gross.round' }, reason: 'tailCall' }],
    )
    const node = body.nth(1)
    await expect(node).toHaveAttribute('title', 'Value not observed (tail call)')
    await node.hover()
    await toggleVisualizationButton(node).click()
    await expect(anyVisualization(node)).toContainText('Value not observed (tail call)')
    await expect(anyVisualization(node).locator('.LoadingVisualization')).toHaveCount(0)
    // A value it did observe has no such text.
    await expect(body.nth(0)).not.toHaveAttribute('title', /.+/)
  })

  test('a body expression that did not run in the sampled call keeps the pending look', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await mockFrameBodyValues(
      page,
      [{ expression: { binding: 'result', expr: 'item * rate' }, update: {} }],
      [{ expression: { binding: 'result', expr: 'gross.round' }, reason: 'notExecuted' }],
    )
    await expect(body.nth(0)).not.toHaveAttribute('data-pending')
    await expect(body.nth(1)).toHaveAttribute('data-pending')
    // Not hidden like the body of a lambda that did not run: its siblings' values show.
    await expect(body.nth(1)).not.toHaveAttribute('data-no-values')
  })

  test('a frame whose body never ran is as tall as its content, though a body visualization is shown', async ({
    editorPage,
    page,
  }) => {
    setMockCallSampleTotal(0)
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await expect(frameNotRunLabel(frame(page))).toHaveText('not run')
    await body.nth(0).hover()
    await toggleVisualizationButton(body.nth(0)).click()
    await page.waitForTimeout(700)
    const box = async (target: Locator) => (await target.boundingBox())!
    const frameBox = await box(frame(page))
    const returnBox = await box(frameReturn(frame(page)))
    const lastBody = await box(body.nth(1))
    // Nothing is drawn, nothing is reserved: the `return` chip follows the last body node with the
    // usual gap, and the frame ends with it (it is docked on the frame's bottom edge).
    expect(returnBox.y - (lastBody.y + lastBody.height)).toBeLessThanOrEqual(RETURN_GAP + 4)
    expect(Math.abs(frameBox.y + frameBox.height - (returnBox.y + returnBox.height))).toBeLessThan(
      2,
    )
    await expect(anyVisualization(body.nth(0))).toHaveCount(0)
    // The visualization is on, only not drawn: once the lambda runs it has its room, and it gives
    // the room up again when it does not.
    setMockCallSampleTotal(3)
    setMockCallSampleStatus(await sampledLambda(), undefined)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await expect
      .poll(async () => (await box(frame(page))).height)
      .toBeGreaterThan(frameBox.height + 100)
    setMockCallSampleTotal(0)
    setMockCallSampleStatus(await sampledLambda(), undefined)
    await expect(frameNotRunLabel(frame(page))).toHaveText('not run')
    await expect.poll(async () => (await box(frame(page))).height).toBe(frameBox.height)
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
      await expect(node).not.toHaveAttribute('data-no-values')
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
      node: (await editorPage.locateNodes('result').boundingBox())!,
    })
    const { stepper: s, chip: c, frame: f } = await boxes()
    // Left of the picker, which is left of `return`, all on the bottom edge.
    expect(c.x + c.width).toBeLessThanOrEqual(s.x)
    expect(s.x + s.width).toBeLessThanOrEqual(f.x + f.width)
    expect(c.x).toBeGreaterThanOrEqual(f.x)
    // The longest labels at the narrowest frame: a three-digit call and count.
    await stepper.getByTestId('frame-call').click()
    setMockCallSampleTotal(120)
    setMockCallSampleFailed(112)
    const typed = stepper.getByRole('spinbutton', { name: 'Call number' })
    await typed.fill('1')
    await typed.press('Enter')
    await expect(chip).toHaveText('112 failed')
    const wide = await boxes()
    expect(wide.chip.x + wide.chip.width).toBeLessThanOrEqual(wide.stepper.x)
    expect(wide.stepper.x + wide.stepper.width).toBeLessThanOrEqual(wide.frame.x + wide.frame.width)
    // Docked on the bottom edge, in the order failed chip, picker, return.
    const returnBox = (await frameReturn(frame(page)).boundingBox())!
    expect(wide.stepper.x + wide.stepper.width).toBeLessThanOrEqual(returnBox.x)
    expect(wide.chip.x).toBeGreaterThanOrEqual(wide.frame.x)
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
    // The label says of the call chosen (2) that it did not run, not the nearest call there is.
    await expect(stepper).toContainText('call 2 not run')
    // The reason is beside it: the call that was counted failed (the chip is the entry's count).
    await expect(frameFailedChip(frame(page))).toHaveText('1 failed')
    await page.waitForTimeout(500)
    expect(mockCallSampleCall()).toBe(2)
    // Typing the one call there is picks it, though it is the call the count stopped at.
    await stepper.getByTestId('frame-call').click()
    const typed = stepper.getByRole('spinbutton', { name: 'Call number' })
    await typed.fill('1')
    await typed.press('Enter')
    await expect.poll(() => mockCallSampleCall()).toBe(1)
    await expect(stepper).toContainText('call 1 of 1')
    setMockCallSampleTotal(3)
    setMockCallSampleFailed(0)
  })

  test('no chip while no call failed', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await expect(frameFailedChip(frame(page))).toHaveCount(0)
  })

  test('hover works in a body node, and a click selects it', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const node = bodyNodes(page).nth(0)
    await expect(node).toContainText(ITEM_RATE)
    const port = node.getByText('rate', { exact: true })
    // Hover reaches the widgets: ports highlight, tooltips show.
    await port.hover({ timeout: 3000 })
    await expect.poll(() => port.evaluate((el) => el.matches(':hover'))).toBe(true)
    // A click selects the node, as on the main graph, and changes no code.
    const before = await codeOf(page)
    await node.locator('.grab-handle').click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await expect(node).toBeSelected()
    expect(await codeOf(page)).toBe(before)
    await expect(bodyNodes(page)).toHaveCount(2)
  })
})

test.describe('Function frames: an engine that lists no features', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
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
        // Known when the project is opened: the initialization reply is read once.
        setMockCallSamplesFeatureMissing(true)
      },
    },
  })

  test('the frame opens as for an engine without call sampling, and the engine is never asked', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameCallsNotReportedLabel(frame(page))).toHaveText('calls not reported')
    await expect(frameStepper(frame(page))).toHaveCount(0)
    // It was never asked.
    await page.waitForTimeout(300)
    expect(mockCallSampleRequests).toEqual([])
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

  test('a text widget of a body node edits the lambda', async ({ editorPage, page }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const node = bodyNodes(page).nth(0)
    await expect(node).toContainText('abc')
    const text = node.getByText('abc')
    await text.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('xyz')
    await page.keyboard.press('Enter')
    await expect(node).toContainText('xyz')
    await expect.poll(() => codeOf(page)).toContain('        label = "xyz"')
    // The node the widget belongs to is selected, as on the main graph.
    await expect(node).toBeSelected()
  })
})

test.describe('Function frames: comments and overrides of a body line', () => {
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
            '        ## a comment on the line',
            '        gross = item * 2',
            '        gross.round',
            '',
          ].join('\n'),
        ),
    },
  })

  test('the comment of a body line is shown and edited in the lambda', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const comment = body.nth(0).getByTestId('graph-node-comment-content')
    await expect(comment).toContainText('a comment on the line')
    await comment.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' XYZ')
    await page.keyboard.press('Enter')
    await expect(comment).toContainText('a comment on the line XYZ')
    await expect
      .poll(() => codeOf(page))
      .toContain('        ## a comment on the line XYZ\n        gross = item * 2')
  })

  test('the comment editor of a body line takes input when focused by a script', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const comment = body.nth(0).getByTestId('graph-node-comment-content')
    await expect(comment).toContainText('a comment on the line')
    await comment.evaluate((el) => (el as HTMLElement).focus())
    expect(await comment.getAttribute('contenteditable')).toBe('true')
    await page.keyboard.press('End')
    await page.keyboard.type('XYZ')
    await expect(comment).toHaveText('a comment on the lineXYZ')
  })

  test('the Fix Import action is offered on the message of a body line', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'item * 2' },
        update: {
          payload: {
            type: 'Panic',
            message: 'Compile error: Fully qualified name references a library Foo.Bar',
            trace: [],
          },
        },
      },
    ])
    const message = body.nth(0).locator('.GraphNodeMessage')
    await expect(message).toContainText('references a library')
    await expect(message.locator('.fixImportButton')).toHaveCount(1)
    // As on the main graph, Fix Import takes the place of Copy (`GraphNodeMessage.vue`).
    await expect(message.locator('.copyButton')).toHaveCount(0)
  })

  test('a context menu over a table inside a body node reaches the table', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    // A stand-in for a table editor's grid (its menu is the grid's own, on its root).
    const reached = await body.nth(0).evaluate((node) => {
      const grid = document.createElement('div')
      grid.className = 'ag-root-wrapper'
      grid.textContent = 'grid'
      node.querySelector('.content')!.appendChild(grid)
      let seen = false
      grid.addEventListener('contextmenu', () => (seen = true))
      grid.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      grid.remove()
      return seen
    })
    expect(reached).toBe(true)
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

  test('Tab reaches an editing widget of a body node, as of any node', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    // The number is an input: its value is not text.
    const number = body.nth(0).getByRole('textbox')
    await expect(number).toHaveValue('2')
    const focused = () => number.evaluate((input) => input === document.activeElement)
    let reached = false
    for (let i = 0; i < 60 && !reached; i++) {
      await page.keyboard.press('Tab')
      reached = await focused()
    }
    expect(reached).toBe(true)
    // Typed there, it edits the lambda.
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type('5')
    await page.keyboard.press('Enter')
    await expect
      .poll(() => codeOf(page))
      .toContain('    result = prices.map item->\n        double = item * 5\n        double + 1\n')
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

  test("the node spans the frame: its left, top and right edges are the frame's", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const closedWidth = (await box(result)).width
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const node = await box(result)
    const frameBox = await box(frame(page))
    // Point 1: the node is as wide as the frame, flush with its top, left and right edges.
    expect(Math.abs(frameBox.y - node.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(frameBox.x - node.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(frameBox.x + frameBox.width - (node.x + node.width))).toBeLessThanOrEqual(1)
    // The node is no taller than a node's row: the frame's body is below it.
    expect(node.height).toBeLessThan(frameBox.height)
    // The frame's top corners take the node's radius.
    const radius = (target: Locator, selector?: string) =>
      (selector ? target.locator(selector).first() : target).evaluate(
        (el) => getComputedStyle(el).borderTopLeftRadius,
      )
    expect(await radius(frame(page))).toBe(await radius(result, '.content'))
    // At least as wide as the node's natural content: it is wider than the closed node.
    expect(node.width).toBeGreaterThan(closedWidth - 1)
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
    // Closed again, the node is exactly as it was.
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(0)
    await expect.poll(async () => (await box(result)).width).toBeCloseTo(closedWidth, 0)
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

  test("a visualization's chain in a frame is a line for each call, and one undo step", async ({
    editorPage,
    page,
    localApi,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    const gross = bodyNodes(page).first()
    await gross.click({ position: { x: 8, y: 8 } })
    await toggleVisualizationButton(gross).click()
    await expect(anyVisualization(page)).toBeVisible()
    await page.getByRole('button', { name: 'Visualization Selector' }).click()
    await page.getByRole('button', { name: 'Scatter Plot' }).click()
    await expect(page.locator('.ScatterplotVisualization')).toBeVisible()
    const filter = 'filter {{@column}} (..Between {{#min}} {{#max}})'
    /* eslint-disable camelcase -- the visualization's data, as Enso names it. */
    await localApi.updateVisualization('Standard.Visualization.Scatter_Plot.process_to_json_text', {
      data: [
        { x: 0, y: 1, row_number: 0 },
        { x: 1, y: 2, row_number: 1 },
      ],
      axis: { x: { label: 'x' }, y: { label: 'y' } },
      is_multi_series: false,
      x_value_type: 'Integer',
      error_message: null,
      actions: [{ id: 'brush_filter', label: 'Filter', icon: '', kind: 'chain', template: filter }],
    })
    /* eslint-enable camelcase */
    await page.getByRole('button', { name: 'Enable Selection' }).click()
    const points = page.locator('.scatterPoint')
    await expect(points).toHaveCount(2)
    const area = (await page.locator('.ScatterplotVisualization .background').boundingBox())!
    await page.mouse.move(area.x + 1, area.y + 1)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width - 1, area.y + area.height - 1, { steps: 5 })
    await page.mouse.up()
    await page.getByRole('button', { name: 'More visualization tools' }).click()
    await page.getByRole('menuitem', { name: 'Create component of selected points' }).click()

    await expect(bodyNodes(page)).toHaveCount(4)
    await expect
      .poll(() => codeOf(page))
      .toMatch(/(\w+) = gross\.filter 'x' .*\s+\w+ = \1\.filter 'y' .*\s+gross\.round/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(bodyNodes(page)).toHaveCount(2)
  })

  test("the host's own visualization is attached under its frame: one box, the message under it", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await expect.poll(async () => (await overlap(frame(page), after)).overlaps).toBe(false)
    const afterQuiet = (await box(after)).y

    await result.hover()
    await toggleVisualizationButton(result).click()
    const visualization = anyVisualization(result)
    await expect(visualization).toBeVisible()
    // Directly under the frame's bottom edge, no gap, at exactly its width, left-aligned with it.
    const placement = async () => {
      const f = await box(frame(page))
      const v = await box(visualization)
      return {
        left: Math.round(v.x - f.x),
        width: Math.round(v.width - f.width),
        gap: Math.round(v.y - (f.y + f.height)),
      }
    }
    await expect.poll(placement).toEqual({ left: 0, width: 0, gap: 0 })
    // Its width is the frame's: its right handle sets the frame's width, its bottom handle its
    // height, and it has no left handle (the frame's left edge is the host's).
    await expect(resizeHandle(visualization, 'bottom')).toBeVisible()
    await expect(resizeHandle(visualization, 'right')).toBeVisible()
    await expect(resizeHandle(visualization, 'left')).toHaveCount(0)
    // The host's output port is on the bottom edge of the whole box, below the visualization.
    const hostId = await result.getAttribute('data-node-id')
    const port = page.locator(`[data-output-ports-node-id="${hostId}"] .outputPort`)
    await expect
      .poll(async () => {
        const v = await box(visualization)
        const p = await box(port)
        return Math.abs(p.y + p.height - (v.y + v.height)) <= 8 && p.width >= v.width
      })
      .toBe(true)
    // The node below made room for the visualization.
    await expect.poll(async () => (await overlap(visualization, after)).overlaps).toBe(false)
    expect((await overlap(frame(page), after)).overlaps).toBe(false)

    // A message hangs under the whole box, as under a closed node's visualization.
    await mockExpressionUpdate(page, 'result', {
      payload: { type: 'Panic', message: 'Type error: expected `that` to be Number', trace: [] },
    })
    const message = result.locator('.GraphNodeMessage')
    await expect(message).toBeVisible()
    await expect
      .poll(async () => {
        const v = await box(visualization)
        return (await box(message)).y >= v.y + v.height
      })
      .toBe(true)
    expect(await placement()).toEqual({ left: 0, width: 0, gap: 0 })
    await expect.poll(async () => (await overlap(message, after)).overlaps).toBe(false)

    // Hidden again, and the message gone: the node below returns.
    await mockExpressionUpdate(page, 'result', { payload: { type: 'Value' } })
    await expect(message).toHaveCount(0)
    await result.hover()
    await toggleVisualizationButton(result).click()
    await expect(visualization).toHaveCount(0)
    await expect.poll(async () => (await box(after)).y).toBe(afterQuiet)
  })

  test("a visualization wider than the frame widens it; closed, the node's visualization is as before", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    // The visualization, shown on the closed node, made wider by its right handle.
    await result.hover()
    await toggleVisualizationButton(result).click()
    const visualization = anyVisualization(result)
    await expect(visualization).toBeVisible()
    // Selected by the click, the node has its arrow, and is wider for it.
    await expect(result.getByTestId('toggle-argument-rows')).toBeVisible()
    await waitForAnimationsToSettle(page)
    await expect
      .poll(async () => Math.round((await box(visualization)).width - (await box(result)).width))
      .toBe(0)
    const narrow = await box(visualization)
    // The handle's part inside the visualization (the rest is clipped by it).
    const grab = { x: narrow.x + narrow.width - 2, y: narrow.y + narrow.height / 2 }
    await expect(resizeHandle(visualization, 'right')).toBeVisible()
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await page.mouse.move(grab.x + 150, grab.y, { steps: 5 })
    await page.mouse.move(grab.x + 300, grab.y, { steps: 5 })
    await page.mouse.up()
    await expect
      .poll(async () => (await box(visualization)).width)
      .toBeGreaterThan(narrow.width + 250)
    const closed = await box(visualization)

    // Open: the frame is as wide as the visualization, which is attached under it.
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect
      .poll(async () => {
        const f = await box(frame(page))
        const v = await box(visualization)
        return [
          Math.round(f.width - closed.width),
          Math.round(v.width - f.width),
          Math.round(v.x - f.x),
        ]
      })
      .toEqual([0, 0, 0])

    // Closed again: the node and its visualization are as they were, at the width it was given.
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(0)
    await expect
      .poll(async () => Math.round((await box(visualization)).width))
      .toBe(Math.round(closed.width))
  })

  test("toggling the host's visualization while the frame is open keeps the frame where it is", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    const quiet = await box(frame(page))
    for (let i = 0; i < 2; i++) {
      await result.hover()
      await toggleVisualizationButton(result).click()
      await expect(anyVisualization(result)).toBeVisible()
      expect(await box(frame(page))).toEqual(quiet)
      await result.hover()
      await toggleVisualizationButton(result).click()
      await expect(anyVisualization(result)).toHaveCount(0)
      expect(await box(frame(page))).toEqual(quiet)
    }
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
    expect(await layerOf(frameReturn(frame(page)))).toBeGreaterThan(edges)
    expect(await layerOf(frame(page))).toBeGreaterThan(edges)
  })

  test('the message of a body node is inside the frame, clear of its border', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    const after = editorPage.locateNodes('after')
    await frameToggle(result).click()
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    // The engine's snapshot of the call: the body's own values, not expression updates.
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'Data.read' },
        update: {
          payload: {
            type: 'Panic',
            message: 'Type error: expected `that` to be Number, but got Text.',
            trace: [],
          },
        },
      },
    ])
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
    await mockFrameBodyValues(page, [
      {
        expression: { binding: 'result', expr: 'Data.read' },
        update: {
          methodCall: {
            methodPointer: {
              module: 'Standard.Base.Data',
              definedOnType: 'Standard.Base.Data',
              name: 'read',
            },
            notAppliedArguments: [0, 1, 2],
          },
        },
      },
    ])
    await expect.poll(async () => (await body.nth(0).boundingBox())!.width).toBeGreaterThan(narrow)
    // Settled: the frame has grown and pushed what is below, and the widgets' own queries (asked
    // once the snapshot has the call) are answered: the boxes stop changing.
    const boxes = async () => ({
      body: await body.nth(0).boundingBox(),
      frame: await frame(page).boundingBox(),
      after: await after.boundingBox(),
    })
    let before = await boxes()
    for (let quiet = 0; quiet < 4;) {
      await page.waitForTimeout(400)
      const now = await boxes()
      quiet = JSON.stringify(now) === JSON.stringify(before) ? quiet + 1 : 0
      before = now
    }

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
    expect(mockCallSampleCall()).toBe(2)
    await expect(frameSummary(editorPage.locateNodes('result'))).toHaveCount(0)
  })

  test('a context made anew is told the selection again', async ({ editorPage, page }) => {
    await expect(editorPage.locateNodes('result')).toBeVisible()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 2 of 3')
    const before = mockCallSampleRequests.length
    // The engine forgets its contexts; the next request finds none and the IDE creates it again.
    clearMockExecutionContexts()
    await stepper.getByRole('button', { name: 'Next call' }).click()
    await expect(stepper).toContainText('call 3 of 3')
    expect(mockCallSampleRequests.length).toBeGreaterThan(before)
    expect(mockCallSampleCall()).toBe(3)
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
            '    lone = prices.map y-> y + 1',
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

  /** How far (px) the start of an edge may be from where the closed frame's edge starts. */
  const START_REACH = 1

  const boxOf = async (target: Locator) => (await target.boundingBox())!

  test('the return chip is below the body, an edge ends in its top, and the frame has no port', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const chip = frameReturn(frame(page))
    await expect(chip).toHaveText('return')
    await expect(frame(page).getByTestId('frame-output-port')).toHaveCount(0)
    const chipBox = await boxOf(chip)
    const lastBody = bodyNodes(page).nth(1)
    const lastBox = await boxOf(lastBody)
    const frameBox = await boxOf(frame(page))
    // Under the last body node, docked on the frame's bottom edge: its bottom edge is the frame's.
    expect(chipBox.y).toBeGreaterThanOrEqual(lastBox.y + lastBox.height)
    expect(
      Math.abs(chipBox.y + chipBox.height - (frameBox.y + frameBox.height)),
    ).toBeLessThanOrEqual(1)
    expect(chipBox.x).toBeGreaterThanOrEqual(frameBox.x)
    // Styled like the input chips.
    const style = (target: Locator) =>
      target.evaluate((el) => {
        const s = getComputedStyle(el)
        return [s.backgroundColor, s.color, s.fontSize, s.height, s.borderRadius].join('|')
      })
    // The chips are in the node's row now: the same colours and type, the return chip's corners aside.
    const [chipStyle, inputStyle] = [await style(chip), await style(frameInputs(result).first())]
    expect(chipStyle.split('|').slice(0, 4)).toEqual(inputStyle.split('|').slice(0, 4))
    // The edge from the last body line ends in the top of the chip.
    const lastId = await lastBody.getAttribute('data-node-id')
    const edge = page.locator(`.GraphEdge[data-source-node-id="${lastId}"]`)
    await expect(edge).toHaveCount(1)
    const [end] = await edge.evaluateAll((groups) =>
      groups.map((group) => {
        const path = group.querySelector('path')!
        const p = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
        return { x: p.x, y: p.y }
      }),
    )
    expect(Math.abs(end!.x - (chipBox.x + chipBox.width / 2))).toBeLessThanOrEqual(3)
    expect(Math.abs(end!.y - chipBox.y)).toBeLessThanOrEqual(3)
  })

  /** The port band of the host's frame: the stroke the node's output port draws, under a frame. */
  const band = (page: Page, node: Locator) =>
    node
      .getAttribute('data-node-id')
      .then((id) => page.locator(`.GraphNodeOutputPorts[data-output-ports-node-id="${id}"]`))
  const bandWidth = async (page: Page, node: Locator) =>
    (await band(page, node)).locator('.outputPort').evaluate((el) => {
      return parseFloat(getComputedStyle(el).strokeWidth)
    })

  test("every edge leaves from the frame's bottom edge, under the node, and none runs through the frame", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    // Closed: where the edges start.
    const closed: Point[] = []
    for (const name of ['total', 'other']) {
      const [edge] = await edgePoints(page, result, editorPage.locateNodes(name))
      closed.push(edge![0]!)
    }
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(1)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    await expect(frame(page).getByTestId('frame-output-port')).toHaveCount(0)
    const frameBox = await boxOf(frame(page))
    const nodeBox = await boxOf(result)
    const covered = [
      ...(await bodyNodes(page).all()),
      ...(await frameInputs(result).all()),
      frameReturn(frame(page)),
    ]
    const boxes = await Promise.all(covered.map(boxOf))
    for (const [index, name] of ['total', 'other'].entries()) {
      const edges = await edgePoints(page, result, editorPage.locateNodes(name))
      expect(edges).toHaveLength(1)
      const points = edges[0]!
      // It starts on the frame's bottom border, under the node's own port, and does not go up.
      expect(Math.abs(points[0]!.y - (frameBox.y + frameBox.height))).toBeLessThanOrEqual(1)
      expect(points[0]!.x).toBeGreaterThanOrEqual(nodeBox.x)
      expect(points[0]!.x).toBeLessThanOrEqual(nodeBox.x + nodeBox.width)
      expect(Math.abs(points[0]!.x - closed[index]!.x)).toBeLessThanOrEqual(START_REACH)
      // No point of it is inside the frame, nor in a chip or body node.
      for (const p of points) {
        expect(
          p.x > frameBox.x + 2 &&
            p.x < frameBox.x + frameBox.width - 2 &&
            p.y > frameBox.y + 2 &&
            p.y < frameBox.y + frameBox.height - 8,
          `${name}: (${p.x}, ${p.y}) is inside the frame`,
        ).toBe(false)
        for (const b of boxes)
          expect(p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height).toBe(false)
      }
    }
    // Closed again, back at the node.
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(0)
    const [again] = await edgePoints(page, result, editorPage.locateNodes('total'))
    expect(again![0]!.y).toBeLessThanOrEqual(nodeBox.y + nodeBox.height + 1)
  })

  test('an edge that only crosses an open frame is hidden inside it; the frame’s own edges are not', async ({
    editorPage,
    page,
  }) => {
    const prices = editorPage.locateNodes('prices')
    const lone = editorPage.locateNodes('lone')
    const result = editorPage.locateNodes('result')
    const rate = editorPage.locateNodes('rate')
    /** The edge is among the elements at `p` (a point of its line, in page coordinates). */
    const hits = (edge: { from: Locator; to: Locator }, p: Point) =>
      Promise.all([
        edge.from.getAttribute('data-node-id'),
        edge.to.getAttribute('data-node-id'),
      ]).then(([source, target]) =>
        page.evaluate(
          ({ p, source, target }) => {
            return document
              .elementsFromPoint(p.x, p.y)
              .map((el) => el.closest('.GraphEdge'))
              .some(
                (el) =>
                  el != null &&
                  el.getAttribute('data-source-node-id') === source &&
                  el.getAttribute('data-target-node-id') === target,
              )
          },
          { p, source, target },
        ),
      )
    const clipOf = async (from: Locator, to: Locator) => {
      const [source, target] = await Promise.all([
        from.getAttribute('data-node-id'),
        to.getAttribute('data-node-id'),
      ])
      return page
        .locator(`.GraphEdge[data-source-node-id="${source}"][data-target-node-id="${target}"]`)
        .evaluateAll((groups) => groups.map((group) => getComputedStyle(group).clipPath))
    }
    const insideFrame = (
      points: Point[],
      box: { x: number; y: number; width: number; height: number },
    ) =>
      points.filter(
        (p) =>
          p.x > box.x + 8 &&
          p.x < box.x + box.width - 8 &&
          p.y > box.y + 8 &&
          p.y < box.y + box.height - 8,
      )

    // Closed: nothing is cut, and the edge is hit.
    const [closedCrossing] = await edgePoints(page, prices, lone)
    for (const clip of await clipOf(prices, lone)) expect(clip).toBe('none')
    await frameToggle(result).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const frameBox = await boxOf(frame(page))
    expect(closedCrossing).toBeDefined()

    // Open: the crossing edge is cut out of the frame's rectangle, and nothing there hits it.
    const [crossing] = await edgePoints(page, prices, lone)
    const inside = insideFrame(crossing!, frameBox)
    expect(inside.length).toBeGreaterThan(5)
    const clips = await clipOf(prices, lone)
    expect(clips).toHaveLength(1)
    const hole = (clips[0]!.split('M')[2] ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
    expect(Math.max(...hole) - hole[1]!).toBeGreaterThanOrEqual(frameBox.height)
    for (const p of [
      inside[0]!,
      inside[Math.floor(inside.length / 2)]!,
      inside[inside.length - 1]!,
    ])
      expect(await hits({ from: prices, to: lone }, p), `(${p.x}, ${p.y})`).toBe(false)
    // Outside the frame it is still there: somewhere above it, the edge is the topmost thing.
    const outside = crossing!.filter((p) => p.y < frameBox.y - 4)
    let seen = false
    for (const p of outside) seen ||= await hits({ from: prices, to: lone }, p)
    expect(seen).toBe(true)

    // The frame's own edges are fully visible inside it: a capture, and the body's.
    const body = bodyNodes(page)
    const [capture] = await edgePoints(page, rate, body.first())
    expect(capture).toBeDefined()
    const captureInside = insideFrame(capture!, frameBox)
    expect(captureInside.length).toBeGreaterThan(0)
    // (Those edges are read-only, with no hit area: their clip path shows they are not cut.)
    const covers = (clip: string) => {
      const hole = (clip.split('M')[2] ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
      return hole.length > 0 && Math.max(...hole) - hole[1]! >= frameBox.height
    }
    for (const clip of await clipOf(rate, body.first())) expect(covers(clip)).toBe(false)
    const [between] = await edgePoints(page, body.first(), body.nth(1))
    expect(insideFrame(between!, frameBox).length).toBeGreaterThan(0)
    for (const clip of await clipOf(body.first(), body.nth(1))) expect(clip).toBe('none')
    // The edge from the last line ends in the return chip: not cut either.
    const lastId = await body.nth(1).getAttribute('data-node-id')
    const returnEdge = page.locator(`.GraphEdge[data-source-node-id="${lastId}"]`)
    for (const clip of await returnEdge.evaluateAll((gs) =>
      gs.map((g) => getComputedStyle(g).clipPath),
    ))
      expect(covers(clip)).toBe(false)

    // Closed again, nothing is cut.
    await frameToggle(result).click()
    await expect(frame(page)).toHaveCount(0)
    for (const clip of await clipOf(prices, lone)) expect(clip).toBe('none')
  })

  test('the port band is drawn only near the frame’s bottom edge, wraps it all, and the host node has none', async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    // At rest: nothing is drawn for the port, and no dot.
    await expect.poll(() => bandWidth(page, result)).toBe(0)
    await expect(frame(page).getByTestId('frame-output-port')).toHaveCount(0)
    const frameBox = await boxOf(frame(page))
    const nodeBox = await boxOf(result)
    // Hovering the node does not show the band: the frame's bottom stands in for the port.
    await result.hover()
    await expect.poll(() => bandWidth(page, result)).toBe(0)
    // Near the frame's bottom edge it does, along the whole edge and round both bottom corners.
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height + 10)
    await expect.poll(() => bandWidth(page, result)).toBeGreaterThan(0)
    const ports = await band(page, result)
    await expect(ports).toHaveCount(1)
    const stroke = await ports.locator('.outputPort').boundingBox()
    expect(stroke!.x).toBeLessThanOrEqual(frameBox.x + 1)
    expect(stroke!.x + stroke!.width).toBeGreaterThanOrEqual(frameBox.x + frameBox.width - 1)
    expect(stroke!.width).toBeGreaterThan(nodeBox.width)
    expect(stroke!.y + stroke!.height).toBeGreaterThanOrEqual(frameBox.y + frameBox.height)
    // The suggested edge from the port starts on the frame's bottom border, under the node's port, as
    // the host's real edges do: never inside the frame.
    const portX = nodeBox.x + nodeBox.width / 2
    await page.mouse.move(portX + 60, frameBox.y + frameBox.height + 12)
    const hostId = await result.getAttribute('data-node-id')
    const suggested = page.locator(
      `.GraphEdge[data-source-node-id="${hostId}"]:not([data-target-node-id])`,
    )
    await expect.poll(() => suggested.count()).toBeGreaterThan(0)
    await page.waitForTimeout(600)
    const starts = await suggested.evaluateAll((groups) =>
      groups.map((group) => {
        const path = group.querySelector('path')!
        const p = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!)
        return { x: p.x, y: p.y }
      }),
    )
    // Whatever runs along the border is cut out of the frame, as a node's edge is cut out of the node.
    // (The clip path's hole is the frame, a little grown: its second subpath is as tall as the frame.)
    const clips = await suggested.evaluateAll((groups) =>
      groups.map((group) => getComputedStyle(group).clipPath),
    )
    for (const clip of clips) {
      const hole = (clip.split('M')[2] ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
      expect(Math.max(...hole) - hole[1]!).toBeGreaterThanOrEqual(frameBox.height)
    }
    for (const start of starts) {
      expect(Math.abs(start.y - (frameBox.y + frameBox.height))).toBeLessThanOrEqual(1)
      expect(start.x).toBeGreaterThanOrEqual(nodeBox.x)
      expect(start.x).toBeLessThanOrEqual(nodeBox.x + nodeBox.width)
    }
    // Away again, it goes.
    await page.mouse.move(5, 5)
    await expect.poll(() => bandWidth(page, result)).toBe(0)
  })

  test('the + button of a host with nothing connected hangs under the frame’s left end while the pointer is near its bottom edge', async ({
    editorPage,
    page,
  }) => {
    const lone = editorPage.locateNodes('lone')
    await frameToggle(lone).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const frameBox = await boxOf(frame(page))
    // As for a node, the button shows while the pointer is near the port.
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height + 10)
    const button = page.locator(
      `.GraphNodeOutputPorts[data-output-ports-node-id="${await lone.getAttribute('data-node-id')}"] .CreateNodeFromPortButton:not([data-transitioning])`,
    )
    await expect(button).toBeVisible()
    const buttonBox = await boxOf(button)
    expect(buttonBox.y).toBeGreaterThanOrEqual(frameBox.y + frameBox.height - 2)
    expect(buttonBox.x).toBeLessThan(frameBox.x + 60)
    await expect.poll(() => bandWidth(page, lone)).toBeGreaterThan(0)
    // A real button: a circle with a size (not a collapsed element), well inside the viewport.
    await expect.poll(async () => (await boxOf(button)).width).toBeGreaterThanOrEqual(16)
    expect((await boxOf(button)).height).toBeGreaterThanOrEqual(16)
    await expect(button).toBeInViewport({ ratio: 1 })
    expect(await button.evaluate((el) => getComputedStyle(el).opacity)).not.toBe('0')
    // Clicking it opens the component browser for the host's output.
    await button.click()
    await expect(componentBrowser(page)).toBeVisible()
    await expect(componentBrowser(page)).toHaveAttribute('data-self-argument', 'lone')
    await page.keyboard.press('Escape')
    await expect(componentBrowser(page)).toBeHidden()
    await page.mouse.move(5, 5)
    await expect(button).toBeHidden()
  })

  /** The module's code, read through the code editor (opened first). */
  async function moduleCode(page: Page): Promise<string> {
    if (!(await page.locator('.CodeEditor').isVisible())) {
      await page.keyboard.press('ControlOrMeta+`')
      await expect(page.locator('.CodeEditor')).toBeVisible()
    }
    return page.evaluate(() => (window as any).__codeEditorApi.textContent())
  }

  test('an edge into a body node from a node that uses the host, or from the host, is a cycle and is refused', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    const body = bodyNodes(page)
    await expect(body).toHaveCount(2)
    const before = await moduleCode(page)
    const port = body.nth(0).getByText('rate', { exact: true })
    const target = async () => {
      const box = (await port.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    // From an outside node's output port.
    const total = editorPage.locateNodes('total')
    await total.hover()
    const from = await locate.outputPortCoordinates(page, total)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    const to = await target()
    await page.mouse.move(to.x, to.y, { steps: 8 })
    // `total` takes the host's result: used in the host's own lambda, it would need itself.
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    expect(await moduleCode(page)).toBe(before)
    await expect(page.locator('.ComponentBrowser')).toHaveCount(0)

    // From the host's own frame band.
    const frameBox = (await frame(page).boundingBox())!
    await page.mouse.move(5, 5)
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height + 10)
    await page.mouse.down()
    const to2 = await target()
    await page.mouse.move(to2.x, to2.y, { steps: 8 })
    await page.mouse.up()
    await expect(page.getByTestId('mouse-edited-edge')).toBeAttached({ attached: false })
    await page.waitForTimeout(300)
    expect(await moduleCode(page)).toBe(before)
    await expect(page.locator('.ComponentBrowser')).toHaveCount(0)
  })

  test('an edge from a host back to a node its open frame uses is a cycle and is refused', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    const before = await moduleCode(page)
    const frameBox = (await frame(page).boundingBox())!
    // `rate` is used by a line of the frame's body, so `result` depends on it.
    const rate = editorPage.locateNodes('rate').getByRole('textbox')
    await page.mouse.move(5, 5)
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height + 10)
    await page.mouse.down()
    const box = (await rate.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    expect(await moduleCode(page)).toBe(before)
  })

  for (const open of [false, true]) {
    test(`deleting a node the lambda uses works with the frame ${open ? 'open' : 'closed'}`, async ({
      editorPage,
      page,
    }) => {
      if (open) {
        await frameToggle(editorPage.locateNodes('result')).click()
        await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
      }
      await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'rate')).click()
      await page.keyboard.press(DELETE_KEY)
      await expect(editorPage.locateNodes('rate')).toHaveCount(0)
      const after = await moduleCode(page)
      // The node is gone, and the use of its name is a blank, as for any use of a deleted node.
      expect(after).not.toContain('rate = 1.2')
      expect(after).not.toContain('item * rate')
      // With the frame open, the use is removed through the line's widget, as a use on the main
      // graph is (the operand goes); closed, the lambda has no widget and the use is blanked.
      expect(after).toMatch(open ? /\n {8}gross = item\n/ : /\n {8}gross = item \* _\n/)
    })
  }

  // Real-engine run 5: a click inside an open frame left the host selected (the click on its arrow
  // selected it, and a body node stops the pointer from reaching the canvas), so Delete removed the
  // whole host line. A click inside the frame clears the selection, as a click on the canvas does.
  const insideTargets: { name: string; target: (page: Page) => Locator }[] = [
    { name: 'the frame background', target: (page) => frame(page) },
    { name: 'the return chip', target: (page) => frameReturn(page) },
    { name: 'the call picker', target: (page) => frameStepper(page) },
  ]
  for (const { name, target, host } of insideTargets.flatMap((t) => [
    { ...t, host: false },
    { ...t, name: `${t.name} (the host selected before)`, host: true },
  ])) {
    test(`a click on ${name} of an open frame, then Delete and Backspace, deletes nothing`, async ({
      editorPage,
      page,
    }) => {
      await frameToggle(editorPage.locateNodes('result')).click()
      await expect(bodyNodes(page)).toHaveCount(2)
      if (host) {
        await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'result')).click()
        await expect(selectedNodes(page)).toHaveCount(1)
      }
      const before = await moduleCode(page)
      const box = (await target(page).boundingBox())!
      await page.mouse.click(box.x + 3, box.y + box.height / 2)
      await expect(selectedNodes(page)).toHaveCount(0)
      await page.keyboard.press(DELETE_KEY)
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(300)
      expect(await moduleCode(page)).toBe(before)
    })
  }

  // A click on a line of the body selects that line, as a click on a node does: Delete then deletes
  // it, never the host.
  const lineTargets: { name: string; target: (page: Page) => Locator }[] = [
    { name: 'a body node', target: (page) => bodyNodes(page).first().locator('.grab-handle') },
    {
      name: 'a widget of a body node',
      target: (page) => bodyNodes(page).first().locator('.WidgetToken').first(),
    },
  ]
  for (const { name, target, host } of lineTargets.flatMap((t) => [
    { ...t, host: false },
    { ...t, name: `${t.name} (the host selected before)`, host: true },
  ])) {
    test(`a click on ${name} of an open frame selects that line, and Delete deletes only it`, async ({
      editorPage,
      page,
    }) => {
      await frameToggle(editorPage.locateNodes('result')).click()
      await expect(bodyNodes(page)).toHaveCount(2)
      if (host) {
        await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'result')).click()
        await expect(selectedNodes(page)).toHaveCount(1)
      }
      await target(page).click()
      await expect(selectedNodes(page)).toHaveCount(1)
      await expect(bodyNodes(page).first()).toBeSelected()
      await page.keyboard.press(DELETE_KEY)
      await expect(bodyNodes(page)).toHaveCount(1)
      const after = await moduleCode(page)
      expect(after).not.toContain('gross = item * rate')
      expect(after).toContain('result = prices.map item->')
      await expect(editorPage.locateNodes('result')).toHaveCount(1)
    })
  }

  // A press that slips by a pixel (a trackpad) is still a click: it must not select the host by the
  // overlap of a one-pixel brush with the host's rectangle, which holds the frame.
  for (const { name, target } of insideTargets.filter((t) =>
    ['the frame background', 'the return chip'].includes(t.name),
  )) {
    test(`a click that slips by a pixel on ${name} of an open frame, then Delete and Backspace, deletes nothing`, async ({
      editorPage,
      page,
    }) => {
      await frameToggle(editorPage.locateNodes('result')).click()
      await expect(bodyNodes(page)).toHaveCount(2)
      const before = await moduleCode(page)
      const box = (await target(page).boundingBox())!
      const x = box.x + 3
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 1, y + 1)
      await page.mouse.up()
      await expect(selectedNodes(page)).toHaveCount(0)
      await page.keyboard.press(DELETE_KEY)
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(300)
      expect(await moduleCode(page)).toBe(before)
    })
  }

  test('Enter on a button of the call picker steps, and does not open the component browser', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    const box = (await frame(page).boundingBox())!
    // The pointer is over the graph, as the global shortcut needs.
    await page.mouse.move(box.x + 40, box.y + box.height - 40)
    const next = stepper.getByRole('button', { name: 'Next call' })
    await next.focus()
    await page.keyboard.press('Enter')
    await expect(stepper).toContainText('call 2 of 3')
    await expect(componentBrowser(page)).toBeHidden()
  })

  // A chip is the function's input, not the node: a click on it selects nothing (and clears what was
  // selected), and does not drag the host. A click elsewhere on the row is a click on the node.
  // A drag from a chip draws the parameter's edge: released on the frame's empty space it opens the
  // component browser for a new node (`frameAdding.spec.ts`), which is cancelled here. The browser
  // pans the view, so the host is compared with another node, not with the page.
  for (const hostSelected of [false, true]) {
    test(
      'a click on a parameter chip, then Delete and Backspace, deletes nothing' +
        (hostSelected ? ' (the host selected before)' : ''),
      async ({ editorPage, page }) => {
        const node = editorPage.locateNodes('result')
        await frameToggle(node).click()
        await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
        if (hostSelected) {
          await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'result')).click()
          await expect(selectedNodes(page)).toHaveCount(1)
        }
        const before = await moduleCode(page)
        for (const chip of await frameInputs(node).all()) {
          const c = (await chip.boundingBox())!
          const other = editorPage.locateNodes('rate')
          const offset = async () => {
            const host = (await node.boundingBox())!
            const reference = (await other.boundingBox())!
            return [Math.round(host.x - reference.x), Math.round(host.y - reference.y)]
          }
          const offsetBefore = await offset()
          await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
          await page.mouse.down()
          await page.mouse.move(c.x + c.width / 2 + 40, c.y + c.height / 2 + 40, { steps: 4 })
          await page.mouse.up()
          await expect(selectedNodes(page)).toHaveCount(0)
          await expect(componentBrowser(page)).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(componentBrowser(page)).toBeHidden()
          // The node was not dragged (polled: the two boxes are read while the view still moves).
          await expect.poll(offset).toEqual(offsetBefore)
          // The chip may have moved with the view.
          await chip.scrollIntoViewIfNeeded()
          await chip.click()
          await expect(selectedNodes(page)).toHaveCount(0)
          await page.keyboard.press(DELETE_KEY)
          await page.keyboard.press('Backspace')
        }
        await page.waitForTimeout(300)
        expect(await moduleCode(page)).toBe(before)
      },
    )
  }

  test('a click on the method name in the host row selects the host, and Delete deletes it', async ({
    editorPage,
    page,
  }) => {
    const node = editorPage.locateNodes('result')
    await frameToggle(node).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await node.locator('.WidgetToken').first().click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await page.keyboard.press(DELETE_KEY)
    await expect(editorPage.locateNodes('result')).toHaveCount(0)
  })

  test('a click on the host node selects it, and Delete deletes it', async ({
    editorPage,
    page,
  }) => {
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'result')).click()
    await expect(selectedNodes(page)).toHaveCount(1)
    await page.keyboard.press(DELETE_KEY)
    await expect(editorPage.locateNodes('result')).toHaveCount(0)
  })

  /** Replace `from` with `to` in the module through the code editor, as one edit. */
  async function replaceInCode(page: Page, from: string, to: string) {
    await moduleCode(page)
    await page.evaluate(
      ({ from, to }) => {
        const api = (window as any).__codeEditorApi
        const text: string = api.textContent()
        const start = text.indexOf(from)
        api.selectAndReplace(start, start + from.length, to)
      },
      { from, to },
    )
  }

  /** Collect the errors the page logs or throws. */
  function collectErrors(page: Page) {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    return errors
  }
  /** The errors of a module left inconsistent, or of a component read before it was set up. */
  const CRASH = /whitespace|id in module|before initialization|Unable to apply source code edit/

  for (const open of [true, false]) {
    // Real-engine run 4, R1: with the frame open this crashed the view. A synchronous watcher of a
    // node's message read the AST while Yjs was still applying the edit, and its throw stopped Yjs
    // half-way: the module was left with a child missing (`frameCodeEdits.test.ts`).
    test(`replacing a whole line of the lambda in one edit works, the frame ${open ? 'open' : 'closed'}`, async ({
      editorPage,
      page,
    }) => {
      const errors = collectErrors(page)
      if (open) {
        await frameToggle(editorPage.locateNodes('result')).click()
        await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
        // A call other than the first: losing the selection would show.
        await frameStepper(frame(page)).getByRole('button', { name: 'Next call' }).click()
        await expect(frameStepper(frame(page))).toContainText('call 2 of 3')
      }
      await replaceInCode(page, 'gross = item * rate', 'gross = item * 3')
      await expect.poll(async () => moduleCode(page)).toContain('gross = item * 3')
      await page.waitForTimeout(800)
      // No error was thrown for a name the edit took away, and the graph is still there.
      expect(errors.filter((e) => CRASH.test(e))).toEqual([])
      await expect(editorPage.locateNodes('result')).toBeVisible()
      // The edit replaced the lambda's tree, and the frame's metadata went with nothing: an open
      // frame stays open on the call that was selected (never closed and opened again), and a
      // closed one stays closed.
      await expect(frameToggle(editorPage.locateNodes('result'))).toBeVisible()
      if (open) {
        await expect(frame(page)).toHaveCount(1)
        await expect(frameStepper(frame(page))).toContainText('call 2 of 3')
      } else {
        await expect(frame(page)).toHaveCount(0)
        await frameToggle(editorPage.locateNodes('result')).click()
      }
      await expect(bodyNodes(page)).toHaveCount(2)
      // A second whole-line edit, and back: the view still works.
      await replaceInCode(page, 'gross = item * 3', 'gross = item * rate')
      await expect.poll(async () => moduleCode(page)).toContain('gross = item * rate')
      await expect(editorPage.locateNodes('result')).toBeVisible()
      expect(errors.filter((e) => CRASH.test(e))).toEqual([])
    })
  }

  const lambda = 'result = prices.map item->\n        gross = item * rate\n        gross.round'
  const lambdaEdits: { name: string; to: string; body: number }[] = [
    {
      name: 'the last body line replaced',
      to: lambda.replace('gross.round', 'gross.floor'),
      body: 2,
    },
    {
      name: 'a body line deleted',
      to: 'result = prices.map item->\n        item * rate',
      body: 1,
    },
    {
      name: 'a body line added',
      to: lambda.replace('gross.round', 'net = gross - 1\n        net.round'),
      body: 3,
    },
    { name: 'the lambda made a one-liner', to: 'result = prices.map item-> item * rate', body: 1 },
    {
      name: "the lambda's parameter renamed",
      to: lambda.replace('item->', 'price->').replace('item * rate', 'price * rate'),
      body: 2,
    },
    { name: 'the host deleted', to: '', body: 0 },
  ]
  for (const { name, to, body } of lambdaEdits) {
    test(`an open frame's code edited in one edit, ${name}: the code is what was typed and the frame follows`, async ({
      editorPage,
      page,
    }) => {
      const errors = collectErrors(page)
      await frameToggle(editorPage.locateNodes('result')).click()
      await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
      const before = await moduleCode(page)
      const expected =
        to === '' ? before.replace(`    ${lambda}\n`, '') : before.replace(lambda, to)
      expect(expected).not.toBe(before)
      await replaceInCode(page, to === '' ? `    ${lambda}\n` : lambda, to)
      await expect.poll(async () => moduleCode(page)).toBe(expected)
      await page.waitForTimeout(800)
      expect(errors.filter((e) => CRASH.test(e))).toEqual([])
      await expect(editorPage.locateNodes('prices')).toBeVisible()
      if (body === 0) {
        await expect(editorPage.locateNodes('result')).toHaveCount(0)
        await expect(frame(page)).toHaveCount(0)
        await expect(bodyNodes(page)).toHaveCount(0)
      } else {
        // The frame follows the new lambda (or closed with the old one, and opens on the new).
        if ((await frame(page).count()) === 0)
          await frameToggle(editorPage.locateNodes('result')).click()
        await expect(bodyNodes(page)).toHaveCount(body)
      }
      expect(await moduleCode(page)).toBe(expected)
    })
  }

  /** Make the next function frame fail to render, once: a mixin of the app's, set from here. */
  const failNextFrame = (page: Page) =>
    page.evaluate(() => {
      const app = (document.querySelector('[data-v-app]') as any).__vue_app__
      let failed = false
      app.mixin({
        beforeCreate() {
          if (failed || this.$options.__name !== 'GraphFrame') return
          failed = true
          this.$.render = () => {
            throw new Error('A function frame failed to render (test).')
          }
        },
      })
      // A component's options are merged with the mixins once, and a frame was open before.
      app._context.optionsCache = new WeakMap()
    })

  test('"Try again" after a render error in a frame brings back the graph and the open frame', async ({
    editorPage,
    page,
  }) => {
    const errors = collectErrors(page)
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    // A message shown in full only on hover or selection: reading it reads whether the node is
    // hovered, which a node mounted again must have set up first (real-engine run 4, R1: `Cannot
    // access … before initialization` on "Try again").
    await mockExpressionUpdate(page, 'rate', {
      payload: { type: 'Value', warnings: { count: 1, value: 'Rate is an estimate' } },
    })
    await expect(locate.graphNodeByBinding(page, 'rate').locator('.GraphNodeMessage')).toHaveCount(
      0,
    )
    // The frame fails to render once: the tab's error boundary shows instead of the graph.
    await failNextFrame(page)
    await frameToggle(editorPage.locateNodes('result')).click()
    await expect(frame(page)).toHaveCount(0)
    await frameToggle(editorPage.locateNodes('result')).click()
    const tryAgain = page.getByRole('button', { name: 'Try again' })
    await expect(tryAgain).toBeVisible()
    await tryAgain.click()
    await expect(tryAgain).toBeHidden()
    await expect(editorPage.locateNodes('rate')).toBeVisible()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await expect(bodyNodes(page)).toHaveCount(2)
    expect(errors.filter((e) => /before initialization/.test(e))).toEqual([])
  })

  test('the + button is not shown on a host with an edge connected, as on an ordinary connected node', async ({
    editorPage,
    page,
  }) => {
    const buttons = async (node: Locator) => {
      const id = await node.getAttribute('data-node-id')
      return page.locator(
        `.GraphNodeOutputPorts[data-output-ports-node-id="${id}"] .CreateNodeFromPortButton`,
      )
    }
    // An ordinary node with an edge out of it: hovered, it has no button (an output with an edge
    // is not offered a new node).
    const prices = editorPage.locateNodes('prices')
    await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'prices')).hover()
    await page.waitForTimeout(500)
    await expect(await buttons(prices)).toHaveCount(0)
    await page.mouse.move(5, 5)

    // The host `result` has edges to `total` and `other`: the same at its band.
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    const frameBox = (await frame(page).boundingBox())!
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height + 10)
    await page.waitForTimeout(500)
    await expect(await buttons(result)).toHaveCount(0)
  })

  test("dragging from the frame's bottom edge starts an edge from the host", async ({
    editorPage,
    page,
  }) => {
    const result = editorPage.locateNodes('result')
    await frameToggle(result).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const frameBox = await boxOf(frame(page))
    const start = { x: frameBox.x + frameBox.width / 2, y: frameBox.y + frameBox.height + 10 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 150, start.y + 40, { steps: 5 })
    const dragged = page.getByTestId('mouse-edited-edge')
    await expect(dragged).toBeAttached()
    const edgeStart = await dragged
      .locator('path')
      .first()
      .evaluate((path: SVGPathElement) => {
        const p = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!)
        return { x: p.x, y: p.y }
      })
    // It leaves the frame's bottom, not the node.
    expect(edgeStart.y).toBeGreaterThan(frameBox.y + frameBox.height - 20)
    // The body is read-only: no node of the frame offers an output port.
    await expect(bodyNodes(page)).toHaveCount(2)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(dragged).toBeAttached({ attached: false })
  })
})

/**
 * The open node spans its frame: its row holds the function argument (its name, then the lambda's
 * parameters as chips) and the collapse arrow, and `return` and the call picker are docked on the
 * frame's bottom edge (`docs/superpowers/specs/2026-12-10-function-frames-design.md`, Part 3).
 */
test.describe('Function frames: the node is the frame header', () => {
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
            '    mapped = prices.map item-> item * rate',
            '    problems = prices.map (item-> item * rate) on_problems=..Report_Error',
            '    folded = prices.fold 0 acc-> item-> acc + item',
            '    indexed = prices.map_with_index index-> item-> index * item',
            '    longrow = prices.fold 0 accumulated_total_value-> current_item_under_test-> accumulated_total_value + current_item_under_test',
            '    result = prices.map item->',
            '        gross = item * rate',
            '        gross.round',
            '',
          ].join('\n'),
        ),
    },
  })

  /** The engine says which method each node calls, so that its arguments have names. */
  async function mockCalls(page: Page, editorPage: { locateNodes: (name: string) => Locator }) {
    const module = 'Standard.Base.Data.Vector'
    const call = (name: string, notAppliedArguments: number[]) => ({
      methodPointer: { module, definedOnType: `${module}.Vector`, name },
      notAppliedArguments,
    })
    await mockMethodCallInfo(page, 'mapped', call('map', [1]))
    await mockMethodCallInfo(page, 'problems', call('map', []))
    await mockMethodCallInfo(page, 'folded', call('fold', []))
    await mockMethodCallInfo(page, 'indexed', call('map_with_index', [1]))
    await mockMethodCallInfo(page, 'result', call('map', [1]))
    await mockMethodCallInfo(page, 'longrow', call('fold', []))
    // The nodes draw their arguments' names once the call is known (and the old tree is gone).
    for (const name of ['mapped', 'problems', 'folded', 'indexed', 'longrow', 'result']) {
      await expect(editorPage.locateNodes(name).getByTestId('frame-toggle')).toHaveCount(1)
      await expect(
        editorPage.locateNodes(name).locator('.WidgetArgumentName > .name').first(),
      ).toBeVisible()
    }
    // The old widgets finish leaving (the nodes' widths settle) before anything is measured.
    await page.waitForTimeout(600)
  }

  const box = async (target: Locator) => {
    const rect = await target.boundingBox()
    expect(rect, 'drawn').not.toBeNull()
    return rect!
  }

  /** What the node's row shows, left to right: its parts, by where each starts. */
  const rowParts = (node: Locator) =>
    node.evaluate((root) => {
      const parts: { label: string; x: number }[] = []
      const add = (label: string, element: Element | null) => {
        if (element) parts.push({ label, x: element.getBoundingClientRect().left })
      }
      add('icon', root.querySelector('.WidgetIcon'))
      const method = root.querySelector('.WidgetToken')
      add(method?.textContent?.trim() ?? '?', method)
      for (const name of root.querySelectorAll('.WidgetArgumentName > .name'))
        add(name.textContent!.trim(), name)
      for (const chip of root.querySelectorAll('[data-testid="frame-input"]'))
        add(chip.textContent!.trim(), chip)
      add('arrow', root.querySelector('[data-testid="frame-toggle"]'))
      return parts.sort((a, b) => a.x - b.x).map((part) => part.label)
    })

  const rows: [string, string[]][] = [
    ['mapped', ['icon', 'map', 'function', 'item', 'arrow']],
    ['problems', ['icon', 'map', 'function', 'item', 'arrow', 'on_problems']],
    ['folded', ['icon', 'fold', 'init', 'function', 'acc', 'item', 'arrow']],
    ['indexed', ['icon', 'map_with_index', 'function', 'index', 'item', 'arrow']],
  ]
  for (const [name, expected] of rows) {
    test(`points 1 and 2: the open \`${name}\` node spans its frame, and its row reads in argument order`, async ({
      editorPage,
      page,
    }) => {
      await mockCalls(page, editorPage)
      const node = editorPage.locateNodes(name)
      const closed = await box(node)
      await frameToggle(node).click()
      await expect(frame(page)).toHaveCount(1)
      await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
      await page.mouse.move(5, 5)
      // Point 1: the node's left, top and right edges are the frame's.
      const open = await box(node)
      const frameBox = await box(frame(page))
      expect(Math.abs(open.x - frameBox.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(open.y - frameBox.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(open.x + open.width - (frameBox.x + frameBox.width))).toBeLessThanOrEqual(1)
      // Never wrapped: still one row high, and every part of the row is inside the node.
      expect(Math.abs(open.height - closed.height)).toBeLessThanOrEqual(1)
      for (const chip of await frameInputs(node).all()) {
        const c = await box(chip)
        expect(c.x + c.width).toBeLessThanOrEqual(open.x + open.width)
      }
      // Point 2: icon and name, the arguments before the function, the function's name and its
      // parameters as chips, the collapse arrow, and the arguments after it.
      expect(await rowParts(node)).toEqual(expected)
      // The lambda's steps summary is not shown while open.
      await expect(frameSummary(node)).toHaveCount(0)
      // The arrow belongs to the function argument: it follows its last chip, and closes the frame.
      const arrow = await box(frameToggle(node))
      const lastChip = await box(frameInputs(node).last())
      expect(arrow.x - (lastChip.x + lastChip.width)).toBeGreaterThanOrEqual(0)
      expect(arrow.x - (lastChip.x + lastChip.width)).toBeLessThanOrEqual(16)
      // Closed again, the node is exactly as it was.
      await frameToggle(node).click()
      await expect(frame(page)).toHaveCount(0)
      await expect
        .poll(async () => {
          const again = await box(node)
          return [again.width, again.height]
        })
        .toEqual([closed.width, closed.height])
    })
  }

  test('point 3: a reordered parameter list is measured again: each edge starts at its chip', async ({
    editorPage,
    page,
  }) => {
    await mockCalls(page, editorPage)
    const node = editorPage.locateNodes('indexed')
    await frameToggle(node).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    // The parameters swap places: the same count and the same total width, other widths in place.
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeVisible()
    await page.evaluate(() => {
      const api = (window as any).__codeEditorApi
      const text: string = api.textContent()
      const from = 'index-> item-> index * item'
      const start = text.indexOf(from)
      api.selectAndReplace(start, start + from.length, 'item-> index-> index * item')
    })
    await expect(frameInputs(node)).toHaveText(['item', 'index'])
    await page.mouse.move(5, 5)
    await page.waitForTimeout(700)
    await expectEdgesAtChips(page, node, 2)
  })

  /**
   * The edges from the parameters of the open node into its first body node: each edge's start
   * (where it comes out of the node's row), by the chip it must come from, in order.
   */
  async function parameterEdges(page: Page, node: Locator) {
    const nodeBox = await box(node)
    const hostId = await node.getAttribute('data-node-id')
    const bodyId = await bodyNodes(page).first().getAttribute('data-node-id')
    const edges: { points: { x: number; y: number }[]; d: string }[] = await page
      .locator(`.GraphEdge[data-source-node-id="${hostId}"][data-target-node-id="${bodyId}"]`)
      .evaluateAll((groups) =>
        groups.map((group) => {
          const path = group.querySelector('path')!
          const matrix = path.getScreenCTM()!
          const length = path.getTotalLength()
          const points: { x: number; y: number }[] = []
          for (let i = 0; i <= 400; i++) {
            const p = path.getPointAtLength((length * i) / 400).matrixTransform(matrix)
            points.push({ x: p.x, y: p.y })
          }
          return { points, d: path.getAttribute('d') ?? '' }
        }),
      )
    edges.sort((a, b) => a.points[0]!.x - b.points[0]!.x)
    const chips = await Promise.all((await frameInputs(node).all()).map(box))
    chips.sort((a, b) => a.x - b.x)
    return {
      paths: edges.map((edge) => edge.points),
      data: edges.map((edge) => edge.d),
      chips,
      rowBottom: nodeBox.y + nodeBox.height,
    }
  }

  /**
   * Every edge from a parameter is seen to come from its own chip: one smooth curve (an SVG cubic,
   * with no straight segment and no corner) that leaves the chip's bottom centre straight down and
   * arrives at its port straight down. Nothing of it runs sideways behind the node's row.
   */
  async function expectEdgesAtChips(page: Page, node: Locator, count: number) {
    await expect.poll(async () => (await parameterEdges(page, node)).paths.length).toBe(count)
    const { paths, data, chips, rowBottom } = await parameterEdges(page, node)
    for (const d of data) {
      expect(d, 'one cubic curve').toMatch(/^M [-\d.e]+ [-\d.e]+ C( [-\d.e]+){6}$/)
      expect(d, 'no line segment, arc or corner').not.toMatch(/[LlHhVvAa]/)
    }
    expect(chips).toHaveLength(count)
    for (const [index, path] of paths.entries()) {
      const chip = chips[index]!
      const inChip = (x: number) => x >= chip.x - 2 && x <= chip.x + chip.width + 2
      const start = path[0]!
      expect(
        Math.abs(start.x - (chip.x + chip.width / 2)),
        'at the chip centre',
      ).toBeLessThanOrEqual(2)
      for (const p of path) {
        // (a) in the first 10 px below the row the edge is under its chip.
        if (p.y >= rowBottom && p.y <= rowBottom + 10)
          expect(inChip(p.x), 'down under the chip').toBe(true)
        // (b) nothing outside the chip's column is at or above the row's bottom: no sideways run
        // behind the row.
        if (!inChip(p.x)) expect(p.y, 'no run behind the row').toBeGreaterThan(rowBottom)
      }
      // It leaves the chip and arrives at the port vertically: its first and last steps are
      // (nearly) straight down.
      const [a, b] = [path[0]!, path[4]!]
      const [y, z] = [path[path.length - 5]!, path[path.length - 1]!]
      expect(b.y - a.y, 'leaves downwards').toBeGreaterThan(0)
      expect(Math.abs(b.x - a.x), 'leaves vertically').toBeLessThan((b.y - a.y) * 0.2)
      expect(z.y - y.y, 'arrives downwards').toBeGreaterThan(0)
      expect(Math.abs(z.x - y.x), 'arrives vertically').toBeLessThan((z.y - y.y) * 0.2)
    }
    // The connection is seen: just below each chip no node covers the edge (elements that take no
    // pointer are not in `elementsFromPoint`, so the boxes are compared).
    for (const chip of chips) {
      const covered = await page.evaluate(
        ({ x, y }) =>
          [...document.querySelectorAll('.GraphNode')].some((el) => {
            const r = el.getBoundingClientRect()
            return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
          }),
        { x: chip.x + chip.width / 2, y: rowBottom + 6 },
      )
      expect(covered, 'the edge below the chip is in view').toBe(false)
    }
  }

  for (const [name, count] of [
    ['mapped', 1],
    ['indexed', 2],
    ['folded', 2],
    ['longrow', 2],
  ] as const) {
    test(
      'point 3: the edges into the body of ' + name + ' start at the bottom of their own chips',
      async ({ editorPage, page }) => {
        await mockCalls(page, editorPage)
        const node = editorPage.locateNodes(name)
        await frameToggle(node).click()
        await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
        await page.mouse.move(5, 5)
        await page.waitForTimeout(500)
        await expectEdgesAtChips(page, node, count)
        for (const c of (await parameterEdges(page, node)).chips)
          expect(c.width).toBeGreaterThanOrEqual(48)
      },
    )
  }

  for (const name of ['mapped', 'result']) {
    test(
      'renaming a lambda parameter in the code editor keeps the frame of ' +
        name +
        ' open on its call',
      async ({ editorPage, page }) => {
        await mockCalls(page, editorPage)
        const node = editorPage.locateNodes(name)
        await frameToggle(node).click()
        await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
        await frameStepper(frame(page)).getByRole('button', { name: 'Next call' }).click()
        await expect(frameStepper(frame(page))).toContainText('call 2 of 3')
        await page.keyboard.press('ControlOrMeta+`')
        await expect(page.locator('.CodeEditor')).toBeVisible()
        await page.evaluate((binding) => {
          const api = (window as any).__codeEditorApi
          const text: string = api.textContent()
          const line = text.indexOf(binding + ' = ')
          const start = text.indexOf('item->', line)
          api.selectAndReplace(start, start + 'item'.length, 'element')
        }, name)
        await expect(frameInputs(node)).toHaveText(['element'])
        // Past the time a node without a lambda waits before its frame is forgotten.
        await page.waitForTimeout(2500)
        await expect(frame(page)).toHaveCount(1)
        await expect(frameInputs(node)).toHaveText(['element'])
        await expect(frameStepper(frame(page))).toContainText('call 2 of 3')
      },
    )
  }

  test('a rename that passes through a lambda without its parameter keeps the frame, and it is back with the parameter', async ({
    editorPage,
    page,
  }) => {
    await mockCalls(page, editorPage)
    const node = editorPage.locateNodes('result')
    await frameToggle(node).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await frameStepper(frame(page)).getByRole('button', { name: 'Next call' }).click()
    await expect(frameStepper(frame(page))).toContainText('call 2 of 3')
    await page.keyboard.press('ControlOrMeta+`')
    await expect(page.locator('.CodeEditor')).toBeVisible()
    // The name is deleted (the arrow and the body stay), and typed again a while later.
    const edit = (name: string, replacing: boolean) =>
      page.evaluate(
        ({ name, replacing }) => {
          const api = (window as any).__codeEditorApi
          const text: string = api.textContent()
          const line = text.indexOf('result = ')
          const arrow = text.indexOf('->', line)
          const start = replacing ? text.lastIndexOf(' ', arrow - 1) + 1 : arrow
          api.selectAndReplace(start, replacing ? arrow : arrow, name)
        },
        { name, replacing },
      )
    await edit('', true)
    await page.waitForTimeout(1800)
    await edit('element', false)
    await expect(frame(page)).toHaveCount(1)
    await expect(frameInputs(node)).toHaveText(['element'])
    await page.waitForTimeout(1500)
    await expect(frame(page)).toHaveCount(1)
  })

  test('points 4 and 5: return and the call picker are docked on the bottom edge, right', async ({
    editorPage,
    page,
  }) => {
    await mockCalls(page, editorPage)
    const node = editorPage.locateNodes('result')
    await frameToggle(node).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    const stepper = frameStepper(frame(page))
    await expect(stepper).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const frameBox = await box(frame(page))
    const ret = await box(frameReturn(frame(page)))
    const nodeBox = await box(node)
    // Point 4: return's bottom edge is the frame's bottom, and its right edge is past the rounded
    // corner's curve (the node's radius, 16) by as much as the node's icon is from the node's left
    // edge: the chip does not poke out of the corner.
    expect(Math.abs(ret.y + ret.height - (frameBox.y + frameBox.height))).toBeLessThanOrEqual(1)
    const icon = await box(node.locator('.WidgetIcon').first())
    const inset = 16 + (icon.x - nodeBox.x)
    expect(Math.abs(frameBox.x + frameBox.width - (ret.x + ret.width) - inset)).toBeLessThanOrEqual(
      1,
    )
    // A flat bottom and rounded top corners.
    const corners = await frameReturn(frame(page)).evaluate((el) => {
      const style = getComputedStyle(el)
      return [
        style.borderTopLeftRadius,
        style.borderBottomLeftRadius,
        style.borderBottomRightRadius,
      ]
    })
    expect(parseFloat(corners[0]!)).toBeGreaterThan(0)
    expect(corners[1]).toBe('0px')
    expect(corners[2]).toBe('0px')
    // The last body line's edge ends in its top.
    const lastId = await bodyNodes(page).nth(1).getAttribute('data-node-id')
    const [end] = await page
      .locator(`.GraphEdge[data-source-node-id="${lastId}"]`)
      .evaluateAll((g) =>
        g.map((group) => {
          const path = group.querySelector('path')!
          const p = path
            .getPointAtLength(path.getTotalLength())
            .matrixTransform(path.getScreenCTM()!)
          return { x: p.x, y: p.y }
        }),
      )
    expect(Math.abs(end!.y - ret.y)).toBeLessThanOrEqual(3)
    // Point 5: the picker is immediately left of return (a small gap), centred on it.
    const picker = await box(stepper)
    expect(ret.x - (picker.x + picker.width)).toBeGreaterThanOrEqual(0)
    expect(ret.x - (picker.x + picker.width)).toBeLessThanOrEqual(12)
    expect(Math.abs(picker.y + picker.height / 2 - (ret.y + ret.height / 2))).toBeLessThanOrEqual(1)
    // The failed chip, then the picker, then return, left to right.
    setMockCallSampleFailed(1)
    await stepper.getByRole('button', { name: 'Next call' }).click()
    const chip = frameFailedChip(frame(page))
    await expect(chip).toHaveText('1 failed')
    const chipBox = await box(chip)
    const pickerAfter = await box(stepper)
    expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(pickerAfter.x)
    expect(Math.abs(chipBox.y + chipBox.height / 2 - (ret.y + ret.height / 2))).toBeLessThanOrEqual(
      1,
    )
    setMockCallSampleFailed(0)
  })

  test('point 5: the labels that take the picker place are docked left of return too', async ({
    editorPage,
    page,
  }) => {
    await mockCalls(page, editorPage)
    const node = editorPage.locateNodes('result')
    setMockCallSampleTotal(0)
    await frameToggle(node).click()
    const label = frameNotRunLabel(frame(page))
    await expect(label).toHaveText('not run')
    const docked = async (target: Locator) => {
      const ret = await box(frameReturn(frame(page)))
      const rect = await box(target)
      expect(ret.x - (rect.x + rect.width)).toBeGreaterThanOrEqual(0)
      expect(ret.x - (rect.x + rect.width)).toBeLessThanOrEqual(12)
      expect(Math.abs(rect.y + rect.height / 2 - (ret.y + ret.height / 2))).toBeLessThanOrEqual(1)
    }
    await docked(label)
    setMockCallSampleTotal(3)
    setMockCallSampleStatus(mockCallSampleRequests.at(-1)!.selections[0]!.expressionId, 'notFound')
    await expect(frameNotFoundLabel(frame(page))).toHaveText('not found')
    await docked(frameNotFoundLabel(frame(page)))
  })

  test('point 5: calls not reported, with its title, is docked left of return', async ({
    editorPage,
    page,
  }) => {
    await mockCalls(page, editorPage)
    setMockCallSamplingUnsupported(true)
    await frameToggle(editorPage.locateNodes('result')).click()
    const label = frameCallsNotReportedLabel(frame(page))
    await expect(label).toHaveText('calls not reported')
    await expect(label).toHaveAttribute('title', /does not report the calls/)
    const ret = await box(frameReturn(frame(page)))
    const rect = await box(label)
    expect(ret.x - (rect.x + rect.width)).toBeLessThanOrEqual(12)
    expect(Math.abs(rect.y + rect.height / 2 - (ret.y + ret.height / 2))).toBeLessThanOrEqual(1)
  })

  test("point 6: the host's own output is where the closed node's is", async ({
    editorPage,
    page,
  }) => {
    await mockCalls(page, editorPage)
    const node = editorPage.locateNodes('mapped')
    const port = async () =>
      await box(
        page.locator(
          `.GraphNodeOutputPorts[data-output-ports-node-id="${await node.getAttribute('data-node-id')}"] .outputPort`,
        ),
      )
    const closed = await box(node)
    const closedPort = await port()
    await frameToggle(node).click()
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    // The output's outline is the node's, now the frame's; its left end is under the node's icon,
    // bottom left, where the closed node's is. Nothing at the right end (return, the picker) is it.
    const openPort = await port()
    expect(Math.abs(openPort.x - closedPort.x)).toBeLessThanOrEqual(1)
    // It reaches down to the frame's bottom edge, which it outlines with the band.
    const frameBox = await box(frame(page))
    expect(
      Math.abs(openPort.y + openPort.height - (frameBox.y + frameBox.height)),
    ).toBeLessThanOrEqual(8)
    expect(openPort.height).toBeGreaterThan(closedPort.height)
    expect(closed.x).toBe((await box(node)).x)
  })

  /** The frame of the block node `result`, open, and its parts. */
  async function openResult(page: Page, editorPage: { locateNodes: (name: string) => Locator }) {
    await mockCalls(page, editorPage)
    const node = editorPage.locateNodes('result')
    await frameToggle(node).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    return node
  }

  async function drag(page: Page, from: { x: number; y: number }, by: { x: number; y: number }) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 4 })
    await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 4 })
    await page.mouse.up()
  }

  /** Where to press each of the frame's resize handles (inside the outline, clear of the host). */
  async function edges(page: Page) {
    const f = await box(frame(page))
    const right = f.x + f.width
    const bottom = f.y + f.height
    return {
      frame: f,
      // The right edge, above the bottom row (the host node covers its top).
      right: { x: right - 3, y: bottom - 60 },
      // The bottom edge, at the left end (the picker and return are at the right end).
      bottom: { x: f.x + 40, y: bottom - 3 },
      // The corner's handle follows the rounded corner (radius 16, 6 px wide inside it).
      corner: { x: right - 16 + 13 * Math.SQRT1_2, y: bottom - 16 + 13 * Math.SQRT1_2 },
    }
  }

  /** The frame's size, from its size when it fitted its content. */
  const grownBy = async (page: Page, fit: { width: number; height: number }) => {
    const b = await box(frame(page))
    return [Math.round(b.width - fit.width), Math.round(b.height - fit.height)]
  }

  test('point 7: the right and bottom edges resize the frame, never below its content, and a double-click resets', async ({
    editorPage,
    page,
  }) => {
    const node = await openResult(page, editorPage)
    const fit = await box(frame(page))
    // The right edge widens it, alone.
    await drag(page, (await edges(page)).right, { x: 160, y: 0 })
    await expect.poll(() => grownBy(page, fit)).toEqual([160, 0])
    // The bottom edge heightens it, alone.
    await drag(page, (await edges(page)).bottom, { x: 0, y: 90 })
    await expect.poll(() => grownBy(page, fit)).toEqual([160, 90])
    const grown = await box(frame(page))
    // The node spans the new width, and return and the picker stay docked bottom right.
    const nodeBox = await box(node)
    expect(Math.abs(nodeBox.x + nodeBox.width - (grown.x + grown.width))).toBeLessThanOrEqual(1)
    const ret = await box(frameReturn(frame(page)))
    expect(Math.abs(grown.x + grown.width - (ret.x + ret.width) - 20)).toBeLessThanOrEqual(1)
    expect(Math.abs(grown.y + grown.height - (ret.y + ret.height))).toBeLessThanOrEqual(1)
    const picker = await box(frameStepper(frame(page)))
    expect(ret.x - (picker.x + picker.width)).toBeLessThanOrEqual(12)
    // The arrow stays with the function argument, after its last chip.
    const arrow = await box(frameToggle(node))
    const lastChip = await box(frameInputs(node).last())
    expect(arrow.x - (lastChip.x + lastChip.width)).toBeGreaterThanOrEqual(0)
    expect(arrow.x - (lastChip.x + lastChip.width)).toBeLessThanOrEqual(16)
    // Dragged back past the content-fit size, each edge stops at it.
    await drag(page, (await edges(page)).right, { x: -600, y: 0 })
    await expect.poll(() => grownBy(page, fit)).toEqual([0, 90])
    await drag(page, (await edges(page)).bottom, { x: 0, y: -40 })
    await expect.poll(() => grownBy(page, fit)).toEqual([0, 50])
    // The corner resizes both.
    await drag(page, (await edges(page)).corner, { x: 70, y: 30 })
    await expect.poll(() => grownBy(page, fit)).toEqual([70, 80])
    // A double-click on an edge is automatic again.
    const { bottom } = await edges(page)
    await page.mouse.dblclick(bottom.x, bottom.y)
    await expect.poll(() => grownBy(page, fit)).toEqual([0, 0])
  })

  test('point 7: no grip; the edges have the resize cursors, and return is inside the rounded outline', async ({
    editorPage,
    page,
  }) => {
    await openResult(page, editorPage)
    const { frame: f, right, bottom, corner } = await edges(page)
    // What is under each press point, and its cursor: the edges' handles, nothing over them (a grip).
    const at = (point: { x: number; y: number }) =>
      page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y)
        return {
          handle:
            el?.closest('[data-testid="frame-resize-handles"]') != null ?
              (el.closest('[data-testid^="resize-handle-"]')?.getAttribute('data-testid') ?? '')
            : null,
          cursor: el ? getComputedStyle(el).cursor : null,
        }
      }, point)
    expect(await at(right)).toEqual({
      handle: 'resize-handle-right',
      cursor: 'ew-resize',
    })
    expect(await at(bottom)).toEqual({
      handle: 'resize-handle-bottom',
      cursor: 'ns-resize',
    })
    expect(await at(corner)).toEqual({
      handle: 'resize-handle-bottom-right',
      cursor: 'nwse-resize',
    })
    // No handle on the left edge (it is the host's), nor outside the outline.
    expect((await at({ x: f.x + 3, y: f.y + f.height - 60 })).handle).toBeNull()
    expect((await at({ x: f.x + f.width + 2, y: f.y + f.height - 60 })).handle).toBeNull()
    // The return chip, border included, is inside the frame's box, and clear of the rounded
    // corner's curve (radius 16) at the right.
    const ret = await box(frameReturn(frame(page)))
    expect(ret.x + ret.width).toBeLessThanOrEqual(f.x + f.width - 16)
    expect(ret.y + ret.height).toBeLessThanOrEqual(f.y + f.height + 0.5)
    expect(ret.x).toBeGreaterThanOrEqual(f.x)
  })

  test('point 7: the edges take nothing from return, the picker, the output port or an edge being drawn, and are not the host', async ({
    editorPage,
    page,
  }) => {
    const node = await openResult(page, editorPage)
    const { frame: f, right } = await edges(page)
    const handleAt = (x: number, y: number) =>
      page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest('[data-testid="frame-resize-handles"]') != null,
        { x, y },
      )
    // Return and the picker are over the bottom edge's handle.
    const ret = await box(frameReturn(frame(page)))
    expect(await handleAt(ret.x + ret.width - 3, ret.y + ret.height - 2)).toBe(false)
    expect(await handleAt(ret.x + 3, ret.y + ret.height - 2)).toBe(false)
    const next = await box(frameStepper(frame(page)).getByRole('button', { name: 'Next call' }))
    expect(await handleAt(next.x + next.width / 2, next.y + next.height - 2)).toBe(false)
    // The host's output port, under the frame's bottom edge (its line and the band below it), is
    // what a press there finds.
    const hostId = await node.getAttribute('data-node-id')
    const portAt = (x: number, y: number) =>
      page.evaluate(
        ({ x, y, hostId }) =>
          document.elementFromPoint(x, y)?.closest(`[data-output-ports-node-id="${hostId}"]`) !=
          null,
        { x, y, hostId },
      )
    for (const dy of [1, 4, 10]) expect(await portAt(f.x + 60, f.y + f.height + dy)).toBe(true)
    // A press on the port there starts an edge, and while it is drawn the edges are not there: a
    // press on the frame's edge is a drop, not a resize.
    await page.mouse.click(f.x + 60, f.y + f.height + 2)
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(1)
    await expect(frame(page).getByTestId('frame-resize-handles')).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('mouse-edited-edge')).toHaveCount(0)
    await expect(frame(page).getByTestId('frame-resize-handles')).toBeAttached()
    // A resize is not the host's: nothing is selected or moved.
    await page.mouse.click(5, 5)
    const before = await box(node)
    await drag(page, right, { x: 50, y: 30 })
    await expect.poll(async () => Math.round((await box(frame(page))).width - f.width)).toBe(50)
    await expect(selectedNodes(page)).toHaveCount(0)
    const after = await box(node)
    expect([after.x, after.y]).toEqual([before.x, before.y])
  })

  test('point 7: a resize is a step of the undo stack, and a saved size is there when the project loads', async ({
    editorPage,
    page,
  }) => {
    const node = await openResult(page, editorPage)
    const fit = await box(frame(page))
    await drag(page, (await edges(page)).corner, { x: 100, y: 60 })
    await expect.poll(() => grownBy(page, fit)).toEqual([100, 60])
    // Undo takes the size back (the frame stays open), redo gives it again.
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(() => grownBy(page, fit)).toEqual([0, 0])
    await expect(frame(page)).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect.poll(() => grownBy(page, fit)).toEqual([100, 60])
    await expect(node).toBeVisible()
  })

  test("point 7: with the visualization attached, the whole box's right edge sets the common width, and closing gives the visualization its width back", async ({
    editorPage,
    page,
  }) => {
    const node = editorPage.locateNodes('result')
    await mockCalls(page, editorPage)
    // The visualization's own width, on the closed node.
    await node.hover()
    await toggleVisualizationButton(node).click()
    const visualization = anyVisualization(node)
    await expect(visualization).toBeVisible()
    await page.mouse.move(5, 5)
    const closedWidth = Math.round((await box(visualization)).width)
    await frameToggle(node).click()
    await expect(bodyNodes(page)).toHaveCount(2)
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.mouse.move(5, 5)
    const attachedPlacement = async () => {
      const f = await box(frame(page))
      const v = await box(visualization)
      return [
        Math.round(v.x - f.x),
        Math.round(v.width - f.width),
        Math.round(v.y - f.y - f.height),
      ]
    }
    await expect.poll(attachedPlacement).toEqual([0, 0, 0])
    const fit = await box(frame(page))
    const vizFit = await box(visualization)
    // The panel's right edge sets the width of both. (Its handle is the visualization's: 3 px each
    // side of the padding edge, of which the panel's clipping keeps the 3 px inside its 2 px
    // border.)
    await expect(resizeHandle(visualization, 'right')).toBeVisible()
    await expect(resizeHandle(visualization, 'left')).toHaveCount(0)
    await drag(
      page,
      { x: vizFit.x + vizFit.width - 3.5, y: vizFit.y + vizFit.height / 2 },
      { x: 120, y: 0 },
    )
    await expect.poll(() => grownBy(page, fit)).toEqual([120, 0])
    await expect.poll(attachedPlacement).toEqual([0, 0, 0])
    // One undo step: the frame's width goes back.
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(() => grownBy(page, fit)).toEqual([0, 0])
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect.poll(() => grownBy(page, fit)).toEqual([120, 0])
    // The frame's own right edge, above, is the same edge.
    await drag(page, (await edges(page)).right, { x: 40, y: 0 })
    await expect.poll(() => grownBy(page, fit)).toEqual([160, 0])
    await expect.poll(attachedPlacement).toEqual([0, 0, 0])
    // The line between them (the frame's bottom edge) sets the frame's height: the panel moves
    // down with it, at its own height.
    await drag(page, (await edges(page)).bottom, { x: 0, y: 30 })
    await expect.poll(() => grownBy(page, fit)).toEqual([160, 30])
    await expect.poll(attachedPlacement).toEqual([0, 0, 0])
    expect(Math.round((await box(visualization)).height)).toBe(Math.round(vizFit.height))
    // The panel's bottom handle sets its height, and not the frame's.
    const v = await box(visualization)
    await expect(resizeHandle(visualization, 'bottom')).toBeVisible()
    await drag(page, { x: v.x + 40, y: v.y + v.height - 3.5 }, { x: 0, y: 50 })
    await expect
      .poll(async () => Math.round((await box(visualization)).height - vizFit.height))
      .toBe(50)
    expect(await grownBy(page, fit)).toEqual([160, 30])
    // Closed: the visualization has its own width again, untouched by the frame's.
    await frameToggle(node).click()
    await expect(frame(page)).toHaveCount(0)
    await expect.poll(async () => Math.round((await box(visualization)).width)).toBe(closedWidth)
  })

  test.describe('saved with the project', () => {
    test.use({
      setupApi: {
        local: () => {
          setMockMainFile(
            [
              'from Standard.Base import all',
              '',
              'main =',
              '    prices = [12.5, 8, 20]',
              '    rate = 1.2',
              '    mapped = prices.map item-> item * rate',
              '',
            ].join('\n'),
          )
          setMockOpenFrames([{ binding: 'mapped', call: 1, size: { width: 520, height: 300 } }])
        },
      },
    })

    test('point 7: a frame loads at its saved size', async ({ editorPage, page }) => {
      await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
      const b = await box(frame(page))
      expect([Math.round(b.width), Math.round(b.height)]).toEqual([520, 300])
      const node = await box(editorPage.locateNodes('mapped'))
      expect(Math.abs(node.width - b.width)).toBeLessThanOrEqual(1)
    })
  })
})

test.describe('Function frames: a wide visualization of the host', () => {
  test.afterEach(restoreMockMainFile)
  test.use({
    setupApi: {
      local: () => {
        setMockMainFile(
          [
            'from Standard.Base import all',
            '',
            'main =',
            '    prices = [12.5, 8, 20]',
            '    narrow = prices.map item-> item * 2',
            '',
          ].join('\n'),
        )
        setMockOpenFrames([
          { binding: 'narrow', call: 1, visualization: { width: 800, height: 200 } },
        ])
      },
    },
  })

  test('does not stretch the open node past its frame: the node is as wide as the frame', async ({
    editorPage,
    page,
  }) => {
    await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
    await page.waitForTimeout(500)
    const frameBox = (await frame(page).boundingBox())!
    const node = (await editorPage.locateNodes('narrow').boundingBox())!
    expect(Math.abs(node.x + node.width - (frameBox.x + frameBox.width))).toBeLessThanOrEqual(1)
  })
})

test.describe('Function frames: one toggle, whatever the widgets are doing', () => {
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
            '    grouped = prices.map (item-> item * rate)',
            '    plain = prices.map item-> item * rate',
            '',
          ].join('\n'),
        ),
    },
  })

  /**
   * Counts, in the page, the arrows and the chips of the frame that a user can see: drawn with a box,
   * and not hidden by `visibility` or a zero `opacity` of themselves or of what holds them. The most
   * either count reaches is kept.
   */
  const watchVisible = (page: Page) =>
    page.evaluate(() => {
      const w = window as any
      w.__visibleMax = { arrows: 0, chips: 0 }
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) return false
        for (let e: Element | null = el; e; e = e.parentElement) {
          const style = getComputedStyle(e)
          if (style.visibility === 'hidden' || style.opacity === '0') return false
        }
        return true
      }
      w.__visibleTimer = setInterval(() => {
        for (const node of document.querySelectorAll('.GraphNode')) {
          const arrows = [...node.querySelectorAll('.WidgetFunctionFrame .toggle')].filter(
            visible,
          ).length
          const chips = [...node.querySelectorAll('.FrameInputChip')].filter(visible).length
          w.__visibleMax.arrows = Math.max(w.__visibleMax.arrows, arrows)
          w.__visibleMax.chips = Math.max(w.__visibleMax.chips, chips)
        }
      }, 4)
    })
  const visibleMax = async (page: Page) => {
    await page.evaluate(() => clearInterval((window as any).__visibleTimer))
    return page.evaluate(() => (window as any).__visibleMax as { arrows: number; chips: number })
  }
  const callInfo = (page: Page, binding: string) =>
    mockMethodCallInfo(page, binding, {
      methodPointer: {
        module: 'Standard.Base.Data.Vector',
        definedOnType: 'Standard.Base.Data.Vector.Vector',
        name: 'map',
      },
      notAppliedArguments: [1],
    })

  // The call's information arrives after the node is drawn: the argument's widgets are redrawn with
  // its name, and the old ones stay for a moment while they leave (`SizeTransition`). A user must
  // never see the outgoing copy's arrow or chips beside the new ones.
  for (const name of ['grouped', 'plain']) {
    for (const open of [false, true]) {
      test(`${name}: no second arrow or chip is visible as the call info arrives, the frame ${open ? 'open' : 'closed'}`, async ({
        editorPage,
        page,
      }) => {
        const node = editorPage.locateNodes(name)
        await expect(frameToggle(node)).toHaveCount(1)
        if (open) await frameToggle(node).click()
        await expect(frameToggle(node)).toHaveCount(1)
        await watchVisible(page)
        await callInfo(page, name)
        await expect(node.locator('.WidgetArgumentName > .name').first()).toBeVisible()
        await page.waitForTimeout(800)
        const max = await visibleMax(page)
        expect(max.arrows).toBe(1)
        expect(max.chips).toBe(open ? 1 : 0)
        await expect(frameToggle(node)).toHaveCount(1)
      })
    }
  }
})

/** Hosts whose rows are of different heights, by the argument before the function. */
const BAND_ROWS = {
  'one line': 'prices.map',
  'a text of five lines': "prices.fold 'one\\ntwo\\nthree\\nfour\\nfive'",
  'a table editor': 'prices.fold (Table.input [["A", ["1", "2", "3"]]])',
}

for (const [name, call] of Object.entries(BAND_ROWS)) {
  test.describe(`Function frames: the port band of a chip in a row with ${name}`, () => {
    test.afterEach(restoreMockMainFile)
    test.use({
      setupApi: {
        local: () =>
          setMockMainFile(
            [
              'from Standard.Base import all',
              'from Standard.Table import all',
              '',
              'main =',
              '    prices = [12.5, 8, 20]',
              `    result = ${call} item->`,
              '        gross = item * 2',
              '        gross.round',
              '',
            ].join('\n'),
          ),
      },
    })

    const box = async (target: Locator) => (await target.boundingBox())!

    test('below the chip, the arrow is shown exactly where a press starts an edge', async ({
      editorPage,
      page,
    }) => {
      // Every press waits for the app to answer.
      test.slow()
      await editorPage
      const node = editorPage.locateNodes('result')
      if (name === 'a table editor') {
        await mockMethodCallInfo(
          page,
          { binding: 'result', expr: 'Table.input [["A", ["1", "2", "3"]]]' },
          {
            methodPointer: {
              module: 'Standard.Table.Table',
              definedOnType: 'Standard.Table.Table.Table',
              name: 'input',
            },
            notAppliedArguments: [],
          },
        )
        await expect(node.locator('.WidgetTableEditor')).toBeVisible()
      }
      await frameToggle(node).click()
      await expect(frame(page)).toHaveCount(1)
      await expect(frameStepper(frame(page))).toContainText('call 1 of 3')
      await page.mouse.move(5, 5)
      await expect(transitioningParts(node)).toHaveCount(0)
      const row = await box(node)
      const chip = await box(frameInputs(node))
      const bottom = row.y + row.height
      if (name === 'one line') expect(row.height).toBeCloseTo(32, 0)
      else expect(row.height).toBeGreaterThan(60)

      const arrow = page.getByTestId('output-suggested-edge')
      const edge = page.getByTestId('mouse-edited-edge')
      const x = chip.x + chip.width * 0.7
      const shown: number[] = []
      const starts: number[] = []
      // From inside the chip's end (a press on the chip itself starts an edge anywhere) to well
      // below the band.
      for (let y = Math.round(chip.y + chip.height) + 2; y < bottom + 26; y += 4) {
        await page.mouse.move(x, y, { steps: 2 })
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        )
        if ((await arrow.count()) > 0) shown.push(Math.round(y - bottom))
        await page.mouse.down()
        await page.mouse.move(x + 12, y, { steps: 3 })
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        )
        if ((await edge.count()) > 0) starts.push(Math.round(y - bottom))
        await page.keyboard.press('Escape')
        await page.mouse.up()
        await expect(edge).toHaveCount(0)
        await page.mouse.move(5, 5)
      }
      expect(starts).toEqual(shown)
      // Along the row's bottom edge, and nowhere in the empty row above it.
      expect(shown.length).toBeGreaterThanOrEqual(3)
      for (const y of shown) {
        expect(y).toBeGreaterThanOrEqual(-11)
        expect(y).toBeLessThanOrEqual(12)
      }
      // The presses beside the band were cancelled drags of the node: it is where it was.
      expect((await box(node)).y).toBeCloseTo(row.y, 0)
    })
  })
}

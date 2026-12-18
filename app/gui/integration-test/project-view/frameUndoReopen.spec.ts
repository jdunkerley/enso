/**
 * @file Undo across a function frame closed and opened again (real-engine run 4 of #997): a node
 * dropped on the open frame, the frame closed and reopened, then every step undone.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'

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
  '',
].join('\n')

test.afterEach(restoreMockMainFile)
test.use({ setupApi: { local: () => setMockMainFile(CODE) } })

const boxOf = async (target: Locator) => (await target.boundingBox())!

/**
 * Wait out the undo manager's capture time: edits closer together than it are one undo step, and a
 * user's separate actions are not.
 */
const pause = (page: Page) => page.waitForTimeout(700)

// FIXME: an existing defect (develop fails the same way), not of frame editing. Undoing the close
// reopens the frame, and `useFrameRelayout` (`frameRelayout.ts`) lays it out as growth: the undo
// of the reopening had released the frame and marked its host as "away" (`toLayOut`), which is
// meant for a host whose line is being edited, not for a frame that was closed. That layout is
// written off the undo stack (`local:derivedMetadata`) and pushes `rate` again, overwriting the
// position the drag wrote; the drag's undo step then changes nothing, and `Y.UndoManager.undo`
// skips it and undoes the opening instead. The drag is never undone.
test.fixme('undo after a frame is closed and reopened brings a node dropped on it back', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const host = locate.graphNodeByBinding(page, 'result')
  const rate = locate.graphNodeByBinding(page, 'rate')
  const frame = locate.functionFrame(page).first()
  await locate.frameToggle(host).click()
  await expect(locate.frameBodyNodes(page)).toHaveCount(4)
  await pause(page)
  const before = await boxOf(rate)

  // `rate` dropped on the frame's empty area, by its bottom-left corner: it overlaps the frame.
  const frameBox = await boxOf(frame)
  const grab = { x: before.x + 10, y: before.y + before.height / 2 }
  const drop = { x: frameBox.x + 30, y: frameBox.y + frameBox.height - 30 }
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  await page.mouse.move((grab.x + drop.x) / 2, (grab.y + drop.y) / 2, { steps: 5 })
  await page.mouse.move(drop.x, drop.y, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await boxOf(rate)).y).toBeGreaterThan(before.y + 50)
  await pause(page)
  const dropped = await boxOf(rate)

  await locate.frameToggle(host).click()
  await expect(frame).toHaveCount(0)
  await pause(page)
  // Reopened, the frame pushes `rate` out of its way.
  await locate.frameToggle(host).click()
  await expect(locate.frameBodyNodes(page)).toHaveCount(4)
  await expect.poll(async () => (await boxOf(rate)).y).toBeGreaterThan(dropped.y)
  await pause(page)

  const at = async () => {
    const box = await boxOf(rate)
    return { x: Math.round(box.x), y: Math.round(box.y) }
  }
  const round = (box: { x: number; y: number }) => ({ x: Math.round(box.x), y: Math.round(box.y) })
  // The reopening undone: closed, `rate` where it was dropped.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frame).toHaveCount(0)
  await expect.poll(at).toEqual(round(dropped))
  // The closing undone: open, `rate` still where it was dropped.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(locate.frameBodyNodes(page)).toHaveCount(4)
  await expect.poll(at).toEqual(round(dropped))
  // The drop undone: `rate` back where it was, the frame open.
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(at).toEqual(round(before))
  await expect(locate.frameBodyNodes(page)).toHaveCount(4)
  // The opening undone.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frame).toHaveCount(0)
})

/**
 * @file A project saved with something open: its nodes are drawn where they were from the first
 * picture on. (A graph this small is measured before it is painted. That the saved sizes are used
 * until then is tested on the store: `homesSizes.test.ts`.)
 */
import { expect, test, type Page } from 'integration-test/base'
import {
  restoreMockMainFile,
  setMockMainFile,
  setMockNodeStates,
  setMockOpenFrames,
} from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'

const CODE = [
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    result = prices.map item->',
  '        gross = item * 2',
  '        net = gross - 1',
  '        net.round',
  '    total = result.sum',
  '    last = total',
  '',
].join('\n')
const PROJECT = 'New Project 1'
const HOMES = { prices: [0, 0], result: [0, 100], total: [0, 170], last: [0, 240] } as const
type Name = keyof typeof HOMES
type Sizes = Record<string, { bareSize: Size; openSize?: Size }>
interface Size {
  width: number
  height: number
}

function mockProject(sizes: Sizes = {}) {
  setMockMainFile(CODE)
  setMockOpenFrames([{ binding: 'result', call: 1 }])
  setMockNodeStates(
    Object.entries(HOMES).map(([binding, [x, y]]) => ({
      binding,
      position: { x, y, home: true as const },
      ...(sizes[binding] ? { sizes: sizes[binding] } : {}),
    })),
  )
}
test.afterEach(restoreMockMainFile)
test.use({ setupApi: { local: () => mockProject(), addDefaultProject: false } })

const NAMES = Object.keys(HOMES) as Name[]
/** Where each node is in the scene. */
const places = (page: Page) =>
  Promise.all(
    NAMES.map((name) =>
      locate.graphNodeByBinding(page, name).evaluate((element) => {
        const { e, f } = new DOMMatrix(getComputedStyle(element).transform)
        return [Math.round(e), Math.round(f)]
      }),
    ),
  )

/** Notes in the page every place that a node of the graph is drawn at, frame by frame. */
async function watchPlaces(page: Page) {
  await page.evaluate(() => {
    const seen: Record<string, string[]> = {}
    ;(window as any)._seenPlaces = seen
    const look = () => {
      for (const element of document.querySelectorAll<HTMLElement>('.GraphNode')) {
        const { transform } = element.style
        // (Before it has a place, a node is not shown.)
        if (getComputedStyle(element).visibility === 'hidden') continue
        const id = element.dataset['nodeId'] ?? ''
        const places = (seen[id] ??= [])
        if (places.at(-1) !== transform) places.push(transform)
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
}

test('a saved project with an open frame opens without a jump', async ({ drivePage, page }) => {
  const editor = drivePage.goToCategory.local().newEmptyProject().waitForEditorToLoad()
  await editor
  await expect(locate.frameBodyNodes(page)).toHaveCount(3)
  // Pushed by the frame, one below the other.
  await expect.poll(async () => (await places(page))[2]![1]).toBeGreaterThan(250)
  let before = await places(page)
  await expect
    .poll(async () => {
      const last = before
      before = await places(page)
      return JSON.stringify(last) === JSON.stringify(before)
    })
    .toBe(true)
  // What the app saves of the sizes (`homesSizes.test.ts`); the mock keeps no metadata.
  const frame = (await locate.functionFrame(page).boundingBox())!
  const host = (await locate.graphNodeByBinding(page, 'result').boundingBox())!
  const size = async (name: Name) => {
    const { width, height } = (await locate.graphNodeByBinding(page, name).boundingBox())!
    return { width: Math.round(width), height: Math.round(height) }
  }
  const openSize = {
    width: Math.round(frame.width),
    height: Math.round(frame.y + frame.height - host.y),
  }
  mockProject({
    result: { bareSize: { width: 200, height: 32 }, openSize },
    total: { bareSize: await size('total') },
    last: { bareSize: await size('last') },
  })
  const drive = editor.goToPage.drive().driveTable.closeProject(PROJECT)
  await drive
  await watchPlaces(page)
  await drive.driveTable.openProject(PROJECT).expectProjectEditorOpened(PROJECT)
  await expect(locate.frameBodyNodes(page)).toHaveCount(3)
  await expect.poll(() => places(page)).toEqual(before)
  const ids = await Promise.all(
    NAMES.map((name) => locate.graphNodeByBinding(page, name).getAttribute('data-node-id')),
  )
  const seen = await page.evaluate(() => (window as any)._seenPlaces as Record<string, string[]>)
  for (const [i, id] of ids.entries())
    expect(seen[id!], `the places of ${NAMES[i]}`).toHaveLength(1)
})

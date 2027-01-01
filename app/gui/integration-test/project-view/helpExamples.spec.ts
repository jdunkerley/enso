/**
 * @file Examples of the help panel that begin with imports: their Copy button, and the imports that
 * pasting them adds (#1282).
 */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Page } from 'integration-test/base'
import { setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from './locate'

const lines = (...code: string[]) => code.join('\n')

const MAIN = lines(
  'from Standard.Base import all',
  '',
  'main =',
  '    data = Data.read',
  '    prices = [12.5, 8, 20]',
  '    result = prices.map item->',
  '        gross = item * 2',
  '        gross.round',
  '    total = result.sum',
  '',
)
const EXAMPLE = lines(
  'from Standard.Table import all',
  'import Standard.Examples',
  '',
  'example_xlsx_to_table = Data.read Examples.xlsx',
)

test.use({ setupApi: { local: () => setMockMainFile(MAIN) } })

async function moduleCode(page: Page): Promise<string> {
  if (!(await page.locator('.CodeEditor').isVisible())) await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
  const code = await page.evaluate(() => (window as any).__codeEditorApi.textContent())
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeHidden()
  return code
}

const copyButtons = (page: Page) =>
  locate.rightDock(page).getByRole('button', { name: 'Copy', exact: true })

/** The help of `Data.read`, whose first two examples import `Standard.Examples`. */
async function openHelp(editorPage: EditorPageActions, page: Page) {
  await editorPage.mockMethodCallInfo('data', {
    methodPointer: {
      module: 'Standard.Base.Data',
      definedOnType: 'Standard.Base.Data',
      name: 'read',
    },
    notAppliedArguments: [],
  })
  await locate.graphNodeIcon(locate.graphNodeByBinding(page, 'data')).click()
  await page.keyboard.press('F1')
  await expect(locate.rightDock(page)).toContainText('Data.read Examples.xlsx')
}

const mockLibraries = (editorPage: EditorPageActions) =>
  editorPage
    .mockSuggestion({ type: 'module', module: 'Standard.Table.Main' })
    .mockSuggestion({ type: 'module', module: 'Standard.Examples.Main', fromCatalogue: true })

async function copyExample(editorPage: EditorPageActions, page: Page) {
  await openHelp(editorPage, page)
  await mockLibraries(editorPage)
  await copyButtons(page).first().click()
  await expect(locate.rightDock(page).getByRole('button', { name: 'Copied' })).toBeVisible()
  // What is done next is an undo step of its own.
  await page.waitForTimeout(600)
}

/** Put the pointer on empty canvas, with nothing selected. */
async function pointAtCanvas(page: Page) {
  const graph = (await locate.graphEditor(page).boundingBox())!
  await page.mouse.click(graph.x + 120, graph.y + graph.height - 120)
}

test('an example with imports can be copied once its libraries are known', async ({
  editorPage,
  page,
}) => {
  await openHelp(editorPage, page)
  await expect(copyButtons(page)).toHaveCount(0)
  await mockLibraries(editorPage)
  await expect(copyButtons(page)).not.toHaveCount(0)
})

test('pasting an example adds the imports that are missing; one undo takes back both', async ({
  editorPage,
  page,
}) => {
  const before = await moduleCode(page)
  await copyExample(editorPage, page)
  // A text editor gets all of the example.
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EXAMPLE)

  await pointAtCanvas(page)
  await page.keyboard.press('ControlOrMeta+v')
  await expect(locate.graphNodeByBinding(page, 'example_xlsx_to_table1')).toExist()
  const pasted = await moduleCode(page)
  expect(pasted).toContain(
    lines(
      'from Standard.Base import all',
      'from Standard.Table import all',
      'import Standard.Examples',
      '',
      'main =',
    ),
  )
  expect(pasted).toContain('    example_xlsx_to_table1 = Data.read Examples.xlsx\n')

  await page.getByTestId('action:graph.undo').click()
  await expect(locate.graphNodeByBinding(page, 'example_xlsx_to_table1')).toHaveCount(0)
  expect(await moduleCode(page)).toBe(before)
  await page.getByTestId('action:graph.redo').click()
  await expect(locate.graphNodeByBinding(page, 'example_xlsx_to_table1')).toExist()

  // A second time, the imports are there.
  await pointAtCanvas(page)
  await page.keyboard.press('ControlOrMeta+v')
  await expect(locate.graphNodeByBinding(page, 'example_xlsx_to_table2')).toExist()
  expect((await moduleCode(page)).match(/import Standard\.Examples/g)).toHaveLength(1)
})

test('pasted into a function frame, the imports go to the top of the module', async ({
  editorPage,
  page,
}) => {
  await copyExample(editorPage, page)
  await locate.frameToggle(locate.graphNodeByBinding(page, 'result')).click()
  await expect(locate.frameBodyNodes(page)).toHaveCount(2)
  const line = locate.frameBodyNodes(page).first()
  await line.locator('.grab-handle').click()
  await expect(line).toBeSelected()
  await page.keyboard.press('ControlOrMeta+v')
  await expect(locate.frameBodyNodes(page)).toHaveCount(3)
  const code = await moduleCode(page)
  expect(code).toContain('import Standard.Examples\n\nmain =')
  expect(code).toMatch(/item->\n {8}gross = item \* 2\n {8}example_xlsx_to_table1 = Data\.read/)
})

test.describe('a name that the project uses itself', () => {
  test.use({
    setupApi: {
      local: () =>
        setMockMainFile(MAIN.replace('\nmain =', '\ntype Examples\n    Value\n\nmain =')),
    },
  })

  test('is not imported, and a message says so', async ({ editorPage, page }) => {
    await copyExample(editorPage, page)
    await pointAtCanvas(page)
    await page.keyboard.press('ControlOrMeta+v')
    await expect(locate.graphNodeByBinding(page, 'example_xlsx_to_table1')).toExist()
    await expect(page.getByTestId('toast-host')).toContainText(
      'Not imported, because this project uses the name for something else: Examples',
    )
    const code = await moduleCode(page)
    expect(code).toContain('from Standard.Table import all')
    expect(code).not.toContain('import Standard.Examples')
  })
})

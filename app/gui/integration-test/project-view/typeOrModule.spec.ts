/** @file A name is a type or the module that defines it: what the component browser writes and imports. */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from './locate'

async function moduleCode(page: Page): Promise<string> {
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
  return page.evaluate(() => (window as any).__codeEditorApi.textContent())
}

/** The module `Standard.Shapes.Grid`, with a type of its name and a function beside it. */
function mockEntries(editorPage: EditorPageActions) {
  const method = {
    type: 'method' as const,
    module: 'Standard.Shapes.Grid',
    arguments: [],
    returnType: 'Standard.Base.Any.Any',
    isStatic: true,
    annotations: [],
  }
  return editorPage
    .mockSuggestion({ type: 'module', module: 'Standard.Shapes.Grid' })
    .mockSuggestion({
      type: 'type',
      module: 'Standard.Shapes.Grid',
      name: 'Grid',
      params: [],
      reexport: 'Standard.Shapes.Main',
    })
    .mockSuggestion({ ...method, name: 'empty_grid', selfType: 'Standard.Shapes.Grid.Grid' })
    .mockSuggestion({
      ...method,
      name: 'grid_of',
      selfType: 'Standard.Shapes.Grid',
      reexport: 'Standard.Shapes.Main',
    })
}

async function pick(page: Page, name: string) {
  await locate.addNewNodeButton(page).click()
  await expect(locate.componentBrowserInput(page)).toBeFocused()
  await locate.componentBrowserInput(page).fill(name)
  await locate.componentBrowserEntry(page).filter({ hasText: name }).click()
  await expect(locate.componentBrowser(page)).toBeHidden()
}

test.afterEach(restoreMockMainFile)

test.describe('a project that imports all of the library', () => {
  const MAIN =
    'from Standard.Base import all\nfrom Standard.Shapes import all\n\nmain =\n    a = 42\n'
  test.use({ setupApi: { local: () => setMockMainFile(MAIN) } })

  test('a function beside the type is called by its name', async ({ editorPage, page }) => {
    await mockEntries(editorPage)
    await pick(page, 'grid_of')
    expect(await moduleCode(page)).toMatch(/import all\n\nmain =\n {4}a = 42\n {4}\w+ = grid_of\n/)
  })
})

test.describe('a project that imports the module', () => {
  const MAIN = 'from Standard.Base import all\nimport Standard.Shapes.Grid\n\nmain =\n    a = 42\n'
  test.use({ setupApi: { local: () => setMockMainFile(MAIN) } })

  test('a method of the type is written through the module', async ({ editorPage, page }) => {
    await mockEntries(editorPage)
    await pick(page, 'empty_grid')
    expect(await moduleCode(page)).toMatch(
      /import Standard\.Shapes\.Grid\n\nmain =\n {4}a = 42\n {4}\w+ = Grid\.Grid\.empty_grid\n/,
    )
  })
})

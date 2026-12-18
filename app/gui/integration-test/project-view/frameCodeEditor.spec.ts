/**
 * @file A host's frame across edits of its line made in the code editor: the frame is open or
 * closed as the user left it, whatever the line's expression becomes.
 */
import { expect, test, type Locator, type Page } from 'integration-test/base'
import { restoreMockMainFile, setMockMainFile } from 'integration-test/mock/lsHandler'
import * as locate from 'integration-test/project-view/locate'
import { functionFrame as frame, frameToggle } from 'integration-test/project-view/locate'
import { mockMethodCallInfo } from './expressionUpdates'

const CODE = [
  'from Standard.Base import all',
  '',
  'main =',
  '    prices = [12.5, 8, 20]',
  '    mapped = prices.map',
  '',
].join('\n')

test.afterEach(restoreMockMainFile)
test.use({ setupApi: { local: () => void setMockMainFile(CODE) } })

async function showCodeEditor(page: Page) {
  if (await page.locator('.CodeEditor').isVisible()) return
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
}

async function moduleCode(page: Page): Promise<string> {
  await showCodeEditor(page)
  return page.evaluate(() => (window as any).__codeEditorApi.textContent())
}

/** Replace `from` with `to` in the code editor, in one edit. */
async function replaceInEditor(page: Page, from: string, to: string) {
  await showCodeEditor(page)
  await page.evaluate(
    ({ from, to }) => {
      const api = (window as any).__codeEditorApi
      const text: string = api.textContent()
      const start = text.indexOf(from)
      if (start < 0) throw new Error(`Not in the editor: ${from}`)
      api.selectAndReplace(start, start + from.length, to)
    },
    { from, to },
  )
  await expect.poll(() => moduleCode(page)).toContain(to)
}

/** Type `text` in the code editor before (or after) the first occurrence of `anchor`. */
async function typeInEditor(page: Page, anchor: string, text: string, where: 'before' | 'after') {
  await showCodeEditor(page)
  await page.evaluate(
    ({ anchor, where }) => {
      const api = (window as any).__codeEditorApi
      const start = (api.textContent() as string).indexOf(anchor)
      if (start < 0) throw new Error(`Not in the editor: ${anchor}`)
      const at = where === 'before' ? start : start + anchor.length
      api.selectAndReplace(at, at, '')
    },
    { anchor, where },
  )
  await page.locator('.CodeEditor .cm-content').focus()
  if (text === 'Backspace') await page.keyboard.press('Backspace')
  else await page.keyboard.type(text)
}

/** The frame of `host` is the node's and is open or closed as asked, and stays so. */
async function expectFrame(page: Page, host: Locator, open: boolean) {
  const check = async () => {
    await expect(frameToggle(host)).toHaveCount(1)
    await expect(frameToggle(host)).toHaveAttribute('aria-expanded', String(open))
    await expect(frame(page)).toHaveCount(open ? 1 : 0)
  }
  await check()
  // The state of a node without a function is dropped a second after the last change: not here.
  await page.waitForTimeout(1500)
  await check()
}

async function hostWithNewFrame(page: Page) {
  const module = 'Standard.Base.Data.Vector'
  await mockMethodCallInfo(page, 'mapped', {
    methodPointer: { module, definedOnType: `${module}.Vector`, name: 'map' },
    notAppliedArguments: [1],
  })
  const host = locate.graphNodeByBinding(page, 'mapped')
  await host.getByTestId('frame-create').click()
  await expect.poll(() => moduleCode(page)).toContain('    mapped = prices.map item-> item\n')
  await expectFrame(page, host, true)
  return host
}

const CALL = 'prices.map item-> item'

test('parentheses put around the call and removed in the code editor leave the frame as it was', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const host = await hostWithNewFrame(page)
  await replaceInEditor(page, `= ${CALL}`, `= (${CALL})`)
  await expectFrame(page, host, true)
  // Closed by the user while the call is in parentheses: it stays closed when they go.
  await frameToggle(host).click()
  await expectFrame(page, host, false)
  await replaceInEditor(page, `= (${CALL})`, `= ${CALL}`)
  await expectFrame(page, host, false)
  // And opened while in parentheses, it stays open.
  await replaceInEditor(page, `= ${CALL}`, `= (${CALL})`)
  await expectFrame(page, host, false)
  await frameToggle(host).click()
  await expectFrame(page, host, true)
  await replaceInEditor(page, `= (${CALL})`, `= ${CALL}`)
  await expectFrame(page, host, true)
})

test('parentheses typed around the call, one at a time, leave the frame as it was', async ({
  editorPage,
  page,
}) => {
  await editorPage
  const host = await hostWithNewFrame(page)
  await typeInEditor(page, CALL, '(', 'before')
  await page.waitForTimeout(300)
  await typeInEditor(page, CALL, ')', 'after')
  await expect.poll(() => moduleCode(page)).toContain(`    mapped = (${CALL})\n`)
  await expectFrame(page, host, true)
  await frameToggle(host).click()
  await expectFrame(page, host, false)
  await typeInEditor(page, `(${CALL})`, 'Backspace', 'after')
  await page.waitForTimeout(300)
  await typeInEditor(page, `= (`, 'Backspace', 'after')
  await expect.poll(() => moduleCode(page)).toContain(`    mapped = ${CALL}\n`)
  await expectFrame(page, host, false)
})

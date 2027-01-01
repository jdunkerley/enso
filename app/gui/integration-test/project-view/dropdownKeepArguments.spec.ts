/**
 * @file A dropdown's new choice keeps the arguments it also has (#1187): the conditions of
 * `filter`, as an argument, in a list item and in a call in rows, with a connection as the value.
 */
import type EditorPageActions from 'integration-test/actions/EditorPageActions'
import { expect, test, type Page } from 'integration-test/base'
import type { MockLocalApi } from 'integration-test/mock/localApi'
import { setMockMainFile } from 'integration-test/mock/lsHandler'
import { mockMethodCallInfo } from './expressionUpdates'
import * as locate from './locate'

const DATA = 'Standard.Base.Data'
const CONDITION_MODULE = 'Standard.Base.Data.Filter_Condition'
const CONDITION = `${CONDITION_MODULE}.Filter_Condition`
const ANY = 'Standard.Base.Any.Any'

test.use({
  setupApi: {
    local: () =>
      setMockMainFile(
        [
          'from Standard.Base import Data',
          '',
          'main =',
          '    limit = 5',
          "    filtered = Data.filter_by 'county' (..Equal limit)",
          '    listed = Data.join_with on=[(..Equal limit)]',
          '',
        ].join('\n'),
      ),
  },
})

const argument = (name: string) => ({
  name,
  reprType: ANY,
  isSuspended: false,
  hasDefault: false,
})

function method(name: string, args: string[]) {
  return {
    type: 'method' as const,
    module: DATA,
    name,
    arguments: args.map(argument),
    selfType: DATA,
    returnType: 'Standard.Base.Data.Numbers.Integer',
    isStatic: true,
    annotations: args,
  }
}

function condition(name: string, args: string[]) {
  return {
    type: 'constructor' as const,
    module: CONDITION_MODULE,
    name,
    arguments: args.map(argument),
    returnType: CONDITION,
    annotations: [],
  }
}

const CHOICES = [
  { name: 'Equal', args: ['to'] },
  { name: 'Not_Equal', args: ['to'] },
  { name: 'Less', args: ['than'] },
  { name: 'Is_Nothing', args: [] },
]

const choiceWidget = {
  type: 'Widget',
  constructor: 'Single_Choice',
  values: CHOICES.map(({ name }) => ({
    type: 'Choice',
    constructor: 'Option',
    value: `..${name}`,
    label: name,
    parameters: [],
  })),
}

async function mockConditions(editorPage: EditorPageActions, page: Page, localApi: MockLocalApi) {
  await editorPage
    .mockSuggestion(method('filter_by', ['column', 'filter']))
    .mockSuggestion(method('join_with', ['on']))
  for (const { name, args } of CHOICES) await editorPage.mockSuggestion(condition(name, args))
  await localApi.updateVisualization('.filter_by', {
    arguments: [['filter', { widget: choiceWidget }]],
  })
  await localApi.updateVisualization('.join_with', {
    arguments: [
      [
        'on',
        {
          widget: {
            type: 'Widget',
            constructor: 'Vector_Editor',
            // eslint-disable-next-line camelcase
            item_editor: choiceWidget,
            // eslint-disable-next-line camelcase
            item_default: '..Equal',
          },
        },
      ],
    ],
  })
  for (const [binding, name] of [
    ['filtered', 'filter_by'],
    ['listed', 'join_with'],
  ] as const) {
    await mockMethodCallInfo(page, binding, {
      methodPointer: { module: DATA, definedOnType: DATA, name },
      notAppliedArguments: [],
    })
  }
}

/** The module's code; the code editor is closed again afterwards. */
async function moduleCode(page: Page): Promise<string> {
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeVisible()
  const code = await page.evaluate(() => (window as any).__codeEditorApi.textContent())
  await page.keyboard.press('ControlOrMeta+`')
  await expect(page.locator('.CodeEditor')).toBeHidden()
  return code
}

/** Open the dropdown of the condition in `node` by its `..`, and pick the choice. */
async function choose(page: Page, node: locate.Node, choice: string) {
  await node.locator('.WidgetSelection').getByText('..', { exact: true }).first().click()
  const dropDown = page.locator('.DropdownWidget:not([data-transitioning])')
  await dropDown.getByRole('button', { name: choice, exact: true }).click()
  await expect(page.locator('.DropdownWidget')).toBeHidden()
}

const FILTERED = "filtered = Data.filter_by 'county' "

test('a condition keeps its connected value, by name and as the main value', async ({
  editorPage,
  page,
  localApi,
}) => {
  await mockConditions(editorPage, page, localApi)
  const node = locate.graphNodeByBinding(page, 'filtered')
  const wires = () => locate.edgesToNode(page, node)
  await expect(await wires()).not.toHaveCount(0)
  const connected = await (await wires()).count()

  await choose(page, node, 'Not_Equal')
  expect(await moduleCode(page)).toContain(`${FILTERED}(..Not_Equal limit)\n`)
  await expect(await wires()).toHaveCount(connected)

  // One undo step.
  await locate.graphEditor(page).press('ControlOrMeta+Z')
  await expect.poll(() => moduleCode(page)).toContain(`${FILTERED}(..Equal limit)\n`)

  // `Less` calls its value `than`.
  await choose(page, node, 'Less')
  expect(await moduleCode(page)).toContain(`${FILTERED}(..Less limit)\n`)
  await expect(await wires()).toHaveCount(connected)

  // `Is_Nothing` takes no value: it is dropped, and choosing back invents nothing.
  await choose(page, node, 'Is_Nothing')
  expect(await moduleCode(page)).toContain(`${FILTERED}..Is_Nothing\n`)
  await choose(page, node, 'Equal')
  expect(await moduleCode(page)).toContain(`${FILTERED}..Equal\n`)
})

test('a condition in a list item keeps its value', async ({ editorPage, page, localApi }) => {
  await mockConditions(editorPage, page, localApi)
  const node = locate.graphNodeByBinding(page, 'listed')
  await choose(page, node, 'Not_Equal')
  expect(await moduleCode(page)).toContain('listed = Data.join_with on=[(..Not_Equal limit)]\n')
})

test('a condition of a call in rows keeps its value', async ({ editorPage, page, localApi }) => {
  await mockConditions(editorPage, page, localApi)
  const node = locate.graphNodeByBinding(page, 'filtered')
  await node.click({ position: { x: 14, y: 14 } })
  await locate.argumentRowsToggle(node).first().click()
  await expect(locate.argumentRows(node).first()).toBeVisible()
  await choose(page, node, 'Not_Equal')
  expect(await moduleCode(page)).toContain(`${FILTERED}(..Not_Equal limit)\n`)
})

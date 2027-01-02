import type { Node, NodeId } from '$/providers/openedProjects/graph'
import testCases from '@/components/GraphEditor/__tests__/clipboardTestCases.json' with { type: 'json' }
import {
  clipboardNodeData,
  copiedNodeMetadata,
  isSpreadsheetTsv,
  nodesFromClipboardContent,
  nodesToClipboardData,
} from '@/components/GraphEditor/graphClipboard'
import { Ast } from '@/util/ast'
import { nodeDocumentationText, nodeFromAst } from '@/util/ast/node'
import { Vec2 } from '@/util/data/vec2'
import { Blob } from 'node:buffer'
import { expect, test } from 'vitest'
import { assertDefined } from 'ydoc-shared/util/assert'
import type { ExternalId, VisualizationMetadata } from 'ydoc-shared/yjsModel'

class MockClipboardItem {
  readonly types: ReadonlyArray<string>

  constructor(private data: Record<string, Blob>) {
    this.types = Object.keys(data)
  }

  getType(type: string): Promise<Blob> {
    const blob = this.data[type]
    assertDefined(blob)
    return Promise.resolve(blob)
  }
}

const testNodeInputs: {
  code: string
  visualization?: VisualizationMetadata
  colorOverride?: string
}[] = [
  { code: '2 + 2' },
  { code: 'foo = bar' },
  { code: '## Documentation\n2 + 2', colorOverride: 'mauve' },
  { code: '## Documentation\nfoo = 2 + 2' },
]
const testNodes = testNodeInputs.map(({ code, visualization, colorOverride }) => {
  const root = [...Ast.parseBlock(code).statements()][0]!
  root.setNodeMetadata({ visualization, colorOverride })
  const node = nodeFromAst(root, false)
  assertDefined(node)
  // `nodesToClipboardData` only needs the `NodeDataFromAst` fields of `Node`, because it reads the metadata directly
  // from the AST.
  return node as Node
})
test.each([...testNodes.map((node) => [node]), testNodes])(
  'Copy and paste nodes',
  async (...sourceNodes) => {
    const clipboardItem = clipboardItemFromTypes(nodesToClipboardData(sourceNodes))
    const pastedNodes = await nodesFromClipboardContent([clipboardItem])
    sourceNodes.forEach((sourceNode, i) => {
      const documentation = nodeDocumentationText(sourceNode) || undefined
      expect(pastedNodes[i]?.documentation).toBe(documentation)
      expect(pastedNodes[i]?.expression).toBe(sourceNode.innerExpr.code())
      expect(pastedNodes[i]?.metadata?.colorOverride).toBe(sourceNode.colorOverride)
      expect(pastedNodes[i]?.metadata?.visualization).toBe(sourceNode.vis)
    })
  },
)

function clipboardItemFromTypes(types: Record<string, string>): ClipboardItem {
  return new MockClipboardItem(
    Object.fromEntries(Object.entries(types).map(([key, value]) => [key, new Blob([value])])),
  ) as any
}

/* Creating a new test case:
 *
 * Obtaining `raw` clipboard HTML data from a spreadsheet:
 * - Copy a range of a spreadsheet in the source application
 * - In Chrome/Chromium, go to `https://evercoder.github.io/clipboard-inspector/`
 * - Paste into the page with the keyboard (not the button on the page)
 *   [the keyboard binding uses the legacy API, which Chromium doesn't sanitize]
 * - In the resulting type/getData(type) table, click "Copy as plain text" in the `text/html` row.
 *
 * Obtaining browser-sanitized HTML data from raw data:
 * 1. Load the raw data into the clipboard as 'text/html':
 *   - In Chromium, create a new tab and open the Developer Console
 *   - In the console, set `htmlData = <pasted raw HTML>`
 *   - Run: `setTimeout(async () => { await window.navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([htmlData], { type: 'text/html' })})]); console.log('ok') }, 2000)`
 *   - After pressing Enter, quickly click the document background
 *   - Wait for 'ok' to be logged to the console
 * 2. In the target browser, go to `https://evercoder.github.io/clipboard-inspector/`
 *   - Click the "Paste using the Clipboard API" button
 *     [the button reads the clipboard via the async API with the default options, obtaining sanitized data]
 *   - Copy the `text/html` data
 */
type BrowserNameAndVersion = `${string}-${string}`
interface RecognitionCase {
  spreadsheet: string
  html: Record<BrowserNameAndVersion, string> & { raw: string }
}
interface FullStackCase extends RecognitionCase {
  plainText: string
  ensoCode: string
}
type SpreadsheetTestCase = RecognitionCase | FullStackCase
const spreadsheetTestCases: SpreadsheetTestCase[] = testCases.spreadsheetTestCases

test.each(spreadsheetTestCases)('Spreadsheet test case: $spreadsheet', async (testCase) => {
  for (const [version, htmlContent] of Object.entries(testCase.html)) {
    expect(isSpreadsheetTsv(htmlContent), `${version} version`).toBe(true)
    if ('plainText' in testCase) {
      const nodes = await nodesFromClipboardContent([
        clipboardItemFromTypes({
          'text/html': htmlContent,
          'text/plain': testCase.plainText,
        }),
      ])
      expect(nodes.length).toBe(1)
      assertDefined(nodes[0])
      expect(nodes[0].expression).toBe(testCase.ensoCode)
    }
  }
})

test('a copied node does not carry the place it was pushed from', () => {
  const metadata = {
    position: { x: 0, y: 202 },
    colorOverride: '#ff0000',
    displaced: { home: { x: 0, y: 52 }, at: { x: 0, y: 202 }, by: [] },
  }
  expect(copiedNodeMetadata(metadata)).toEqual({
    position: { x: 0, y: 202 },
    colorOverride: '#ff0000',
  })
  expect(metadata.displaced).toBeDefined()
})

test('a copied line of a function frame carries where it is drawn, not its place in the frame', async () => {
  const lines = ['a = item * 2', 'a + 1'].map((code, index) => {
    const root = [...Ast.parseBlock(code).statements()][0]!
    // Saved relative to the frame; the second line has no place of its own (it is stacked).
    if (index === 0) root.setNodeMetadata({ position: { x: 10, y: 20 } })
    const node = nodeFromAst(root, false)
    assertDefined(node)
    return {
      ...node,
      frameHost: 'host' as NodeId,
      position: new Vec2(300 + index * 50, 400 + index * 80),
    } as Node
  })
  const clipboardItem = clipboardItemFromTypes(nodesToClipboardData(lines))
  const pasted = await nodesFromClipboardContent([clipboardItem])
  expect(pasted.map((node) => node.expression)).toEqual(['item * 2', 'a + 1'])
  expect(pasted.map((node) => node.metadata?.position)).toEqual([
    { x: 300, y: 400 },
    { x: 350, y: 480 },
  ])
})

test('a copy does not carry where the user put the node among others, nor does a paste', async () => {
  const position = {
    x: 0,
    y: 202,
    h: 60,
    w: 480,
    home: true as const,
    contacts: [{ id: 'p' as ExternalId, gap: 10 }],
    earlier: { x: 0, y: 52 },
  }
  expect(copiedNodeMetadata({ position })).toEqual({ position: { x: 0, y: 202, h: 60, w: 480 } })
  expect(position.contacts).toHaveLength(1)
  // What another version of the IDE put on the clipboard.
  const displaced = { home: { x: 0, y: 52 }, at: { x: 0, y: 202 }, by: [] }
  const written = clipboardNodeData([{ expression: 'a', metadata: { position, displaced } }])
  const pasted = await nodesFromClipboardContent([clipboardItemFromTypes(written)])
  expect(pasted).toEqual([
    { expression: 'a', metadata: { position: { x: 0, y: 202, h: 60, w: 480 } } },
  ])
})

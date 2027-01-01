import type { CopiedNode } from '@/components/GraphEditor/copiedNode'
import * as Ast from 'ydoc-shared/ast'
import { ensoMarkdownParser } from 'ydoc-shared/ast/ensoMarkdown'

/**
 * Vertical distance between the pasted nodes of an example: `DEFAULT_NODE_SIZE.y` (32, in
 * `ComponentBrowser/placement.ts`) plus a gap. Not imported, to keep this module loadable by the
 * docs-site generator.
 */
const NODE_STEP = 56

/** The lines without `most` of the indentation that all the non-blank ones share. */
function withoutSharedIndent(lines: string[], most = 0): string[] {
  const indents = lines.filter((line) => line.trim()).map((line) => line.search(/\S/))
  const cut = indents.length ? Math.min(...indents) - most : 0
  return cut > 0 ? lines.map((line) => line.slice(cut)) : lines
}

/** The example's code, as it is copied. */
export function exampleCodeText(code: string): string {
  return withoutSharedIndent(code.split('\n')).join('\n').trim()
}

/**
 * Documentation Markdown with the code of each fenced block flush with its fence: doc comments
 * indent it by however much their source happens to. The help panel and the docs site both show it
 * so.
 */
export function dedentFencedCode(markdown: string): string {
  const replacements: { from: number; to: number; text: string }[] = []
  ensoMarkdownParser.parse(markdown).iterate({
    enter: (node) => {
      if (node.name !== 'FencedCode') return
      const column = node.from - (markdown.lastIndexOf('\n', node.from - 1) + 1)
      const code = node.node.getChild('CodeText')
      if (!code) return false
      // `CodeText` starts after its first line's indentation; take that line whole.
      const from = markdown.lastIndexOf('\n', code.from - 1) + 1
      const lines = markdown.slice(from, code.to).split('\n')
      replacements.push({ from, to: code.to, text: withoutSharedIndent(lines, column).join('\n') })
      return false
    },
  })
  let result = markdown
  for (const { from, to, text } of replacements.reverse()) {
    result = result.slice(0, from) + text + result.slice(to)
  }
  return result
}

/** An import. (One that follows other code, or stands alone, is an expression to the parser of a block.) */
function isImport(statement: Ast.Statement): boolean {
  return /^(import|from\s.*\simport)\s/.test(statement.code().trim())
}

function hasInvalid(ast: Ast.Ast): boolean {
  let invalid = false
  Ast.visitRecursive(ast, (node) => {
    if (node instanceof Ast.Invalid) invalid = true
    return !invalid
  })
  return invalid
}

/**
 * The nodes an example pastes as: each top-level statement one node, an assignment keeping its
 * name, stacked downwards. Imports are no nodes: every node carries all import lines of the example.
 * Undefined when the example does not parse or has no statement, so the
 * panel shows no Copy button for it.
 */
export function exampleToNodes(code: string): CopiedNode[] | undefined {
  const block = Ast.parseBlock(exampleCodeText(code))
  if (hasInvalid(block)) return undefined
  const nodes: CopiedNode[] = []
  const imports: string[] = []
  for (const statement of block.statements()) {
    const position = { x: 0, y: nodes.length * NODE_STEP }
    if (isImport(statement)) {
      imports.push(statement.code().trim())
    } else if (statement instanceof Ast.Assignment) {
      nodes.push({
        binding: statement.pattern.code(),
        expression: statement.expression.code(),
        metadata: { position },
      })
    } else if (statement instanceof Ast.ExpressionStatement) {
      nodes.push({ expression: statement.expression.code(), metadata: { position } })
    } else {
      return undefined
    }
  }
  if (!nodes.length) return undefined
  return imports.length ? nodes.map((node) => ({ ...node, imports })) : nodes
}

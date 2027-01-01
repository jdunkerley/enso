import type { CopiedNode } from '@/components/GraphEditor/copiedNode'
import * as Ast from 'ydoc-shared/ast'

/** A `# → value` line: an example's stated result, shown but never pasted. */
export const RESULT_LINE = /^\s*#\s*→/

/**
 * Vertical distance between the pasted nodes of an example: `DEFAULT_NODE_SIZE.y` (32, in
 * `ComponentBrowser/placement.ts`) plus a gap. Not imported, to keep this module loadable by the
 * docs-site generator.
 */
const NODE_STEP = 56

/** The example's code without its result line(s), and without the indentation that all its lines share. */
export function exampleCodeText(code: string): string {
  const lines = code.split('\n').filter((line) => !RESULT_LINE.test(line))
  const indents = lines.filter((line) => line.trim()).map((line) => line.search(/\S/))
  const shared = Math.min(...indents)
  return lines
    .map((line) => line.slice(shared))
    .join('\n')
    .trim()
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

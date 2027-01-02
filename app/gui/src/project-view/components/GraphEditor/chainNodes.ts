/**
 * @file The components a visualization's node is split into when it is a chain of method calls:
 * one for each call, each reading the one before it.
 */
import { Ast } from '@/util/ast'
import type { Identifier } from '@/util/ast/abstract'

/** One component of a split chain, and its place in the layout of all of them. */
export interface ChainNode {
  expression: string
  /** The name the components that read this one call it by, until they all have their names. */
  placeholder: Identifier | undefined
  /** Calls between the source and this component: its row. */
  depth: number
  column: number
  /** Whether a chain ends here: a result the gesture asked for. */
  end: boolean
}

/** What `expr` calls a method of, when it is a method call or a field access. */
function receiverOf(expr: Ast.Ast): Ast.Ast | undefined {
  let called = expr
  while (called instanceof Ast.App) called = called.function
  return called instanceof Ast.PropertyAccess ? called.lhs : undefined
}

/**
 * The method calls `code` applies one after another to `source`, each as it is written after its
 * receiver and the dot; `undefined` when `code` is anything else.
 */
export function chainSteps(code: string, source: string): string[] | undefined {
  let expr: Ast.Ast | undefined = Ast.parseExpression(code)
  const steps: string[] = []
  while (expr != null && !(expr instanceof Ast.Ident && expr.code() === source)) {
    const receiver = receiverOf(expr)
    if (receiver == null) return undefined
    steps.unshift(
      expr
        .code()
        .slice(receiver.code().length)
        .replace(/^\s*\.\s*/, ''),
    )
    expr = receiver
  }
  return expr != null && steps.length > 0 ? steps : undefined
}

/**
 * The components to make of `expressions`, each applied to `source`, with one for each method call.
 * Calls that chains begin with alike are made once, and their components shared. `undefined` when
 * no expression is more than one call: they are made as they are.
 */
export function splitChains(
  expressions: readonly string[],
  source: string,
): ChainNode[] | undefined {
  const chains = expressions.map((code) => ({ code, steps: chainSteps(code, source) }))
  if (!chains.some(({ steps }) => steps != null && steps.length > 1)) return undefined
  const nodes: ChainNode[] = []
  const made = new Map<string, ChainNode>()
  let columns = 0
  for (const { code, steps } of chains) {
    if (steps == null) {
      nodes.push({
        expression: code,
        placeholder: undefined,
        depth: 0,
        column: columns++,
        end: true,
      })
      continue
    }
    let previous = source
    let node: ChainNode | undefined
    let branched = false
    for (const [depth, step] of steps.entries()) {
      const expression = `${previous}.${step}`
      node = made.get(expression)
      if (node == null) {
        const placeholder = `enso_chain_step_${nodes.length + 1}` as Identifier
        node = { expression, placeholder, depth, column: columns, end: false }
        made.set(expression, node)
        nodes.push(node)
        branched = true
      }
      previous = node.placeholder!
    }
    node!.end = true
    if (branched) columns++
  }
  return nodes
}

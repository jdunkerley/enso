import { Ast } from '@/util/ast'

/** `False`, `Boolean.False` or `..False`, perhaps in parentheses. */
function isLiteralFalse(ast: Ast.Expression): boolean {
  if (ast instanceof Ast.Group) return ast.expression != null && isLiteralFalse(ast.expression)
  if (ast instanceof Ast.Ident) return ast.code() === 'False'
  if (ast instanceof Ast.AutoscopedIdentifier) return ast.identifier.code() === 'False'
  return (
    ast instanceof Ast.PropertyAccess && ast.lhs?.code() === 'Boolean' && ast.rhs.code() === 'False'
  )
}

/**
 * Whether the code sets a component to run on each run, also while writing is disabled: an argument
 * named `write_operation` that is literally `False`. A positional argument, or a value worked out
 * elsewhere, is not seen.
 */
export function writesOnEachRun(ast: Ast.Ast): boolean {
  let found = false
  Ast.visitRecursive(ast, (node) => {
    if (node instanceof Ast.App && node.argumentName?.code() === 'write_operation')
      found ||= isLiteralFalse(node.argument)
    return !found
  })
  return found
}

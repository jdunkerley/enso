/** @file Checks of the syntax of a parsed expression. */
import { Ast } from '@/util/ast'

/** Whether the parser marked any part of `ast` as invalid. */
export function hasSyntaxError(ast: Ast.Ast): boolean {
  let found = false
  Ast.visitRecursive(ast, (node) => {
    if (node instanceof Ast.Invalid) found = true
    return !found
  })
  return found
}

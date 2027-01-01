/** @file What a method's last line says it returns. */
import { Ast } from '@/util/ast'

/**
 * Whether the expression is `Nothing` written out: what deleting a method's output leaves when no
 * other line gives that, so that there is then nothing to delete.
 */
export function isWrittenNothing(expression: Ast.Ast): boolean {
  return /^(Standard\.Base\.)?(Nothing\.)?Nothing$/.test(Ast.unwrapGroups(expression).code())
}

/**
 * Whether the expression is only a name for a value the method has already: a line's, a
 * parameter's, or `Nothing`. Anything else computes something.
 */
export function isReference(expression: Ast.Ast, method: Ast.FunctionDef): boolean {
  if (isWrittenNothing(expression)) return true
  const value = Ast.unwrapGroups(expression)
  if (!(value instanceof Ast.Ident)) return false
  const name = value.code()
  const bound = (pattern: Ast.Ast) => Ast.unwrapGroups(pattern).code() === name
  if (method.argumentDefinitions.some(({ pattern }) => bound(pattern.node))) return true
  const body = method.body
  return (
    body instanceof Ast.BodyBlock &&
    [...body.statements()].some(
      (statement) => statement instanceof Ast.Assignment && bound(statement.pattern),
    )
  )
}

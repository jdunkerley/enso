/** @file Which arguments are known by their place in the code. */
import { Ast } from '@/util/ast'

/**
 * Whether `call` is given an argument by its place, further out: `call 2`, also with `call` in
 * parentheses, `call <| 2` and `2 |> call`; and in a composition (`>>`, `<<`), which passes one on.
 * Without an argument that `call` has now, that one would fill its parameter instead.
 */
export function takesPositionalArgument(call: Ast.Ast): boolean {
  let called = call
  for (let holder = called.parent(); holder != null; holder = called.parent()) {
    if (holder instanceof Ast.App) {
      if (holder.function.id !== called.id) return false
      if (holder.argumentName == null) return true
    } else if (holder instanceof Ast.OprApp) {
      const operator = holder.operator.ok ? holder.operator.value.code() : undefined
      if (operator === '>>' || operator === '<<') return true
      const isCalled =
        operator === '<|' ? holder.lhs?.id === called.id
        : operator === '|>' ? holder.rhs?.id === called.id
        : false
      return isCalled
    } else if (!(holder instanceof Ast.Group || holder instanceof Ast.TypeAnnotated)) return false
    called = holder
  }
  return false
}

/** @file Disconnecting an edge into an item that a list does not draw. */
import { Ast } from '@/util/ast'
import type { AstId } from '@/util/ast/abstract'

/** What to put in place of an expression; nothing is an unset value (`_`). */
interface Replacement {
  origin: AstId
  value: Ast.Owned<Ast.MutableExpression> | undefined
}

/**
 * What disconnecting `connected`, somewhere in an item, replaces. No widget of a call draws it, which
 * would know the call's parameters, so only what the code says by itself is done: an argument goes
 * when that leaves the other arguments as they are, and an operator with its right operand. Anything
 * else becomes unset, where it is.
 */
export function disconnectHidden(edit: Ast.MutableModule, connected: AstId): Replacement {
  // The whole value: `x` is in parentheses, with a type, where it was converted to one.
  let value: Ast.MutableAst = edit.get(connected)
  let holder = value.parent()
  while (holder instanceof Ast.MutableGroup || holder instanceof Ast.MutableTypeAnnotated) {
    value = holder
    holder = value.parent()
  }
  if (holder instanceof Ast.MutableApp && holder.argument.id === value.id)
    if (holder.argumentName != null || !isBeforePositional(holder))
      return { origin: holder.id, value: holder.function.take() }
  if (holder instanceof Ast.MutableOprApp && holder.rhs?.id === value.id && holder.lhs)
    return { origin: holder.id, value: holder.lhs.take() }
  return { origin: value.id, value: undefined }
}

/** Whether an argument after that of `call` is known by its place: without this one it is another's. */
function isBeforePositional(call: Ast.App): boolean {
  let inner = call
  for (let outer = inner.parent(); outer instanceof Ast.App; outer = inner.parent()) {
    if (outer.function.id !== inner.id) return false
    if (outer.argumentName == null) return true
    inner = outer
  }
  return false
}

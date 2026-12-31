/** @file Disconnecting an edge into an item that a list does not draw. */
import { isLambda } from '@/components/GraphEditor/widgets/WidgetFunction/hiddenParameters'
import { Ast } from '@/util/ast'
import type { AstId } from '@/util/ast/abstract'
import { takesPositionalArgument } from '@/util/ast/positionalArguments'

/** What to put in place of an expression; nothing is an unset value (`_`). */
interface Replacement {
  origin: AstId
  value: Ast.Owned<Ast.MutableExpression> | undefined
}

/**
 * What disconnecting `connected`, somewhere in an item, replaces. No widget of a call draws it, which
 * would know the call's parameters, so only what the code says by itself is done: an argument goes
 * when no other can take its place, and an operator with its right operand. Anything else becomes
 * unset, where it is.
 */
export function disconnectHidden(edit: Ast.MutableModule, connected: AstId): Replacement {
  // The whole value: `x` is in parentheses, with a type, where it was converted to one.
  let value: Ast.MutableAst = edit.get(connected)
  let holder = value.parent()
  while (holder instanceof Ast.MutableGroup || holder instanceof Ast.MutableTypeAnnotated) {
    value = holder
    holder = value.parent()
  }
  const unset = { origin: value.id, value: undefined }
  if (holder == null || takesPositionalArgument(holder)) return unset
  if (holder instanceof Ast.MutableApp && holder.argument.id === value.id)
    return { origin: holder.id, value: holder.function.take() }
  // An arrow is an operator to the parser: what a function returns is no operand.
  if (holder instanceof Ast.MutableOprApp && !isLambda(holder))
    if (holder.rhs?.id === value.id && holder.lhs)
      return { origin: holder.id, value: holder.lhs.take() }
  return unset
}

/** @file Removing a written argument of a call, as disconnecting it does. */
import { Ast } from '@/util/ast'
import type { AstId } from '@/util/ast/abstract'
import { takesPositionalArgument } from '@/util/ast/positionalArguments'
import { ArgumentAst, type ArgumentApplication } from '@/util/callTree'
import { isIdentifier } from '@/util/qualifiedName'

/**
 * Prepare the call for removing the argument of `removed`, one of its `applications` (from the
 * outermost in): the arguments after it that are known by their place would each fill the parameter
 * before, so they are given by name. Returns `false`, with nothing changed, when that cannot be: a
 * parameter's name is not known, or the argument that would take the place is outside the call
 * (`(foo x) 2`). The argument can then only be unset, where it is.
 */
export function keepArgumentsInPlace(
  edit: Ast.MutableModule,
  applications: readonly ArgumentApplication[],
  removed: ArgumentApplication,
): boolean {
  const written = applications.filter(({ argument }) => argument instanceof ArgumentAst)
  if (written[0] == null || takesPositionalArgument(written[0].appTree)) return false
  const renamed: { call: AstId; name: Ast.Identifier }[] = []
  for (const { appTree, argument } of written.slice(0, written.indexOf(removed))) {
    if (!(appTree instanceof Ast.App) || appTree.argumentName != null) continue
    const name = argument.argInfo?.name
    if (name == null || !isIdentifier(name)) return false
    renamed.push({ call: appTree.id, name })
  }
  for (const { call, name } of renamed) {
    const app = edit.get(call)
    if (app instanceof Ast.MutableApp) app.setArgumentName(name)
  }
  return true
}

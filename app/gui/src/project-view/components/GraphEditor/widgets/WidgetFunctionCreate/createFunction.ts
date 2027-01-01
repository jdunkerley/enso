/**
 * @file Creating the function of an argument: what the `+` of `WidgetFunctionCreate.vue` and the
 * "Create function" entry of a call's ＋ menu do.
 */
import type { GraphStore } from '$/providers/openedProjects/graph/graph'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { newFunctionCode } from '$/providers/openedProjects/graph/newFunction'
import type { HandledUpdate } from '$/providers/openedProjects/widgetRegistry'
import { Ast } from '@/util/ast'
import { Err } from 'enso-common/src/utilities/data/result'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/**
 * Write a function of the declared `type` into an argument of the node `hostId` and open its frame,
 * in one edit. `write` puts the function in the argument's place in the call, as the call's widget
 * puts any value.
 */
export function createFunction(
  graph: Pick<GraphStore, 'createNodeFrame' | 'db'>,
  hostId: ExternalId,
  type: string,
  write: (edit: Ast.MutableModule, lambda: Ast.Owned<Ast.MutableExpression>) => HandledUpdate,
) {
  // A name is taken when the method binds it where the function is written: a line's name, a
  // parameter of the method, a function defined in it. The parameters of other nodes' functions
  // are not in scope here, so two `map`s both get `item`.
  const code = newFunctionCode(type, (name) => graph.db.isNameBoundInMethodScope(name))
  if (code == null) return
  return graph.createNodeFrame(asNodeId(hostId), (edit) => {
    const lambda = Ast.parseExpression(code, edit)
    if (lambda == null) return Err(`Cannot parse the new function \`${code}\`.`)
    return write(edit, lambda)
  })
}

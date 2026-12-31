/** @file Removing a written argument of a call, as disconnecting it does. */
import type { GraphDb, MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import type { PortId } from '@/providers/portInfo'
import { assert, assertUnreachable } from '@/util/assert'
import { Ast } from '@/util/ast'
import {
  ArgumentApplication,
  callArgumentMatching,
  getMethodCallInfoRecursively,
  interpretCall,
} from '@/util/callTree'
import { partitionPoint } from '@/util/data/array'
import { isIdentifier } from '@/util/qualifiedName'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'

/** The value to put in place of a port, when the removal is not done in the edit already. */
type Replacement = { origin: PortId; value: Ast.Owned<Ast.MutableExpression> } | undefined

/**
 * Remove the argument of `argApp`, one of `applications` (the call's, from the outermost in):
 * a named argument goes, and so does a positional one, with those after it written by name;
 * an operator goes with its right operand.
 */
export function removeArgument(
  edit: Ast.MutableModule,
  applications: readonly ArgumentApplication[],
  argApp: ArgumentApplication,
  callInfo: MethodCallInfo | undefined,
  db: Pick<GraphDb, 'getExpressionInfo' | 'isNodeId'>,
): Result<Replacement, string> {
  // HACK: Temporarily modify expression info to include the deleted argument on a list, so it
  // immediately appears back as a placeholder after deletion, before the engine respones.
  // The engine will soon send another expression update, overwriting this change anyway.
  //
  // This update is unfortunately not saved in the undo stack. Undoing and redoing the edit will
  // still cause the placeholder to glitch out temporarily, but this is good enough for now.
  // Proper fix would involve adding a proper "optimistic response" mechanism that can also be
  // saved in the undo transaction.
  const deletedArgIdx = argApp.argument.index
  if (deletedArgIdx != null && callInfo) {
    // Grab original expression info data straight from DB, so we modify the original state.
    const notAppliedArguments = db.getExpressionInfo(callInfo.methodCallSource)?.methodCall
      ?.notAppliedArguments
    if (notAppliedArguments != null) {
      const insertAt = partitionPoint(notAppliedArguments, (i) => i < deletedArgIdx)
      if (notAppliedArguments[insertAt] != deletedArgIdx) {
        // Insert the deleted argument back to the method info. This directly modifies observable
        // data in `ComputedValueRegistry`. That's on purpose.
        notAppliedArguments.splice(insertAt, 0, deletedArgIdx)
      }
    }
  }

  const { appTree } = argApp
  if (appTree instanceof Ast.App && appTree.argumentName != null) {
    // Named argument can always be removed immediately. Replace the whole application with its
    // target, effectively removing the argument from the call.
    return Ok({ value: edit.getVersion(appTree.function).take(), origin: appTree.id })
  }
  if (appTree instanceof Ast.OprApp) {
    // Infix application is removed as a whole. Only the target is kept.
    return appTree.lhs ?
        Ok({ value: edit.getVersion(appTree.lhs).take(), origin: appTree.id })
      : Err('Cannot remove operand of infix without target')
  }
  // Removing a positional argument. Since the update of this kind can affect following arguments, it
  // may be necessary to replace the AST for multiple levels of application.
  //
  // Traverse the application chain, starting from the outermost application and going
  // towards the innermost target.
  for (const innerApp of applications) {
    assert(innerApp.appTree instanceof Ast.App)
    if (innerApp.appTree.id === appTree.id) {
      // Found the application with the argument to remove. Skip the argument and use the
      // application target's code. This is the final iteration of the loop.
      const app = edit.getVersion(innerApp.appTree)
      // If the modified application is a node root, preserve its identity and metadata.
      if (db.isNodeId(app.externalId)) app.updateValue((app) => app.function.take())
      else app.update((app) => app.function.take())
      return Ok(undefined)
    }
    // Positional arguments following the deleted argument must all be rewritten to named.
    const name = innerApp.argument.argInfo?.name
    if (name && isIdentifier(name) && !innerApp.appTree.argumentName)
      edit.getVersion(innerApp.appTree).setArgumentName(name)
  }
  assertUnreachable()
}

/**
 * The same for an argument that no widget draws (a call in an item that a list does not draw): the
 * call is read as its widgets would read it. `undefined` when `argument` is no argument of a call.
 */
export function removeUndrawnArgument(
  edit: Ast.MutableModule,
  argument: Ast.Ast,
  db: Pick<GraphDb, 'getExpressionInfo' | 'getMethodCallInfo' | 'isNodeId'>,
): Result<Replacement, string> | undefined {
  const holder = argument.parent()
  const isArgument =
    holder instanceof Ast.OprApp ||
    (holder instanceof Ast.App && holder.argument.id === argument.id)
  if (!isArgument) return undefined
  let call: Ast.Expression = holder
  if (call instanceof Ast.App)
    for (let outer = call.parent(); outer instanceof Ast.App; outer = outer.parent()) {
      if (outer.function.id !== call.id) break
      call = outer
    }
  const interpreted = interpretCall(call)
  const info = getMethodCallInfoRecursively(call, db)
  const application = ArgumentApplication.FromInterpretedWithInfo(interpreted, {
    suggestion: info?.suggestion,
    ...callArgumentMatching(interpreted, info, db),
  })
  if (!(application instanceof ArgumentApplication)) return undefined
  const applications = [...application.iterApplications()]
  const argApp = applications.find(
    (app) => 'portId' in app.argument && app.argument.portId === argument.id,
  )
  return argApp && removeArgument(edit, applications, argApp, info, db)
}

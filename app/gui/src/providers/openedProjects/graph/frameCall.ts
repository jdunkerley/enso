/** @file What the call of a function frame's host says of the frame's function. */
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import {
  ArgumentApplication,
  ArgumentAst,
  callArgumentMatching,
  getMethodCallInfoRecursively,
  interpretCall,
} from '@/util/callTree'

/**
 * The name of the parameter that the argument `argument` (a function frame's lambda) fills in the
 * call `host`: the method the engine says the node calls, and its parameters in the suggestion
 * database, matched to the arguments as the node's widgets match them (`callArgumentMatching`).
 *
 * Only what the engine reported for the call is read. What it reported stays known while the
 * call's expression is the same one (an error typed elsewhere in the file does not take it away).
 * A call it has said nothing of (it has not run, or it failed: an unknown name, an error or a
 * panic as its receiver) is not guessed at: a function of the module of that name may be shadowed
 * by a local, and a method of that name may be another type's.
 *
 * `undefined` when it is not known: the engine reported no method for the call, or the argument is
 * beyond the parameters the method is known to have.
 */
export function parameterFilledBy(
  host: Ast.Expression,
  argument: Ast.AstId,
  graphDb: Pick<GraphDb, 'getMethodCallInfo' | 'getExpressionInfo'>,
): string | undefined {
  const call = Ast.unwrapGroups(host)
  if (!(call instanceof Ast.App)) return undefined
  const info = getMethodCallInfoRecursively(call, graphDb)
  if (info == null) return undefined
  const interpreted = interpretCall(call)
  const application = ArgumentApplication.FromInterpretedWithInfo(interpreted, {
    suggestion: info.suggestion,
    ...callArgumentMatching(interpreted, info, graphDb),
  })
  if (!(application instanceof ArgumentApplication)) return undefined
  for (const app of application.iterApplications()) {
    const arg = app.argument
    if (arg instanceof ArgumentAst && Ast.unwrapGroups(arg.ast).id === argument)
      return arg.argInfo?.name
  }
  return undefined
}

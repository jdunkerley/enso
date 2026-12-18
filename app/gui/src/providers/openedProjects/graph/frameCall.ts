/** @file What the call of a function frame's host says of the frame's function. */
import type { MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import {
  ArgumentApplication,
  ArgumentAst,
  getMethodCallInfoRecursively,
  interpretCall,
} from '@/util/callTree'

/**
 * The name of the parameter that the argument `argument` (a function frame's lambda) fills in the
 * call `host`, by the call's information: the method the engine says the node calls, and its
 * parameters in the suggestion database, matched to the arguments as the node's widgets match them.
 * `undefined` when it is not known: the call has no information yet (it has not run, or it failed),
 * or the argument is beyond the parameters the method is known to have.
 */
export function parameterFilledBy(
  host: Ast.Expression,
  argument: Ast.AstId,
  graphDb: { getMethodCallInfo(id: Ast.AstId): MethodCallInfo | undefined },
): string | undefined {
  const call = Ast.unwrapGroups(host)
  if (!(call instanceof Ast.App)) return undefined
  const info = getMethodCallInfoRecursively(call, graphDb)
  if (info == null) return undefined
  const interpreted = interpretCall(call)
  // As the function widget does: the bare function's information says whether `self` is applied
  // already (by the subject of `a.method`) or is still the first argument given by position.
  const bare =
    interpreted.kind === 'prefix' ? graphDb.getMethodCallInfo(interpreted.func.id) : undefined
  const application = ArgumentApplication.FromInterpretedWithInfo(interpreted, {
    suggestion: info.suggestion,
    notAppliedArguments: bare?.methodCall.notAppliedArguments,
    subjectAsSelf: bare ? !bare.methodCall.notAppliedArguments.includes(0) : true,
  })
  if (!(application instanceof ArgumentApplication)) return undefined
  for (const app of application.iterApplications()) {
    const arg = app.argument
    if (arg instanceof ArgumentAst && Ast.unwrapGroups(arg.ast).id === argument)
      return arg.argInfo?.name
  }
  return undefined
}

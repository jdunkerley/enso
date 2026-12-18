import type { MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import type { ExpressionInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { createContextStore } from '@/providers'
import { Ast } from '@/util/ast'
import { ProjectPath } from '@/util/projectPath'
import { identity } from '@vueuse/core'

interface FunctionInfo {
  /** Ids of all nested prefix applications inside top-level expression (including the top-level). */
  prefixCalls: Set<Ast.AstId>
  callInfo: MethodCallInfo | undefined
  outputType: ProjectPath | undefined
  subject: Ast.Ast | undefined
  subjectInfo: ExpressionInfo | undefined
}

export const [provideFunctionInfo, injectFunctionInfo] = createContextStore(
  'Function info',
  identity<FunctionInfo>,
)

/** The ids of the prefix applications a call is made of: the call and each application under it. */
export function prefixCallsOf(call: Ast.Ast): Set<Ast.AstId> {
  const ids = new Set<Ast.AstId>([call.id])
  for (let ast = call; ast instanceof Ast.App; ast = ast.function) ids.add(ast.function.id)
  return ids
}

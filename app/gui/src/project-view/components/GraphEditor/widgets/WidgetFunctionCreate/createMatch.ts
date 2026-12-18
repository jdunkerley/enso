/**
 * @file Where the `+` of `WidgetFunctionCreate.vue` is offered: on an empty argument that takes a
 * function, where the function written would be the node's frame.
 */
import type { GraphDb, NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { WidgetInput } from '$/providers/openedProjects/widgetRegistry'
import { Ast } from '@/util/ast'
import { ApplicationKind, ArgumentInfoKey } from '@/util/callTree'
import { functionTypeParameters } from '@/util/typeText'

/**
 * An unset argument of a prefix application whose declared type is a function type. The missing
 * operand of an operator (`inc >>`) is none: a frame is read off a prefix call's argument only, so
 * a function written there would open no frame.
 */
export function isEmptyFunctionArgument(input: WidgetInput): input is WidgetInput & {
  value: string | undefined
  [ArgumentInfoKey]: { info: { reprType: string } }
} {
  return (
    WidgetInput.isPlaceholder(input) &&
    input[ArgumentInfoKey]?.appKind === ApplicationKind.Prefix &&
    functionTypeParameters(input[ArgumentInfoKey]?.info?.reprType) != null
  )
}

/**
 * Whether a function written into an argument of the call `prefixCalls` is of would be the frame of
 * the node `hostId` (`functionFrameOf`): the call is the node's outermost one, the node has no
 * frame yet and is not itself a line of a frame (no nesting yet).
 */
export function functionWouldBeFrame(
  db: Pick<GraphDb, 'nodeIdToNode' | 'getNodeFrame'>,
  hostId: NodeId | undefined,
  prefixCalls: ReadonlySet<Ast.AstId> | undefined,
): boolean {
  if (hostId == null) return false
  const host = db.nodeIdToNode.get(hostId)
  if (host == null || host.frameHost != null) return false
  if (db.getNodeFrame(hostId) != null) return false
  // The call this argument is of: the frame is read off the node's outermost call only.
  const outermost = Ast.unwrapGroups(host.innerExpr)
  return prefixCalls?.has(outermost.id) ?? false
}

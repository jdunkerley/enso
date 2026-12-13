/** @file Drops the `frame` metadata of a node that no longer holds a lambda. */
import type { GraphDb, NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import { hasSyntaxError } from '@/util/ast/syntax'
import { onScopeDispose, watch } from 'vue'

/**
 * How long a node must hold no lambda before its `frame` metadata is dropped. Typing in the code
 * editor passes through states without a lambda (deleting the parameter leaves `-> item * 2`), and
 * the frame must survive them.
 */
export const FRAME_METADATA_SETTLE_MS = 1000

/**
 * The `frame` metadata belongs to the lambda it was saved for. When the node holds none any more
 * (the code was changed), `clear` is called for it, or it would open a frame on a lambda written
 * there later. This waits for the node to have held no lambda for {@link FRAME_METADATA_SETTLE_MS}
 * after the last change, and never clears while the node's code has a syntax error: the lambda may
 * be half-typed. Must be called in an effect scope.
 */
/** Whether the tree has the lambda operator, with or without both of its sides. */
function hasLambdaOperator(ast: Ast.Ast): boolean {
  let found = false
  Ast.visitRecursive(ast, (node) => {
    if (found || !(node instanceof Ast.OprApp)) return
    const operator = node.operator
    if (operator.ok && operator.value.code() === '->') found = true
  })
  return found
}

export function useStaleFrameMetadata(
  db: Pick<GraphDb, 'nodeIdToNode' | 'getNodeFrame' | 'isNodeFrameStale'>,
  clear: (ids: NodeId[]) => void,
  settleMs: number = FRAME_METADATA_SETTLE_MS,
) {
  function staleNodes() {
    const stale: NodeId[] = []
    for (const [id, node] of db.nodeIdToNode.entries()) {
      if (
        node.frameHost == null &&
        (node.frame != null || node.frameCall != null || node.frameSize != null) &&
        // A frame that could not be read is not a node without a lambda: never cleared on that.
        !db.isNodeFrameStale(id) &&
        db.getNodeFrame(id) == null &&
        !hasSyntaxError(node.outerAst) &&
        // A lambda whose parameter is being renamed passes through `-> body`: the arrow operator is
        // still in the tree (not a `->` in a text literal), and the frame is back with the parameter.
        !hasLambdaOperator(node.outerAst)
      )
        stale.push(id)
    }
    return stale
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  watch(
    staleNodes,
    (stale) => {
      cancel()
      if (stale.length === 0) return
      timer = setTimeout(() => {
        timer = undefined
        // Whatever is stale now: a node may have been fixed meanwhile without any change seen here.
        const stillStale = staleNodes()
        if (stillStale.length > 0) clear(stillStale)
      }, settleMs)
    },
    { immediate: true, flush: 'post' },
  )
  onScopeDispose(cancel)
}

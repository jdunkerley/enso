/** @file What a node that a Stop left without a value shows. */
import type { NodeId } from '$/providers/openedProjects/graph'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import type { ExpressionUpdatePayload, Stopped } from 'ydoc-shared/languageServerTypes'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/** The part of the graph database that says what a node is, takes input from and computed to. */
interface StoppedNodeGraph {
  nodeIdToNode: {
    get(
      id: NodeId,
    ):
      | { pattern?: { code(): string } | undefined; innerExpr: { externalId: ExternalId } }
      | undefined
  }
  nodeDependents: { reverseLookup(id: NodeId): Iterable<NodeId> }
  getExpressionInfo(id: ExternalId): { payload: ExpressionUpdatePayload } | undefined
}

export interface StoppedNode {
  message: string
  /** What starts it again: `Write` for a node that could write, which is asked for by that name. */
  action?: 'Run' | 'Write'
  /** Where the Stop hit; a node that waited for a stopped one shows its message on hover. */
  alwaysShown: boolean
}

/** The payload of the node if a Stop left it without a value. */
export function stoppedPayload(graph: StoppedNodeGraph, id: NodeId): Stopped | undefined {
  const inner = graph.nodeIdToNode.get(id)?.innerExpr.externalId
  for (const expression of inner ? [inner, id] : [id]) {
    const payload = graph.getExpressionInfo(expression)?.payload
    if (payload?.type === 'Stopped') return payload
  }
  return undefined
}

/** The name of a stopped node that the node takes input from, if there is one. */
export function stoppedInputName(graph: StoppedNodeGraph, id: NodeId): string | undefined {
  for (const input of graph.nodeDependents.reverseLookup(id)) {
    if (stoppedPayload(graph, input) != null)
      return graph.nodeIdToNode.get(input)?.pattern?.code() ?? 'another component'
  }
  return undefined
}

/**
 * What is said of a write, and what starts the node again. Only a node that can write is spoken of
 * so, and "nothing was written" only of a run that could write.
 */
function writeOf({ written, canWrite }: Stopped, runWrote: boolean) {
  if (canWrite === false) return { text: '', action: 'Run' as const }
  if (written === true) return { text: ' · something was written', action: 'Write' as const }
  if (written === null) return { text: ' · not known what was written', action: 'Write' as const }
  if (runWrote) return { text: ' · nothing was written', action: 'Write' as const }
  // An engine that sends no `canWrite` does not say what can write: offer only what ran.
  return { text: '', action: canWrite ? ('Write' as const) : ('Run' as const) }
}

/** What the node shows if a Stop left it without a value; `runWrote`: the run could write. */
export function useStoppedNode(
  graph: StoppedNodeGraph,
  runWrote: MaybeRefOrGetter<boolean>,
  nodeId: MaybeRefOrGetter<NodeId>,
) {
  return computed((): StoppedNode | undefined => {
    const id = toValue(nodeId)
    const payload = stoppedPayload(graph, id)
    if (payload == null) return undefined
    const write = writeOf(payload, toValue(runWrote))
    const waitsFor = payload.wasRunning ? undefined : stoppedInputName(graph, id)
    if (waitsFor != null)
      return { message: `Stopped: waits for ${waitsFor}${write.text}`, alwaysShown: false }
    return { message: `Stopped${write.text}`, action: write.action, alwaysShown: true }
  })
}

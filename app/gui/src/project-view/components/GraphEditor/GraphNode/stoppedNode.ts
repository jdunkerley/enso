/** @file What a node that a Stop left without a value shows. */
import type { NodeId } from '$/providers/openedProjects/graph'
import type { RunModel, WriteOutcome } from '$/providers/openedProjects/project/runs'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/** The part of the graph database that says what a node is and what it takes input from. */
interface StoppedNodeGraph {
  nodeIdToNode: {
    get(
      id: NodeId,
    ):
      | { pattern?: { code(): string } | undefined; innerExpr: { externalId: ExternalId } }
      | undefined
  }
  nodeDependents: { reverseLookup(id: NodeId): Iterable<NodeId> }
}

export interface StoppedNode {
  message: string
  /** What starts it again: `Write` for a node that could write, which is asked for by that name. */
  action?: 'Run' | 'Write'
  /** Where the Stop hit; a node that waited for a stopped one shows its message on hover. */
  alwaysShown: boolean
}

const WRITTEN: Record<WriteOutcome, string> = {
  none: '',
  undone: ' · nothing was written',
  unknown: ' · not known if written',
}

/** What the node's expression had written when a Stop left it; `undefined` if it is not stopped. */
export function stoppedWriteOf(
  graph: Pick<StoppedNodeGraph, 'nodeIdToNode'>,
  runs: Pick<RunModel, 'stoppedWrite'>,
  id: NodeId,
) {
  const expression = graph.nodeIdToNode.get(id)?.innerExpr.externalId
  return runs.stoppedWrite(id) ?? (expression && runs.stoppedWrite(expression))
}

/** What the node shows if a Stop left it without a value. */
export function useStoppedNode(
  graph: StoppedNodeGraph,
  runs: Pick<RunModel, 'stoppedWrite'> | undefined,
  nodeId: MaybeRefOrGetter<NodeId>,
) {
  const write = (id: NodeId) => (runs ? stoppedWriteOf(graph, runs, id) : undefined)
  return computed((): StoppedNode | undefined => {
    const id = toValue(nodeId)
    const outcome = write(id)
    if (outcome == null) return undefined
    for (const input of graph.nodeDependents.reverseLookup(id)) {
      if (write(input) == null) continue
      const name = graph.nodeIdToNode.get(input)?.pattern?.code() ?? 'another component'
      return { message: `Stopped: waits for ${name}${WRITTEN[outcome]}`, alwaysShown: false }
    }
    return {
      message: `Stopped${WRITTEN[outcome]}`,
      action: outcome === 'none' ? 'Run' : 'Write',
      alwaysShown: true,
    }
  })
}

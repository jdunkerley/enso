import type { GraphStore } from '$/providers/openedProjects/graph'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { set } from 'lib0'
import { isIdentifier, type AstId, type Identifier } from 'ydoc-shared/ast'

/**
 * Return all changes to port values for "connecting around" operation of given selected nodes.
 *
 * The connections going out of the `selected` group will be reconnected to their self-port
 * input connection. Returns Err If any connection could not be subsituted this way (e.g. no connection to self-port,
 * or the input's name, written at the port, would mean another binding: see `GraphStore.canConnect`).
 */
export function analyzeConnectAround(
  selected: Set<NodeId>,
  graph: Pick<GraphStore, 'db' | 'pickInCodeOrder' | 'canConnect'>,
) {
  /** The value each selected node's self-port route ends at: its expression and name. */
  const mainSource = new Map<NodeId, { id: AstId; ident: Identifier }>()
  const result: { port: AstId; ident: Identifier }[] = []

  for (const selectedNode of graph.pickInCodeOrder(selected)) {
    const selfPort = graph.db.nodeIdToNode.get(selectedNode)?.primaryApplication.selfArgument
    if (!selfPort) continue
    const mainSourceId = set.first(graph.db.connections.reverseLookup(selfPort))
    if (!mainSourceId) continue
    const mainSourceNode = graph.db.getPatternExpressionNodeId(mainSourceId)
    if (mainSourceNode && selected.has(mainSourceNode)) {
      const source = mainSource.get(mainSourceNode)
      if (source) mainSource.set(selectedNode, source)
    } else {
      const ident = graph.db.getOutputPortIdentifier(mainSourceId)
      if (ident != null && isIdentifier(ident))
        mainSource.set(selectedNode, { id: mainSourceId, ident })
    }
  }

  for (const {
    targetExprId,
    sourceNode,
    targetNode,
    nodeWithSource,
  } of graph.db.iterateConnections()) {
    if (targetNode == null || sourceNode == null) continue

    // If source is not in pattern nor expression of any node, it's a function argument.
    const startsInside = nodeWithSource != null && selected.has(nodeWithSource)
    const endsInside = selected.has(targetNode)
    if (startsInside && !endsInside) {
      const source = mainSource.get(sourceNode)
      if (source == null) {
        // Do not allow the action if any port would miss its source.
        return Err(`No self-port route for port ${targetExprId}`)
      }
      // Nor if the name would mean another value there (a nested lambda's parameter of that name):
      // the use would silently change its meaning.
      if (!graph.canConnect(source.id, targetNode, targetExprId))
        return Err(`${source.ident} means another value at port ${targetExprId}`)
      result.push({ port: targetExprId, ident: source.ident })
    }
  }

  return Ok(result)
}

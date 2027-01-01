import type { NodeId } from '$/providers/openedProjects/graph'
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import { useNodeExecution } from '$/providers/openedProjects/project/nodeExecution'
import type { ToValue } from '$/utils/reactivity'
import { stoppedWriteOf } from '@/components/GraphEditor/GraphNode/stoppedNode'
import type { Opt } from '@/util/data/opt'
import { computed, toValue } from 'vue'

/** Returns the component's base color, and information about state that may modify it. */
export function useComponentColors(
  graphDb: ToValue<Opt<GraphDb>>,
  nodeSelection: { isSelected: (nodeId: NodeId) => boolean } | undefined,
  nodeId: ToValue<NodeId | undefined>,
) {
  const nodeIdValue = computed(() => toValue(nodeId))
  const node = computed(
    () => nodeIdValue.value && toValue(graphDb)?.nodeIdToNode.get(nodeIdValue.value),
  )
  const expressionInfo = computed(
    () => node.value && toValue(graphDb)?.getExpressionInfo(node.value.innerExpr.externalId),
  )
  const executionState = computed(() => expressionInfo.value?.payload.type ?? 'Unknown')
  // A component that a Stop left without a value looks, as its edges do, like one not computed.
  const runs = useNodeExecution(true)?.runs
  const stopped = computed(() => {
    const db = toValue(graphDb)
    const id = nodeIdValue.value
    return runs != null && db != null && id != null && stoppedWriteOf(db, runs, id) != null
  })
  return {
    baseColor: computed(
      () => nodeIdValue.value && toValue(graphDb)?.getNodeColorStyle(nodeIdValue.value),
    ),
    selected: computed(
      () => (nodeIdValue.value && nodeSelection?.isSelected(nodeIdValue.value)) ?? false,
    ),
    pending: computed(
      () =>
        stopped.value || executionState.value === 'Unknown' || executionState.value === 'Pending',
    ),
  }
}

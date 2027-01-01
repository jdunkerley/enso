import { useGraphStore, useProjectStore } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import type { NodeVisualizationConfiguration } from '$/providers/openedProjects/project/executionContext'
import { visualizationConfigPreprocessorEqual } from '$/providers/openedProjects/project/executionContext'
import { endedByStop } from '$/providers/openedProjects/project/stoppedEvaluation'
import type { ToValue } from '$/utils/reactivity'
import { stoppedPayload } from '@/components/GraphEditor/GraphNode/stoppedNode'
import { unavailableInFrame } from '@/components/GraphEditor/GraphVisualization/frameExecute'
import { previewExpression } from '@/components/GraphEditor/GraphVisualization/previewExpression'
import LoadingErrorVisualization from '@/components/visualizations/LoadingErrorVisualization.vue'
import LoadingVisualization from '@/components/visualizations/LoadingVisualization.vue'
import NotObservedVisualization from '@/components/visualizations/NotObservedVisualization.vue'
import type { ToolbarItem } from '@/components/visualizations/toolbar'
import type { VisualizationStatus } from '@/mcp/visualizationRegistry'
import {
  DEFAULT_VISUALIZATION_CONFIGURATION,
  DEFAULT_VISUALIZATION_IDENTIFIER,
  useVisualizationStore,
  type VisualizationDataSource,
} from '@/stores/visualization'
import { canonicalVisualizationId } from '@/stores/visualization/movedVisualizations'
import type { Visualization } from '@/stores/visualization/runtimeTypes'
import { Ast } from '@/util/ast'
import { toError } from '@/util/data/error'
import { computedAsync } from '@vueuse/core'
import type { Opt } from 'enso-common/src/utilities/data/opt'
import type { Result } from 'enso-common/src/utilities/data/result'
import * as array from 'lib0/array'
import {
  computed,
  onErrorCaptured,
  ref,
  shallowRef,
  toValue,
  watch,
  watchEffect,
  type ShallowRef,
} from 'vue'
import { isIdentifier } from 'ydoc-shared/ast'
import {
  visIdentifierEquals,
  type ExternalId,
  type VisualizationIdentifier,
} from 'ydoc-shared/yjsModel'

/** Used for testing. */
export type RawDataSource = { type: 'raw'; data: any }

export interface UseVisualizationDataOptions {
  selectedVis: ToValue<Opt<VisualizationIdentifier>>
  typeinfo: ToValue<TypeInfo | undefined>
  dataSource: ToValue<VisualizationDataSource | RawDataSource | undefined>
  /** Whether the visualization is on screen. */
  shown: ToValue<boolean>
}

/**
 * Visualization data composable for Visualization component.
 *
 * This composable manages picking the proper visualization component, attaching engine's
 * visualization to get input data, and updating the preprocessor if requested.
 *
 * TODO[ao]: Docs about returned refs and functions.
 */
export function useVisualizationData({
  selectedVis,
  dataSource,
  typeinfo,
  shown,
}: UseVisualizationDataOptions) {
  const visPreprocessor = ref(DEFAULT_VISUALIZATION_CONFIGURATION)
  const vueError = ref<Error>()

  const projectStore = useProjectStore()
  const visualizationStore = useVisualizationStore()
  const graph = useGraphStore()

  // Flag used to prevent rendering the visualization with a stale preprocessor while the new preprocessor is being
  // prepared asynchronously or while the first result for a newly attached node visualization is still pending.
  const moduleLoading = ref(false)
  const nodeDataLoading = ref(false)
  const preprocessorLoading = computed(() => moduleLoading.value || nodeDataLoading.value)

  // The node's data, if it is in the body of a function frame, is the sampled call's: the project
  // keys the configuration (nothing to ask for until the engine has sampled it, and then for that
  // call), and the keyed one is used here too, so that the loading state follows a step.
  const configForGettingDefaultVisualization = projectStore.keyConfiguration(
    computed<NodeVisualizationConfiguration | undefined>(() => {
      if (toValue(selectedVis)) return
      const dataSourceValue = toValue(dataSource)
      if (dataSourceValue?.type !== 'node' || dataSourceValue.preview) return
      return {
        visualizationModule: 'Standard.Visualization.Id',
        expression: 'a -> (Id.from a).to_js_object.to_json',
        expressionId: dataSourceValue.nodeId,
      }
    }),
    true,
  )

  const defaultVisualizationRaw = projectStore.useVisualizationData(
    configForGettingDefaultVisualization,
    true,
  ) as ShallowRef<Result<{ library: { name: string } | null; name: string } | undefined>>

  /** A Stop left the node without a value. */
  const nodeStopped = computed(() => {
    const source = toValue(dataSource)
    if (source?.type !== 'node' || source.preview) return false
    return stoppedPayload(graph.db, source.nodeId as NodeId) != null
  })

  const defaultVisualizationForCurrentNodeSource = computed<VisualizationIdentifier | undefined>(
    (previous) => {
      const raw = defaultVisualizationRaw.value
      // A stopped line of a function frame asks for nothing, and a query that a Stop ended has no
      // answer: both keep the visualization there was. (The node is not read here: that asks for the
      // data of a preview a second time.)
      if (raw == null || endedByStop(raw)) return previous
      if (!raw.ok || !raw.value || !raw.value.name) return
      return {
        name: raw.value.name,
        module:
          raw.value.library == null ?
            { kind: 'Builtin' }
          : { kind: 'Library', name: raw.value.library.name },
      }
    },
  )

  /** What an expression on the node is evaluated with: the node's name, and where it is known. */
  const executionTarget = computed(() => {
    const source = toValue(dataSource)
    if (source?.type !== 'node' || source.preview) return
    const nodeId = source.nodeId as NodeId
    const identifier = graph.db.getOutputPortIdentifier(graph.db.getNodeFirstOutputPort(nodeId))
    const contextId = graph.db.nodeIdToNode.get(nodeId)?.outerAst.externalId
    if (identifier === undefined || contextId === undefined) return
    return { identifier, contextId }
  })

  const canExecuteExpression = computed(() => {
    const source = toValue(dataSource)
    return (
      executionTarget.value !== undefined &&
      source?.type === 'node' &&
      !graph.isFrameBodyNode(source.nodeId as NodeId)
    )
  })

  const executeExpression = async (
    expressionFunction: (nodeIdentifier: string) => Ast.Owned<Ast.Expression>,
    timeoutMs?: number | null,
  ) => {
    const dataSourceValue = toValue(dataSource)
    if (dataSourceValue?.type !== 'node' || dataSourceValue.preview) return
    // No request: the engine refuses it for an expression in a function frame (see `frameExecute`).
    const refused = unavailableInFrame(graph.isFrameBodyNode(dataSourceValue.nodeId as NodeId))
    if (refused) return refused

    if (!executionTarget.value) return
    const { identifier, contextId } = executionTarget.value
    const expression = expressionFunction(identifier)
    if (timeoutMs === null)
      return await projectStore.executeExpression(contextId, expression.code())
    return timeoutMs ?
        await projectStore.queuedExecuteExpression(contextId, expression.code(), timeoutMs)
      : await projectStore.queuedExecuteExpression(contextId, expression.code())
  }

  const currentVisualization = computed(() => {
    const selectedTypeValue = toValue(selectedVis)
    // A node saved before a visualization moved to a library still names the old id.
    if (selectedTypeValue) return canonicalVisualizationId(selectedTypeValue)
    if (defaultVisualizationForCurrentNodeSource.value)
      return defaultVisualizationForCurrentNodeSource.value
    const [id] = visualizationStore.byType(toValue(typeinfo))
    return id ?? DEFAULT_VISUALIZATION_IDENTIFIER
  })

  const visualization = shallowRef<Visualization>()

  onErrorCaptured((error) => {
    vueError.value = error
    return false
  })

  const nodeVisualizationConfig = projectStore.keyConfiguration(
    computed<NodeVisualizationConfiguration | undefined>(() => {
      const dataSourceValue = toValue(dataSource)
      if (dataSourceValue?.type !== 'node') return
      return { ...visPreprocessor.value, expressionId: dataSourceValue.nodeId }
    }),
    true,
  )
  const { data: nodeVisualizationData, pending: refreshing } =
    projectStore.useLatestVisualizationData(nodeVisualizationConfig, true)

  // When a node visualization switches preprocessors, the old payload can remain visible until the
  // new attachment starts producing updates. Keep the visualization in loading state during that gap.
  watch(
    nodeVisualizationConfig,
    (config, oldConfig) => {
      if (config == null) {
        nodeDataLoading.value = false
        return
      }
      if (oldConfig == null || !visualizationConfigPreprocessorEqual(config, oldConfig)) {
        nodeDataLoading.value = true
      }
    },
    { immediate: true },
  )

  watch(
    nodeVisualizationData,
    (data) => {
      if (nodeDataLoading.value && data != null) {
        nodeDataLoading.value = false
      }
    },
    { immediate: true },
  )

  const expressionVisualizationData = computedAsync(
    () => {
      try {
        const dataSourceValue = toValue(dataSource)
        // Kept on screen while the code typed next is evaluated.
        if (dataSourceValue?.type === 'node' && dataSourceValue.preview)
          return nodeVisualizationData.value ?? undefined
        if (dataSourceValue?.type !== 'expression') return
        if (preprocessorLoading.value) return
        const preprocessor = visPreprocessor.value
        // TODO[ao]: it work with builtin visualization, but does not work in general case.
        // Tracked in https://github.com/orgs/enso-org/discussions/6832#discussioncomment-7754474.
        if (!isIdentifier(preprocessor.expression)) {
          console.error(`Unsupported visualization preprocessor definition`, preprocessor)
          return
        }
        return projectStore.executeExpression(
          dataSourceValue.contextId,
          previewExpression(
            {
              visualizationModule: preprocessor.visualizationModule,
              expression: preprocessor.expression,
              positionalArgumentsExpressions: preprocessor.positionalArgumentsExpressions,
            },
            dataSourceValue.expression,
          ),
        )
      } catch (e) {
        console.error(e)
        throw e
      }
    },
    undefined,
    { onError: console.error },
  )

  // The node is in a function frame's body, and the sampled call did not observe it: there is no
  // data to wait for, and the reason is what to show.
  const unobservedReason = computed(() => {
    const dataSourceValue = toValue(dataSource)
    return dataSourceValue?.type === 'node' ?
        graph.db.getUnobservedReason(dataSourceValue.nodeId as ExternalId)
      : undefined
  })

  const answer = computed(
    () => nodeVisualizationData.value ?? expressionVisualizationData.value ?? undefined,
  )
  /** A Stop left the node, or the evaluation, with no answer: none is to be waited for. */
  const stopped = computed(
    () => nodeStopped.value || (answer.value != null && endedByStop(answer.value)),
  )

  /** In a function frame, which sampled call's data is shown. */
  const sampledCall = computed(() => {
    const source = toValue(dataSource)
    return source?.type === 'node' ?
        graph.db.frameSampleKey(source.nodeId as ExternalId)
      : undefined
  })
  /** The last data there was: what drew it, and for which call. */
  const lastData = shallowRef<{
    visualization: VisualizationIdentifier
    call: string | null | undefined
    value: unknown
  }>()
  watch(
    answer,
    (data) => {
      if (data?.ok)
        lastData.value = {
          visualization: currentVisualization.value,
          call: sampledCall.value,
          value: data.value,
        }
    },
    { immediate: true },
  )

  /** What a stopped node still has to show: the data from before the Stop. */
  const dataBeforeStop = computed(() => {
    if (!stopped.value || unobservedReason.value != null) return undefined
    // Not the answer held now: after a change of type it is another visualization's.
    const last = lastData.value
    return (
        last != null &&
          last.call === sampledCall.value &&
          visIdentifierEquals(last.visualization, currentVisualization.value)
      ) ?
        { value: last.value }
      : undefined
  })

  const effectiveVisualizationData = computed(() => {
    const dataSourceValue = toValue(dataSource)
    const name = currentVisualization.value?.name
    if (unobservedReason.value != null) return { reason: unobservedReason.value }
    if (dataSourceValue?.type === 'raw') return dataSourceValue.data
    if (vueError.value) return { name, error: vueError.value }
    if (stopped.value)
      return dataBeforeStop.value ? dataBeforeStop.value.value : { reason: 'Stopped' }
    if (dataSourceValue?.type === 'node' && preprocessorLoading.value) return
    const visualizationData = nodeVisualizationData.value ?? expressionVisualizationData.value
    if (!visualizationData) return
    if (visualizationData.ok) return visualizationData.value
    else return { name, error: new Error(`${visualizationData.error.payload}`) }
  })

  function updatePreprocessor(
    visualizationModule: string,
    expression: string,
    ...positionalArgumentsExpressions: string[]
  ) {
    const current = visPreprocessor.value
    // A visualization says what it needs as it mounts, which is mostly what its data was asked for
    // with. The same again is not a change: it would evaluate a preview once more.
    if (
      current.visualizationModule === visualizationModule &&
      current.expression === expression &&
      array.equalFlat(current.positionalArgumentsExpressions, positionalArgumentsExpressions)
    )
      return
    visPreprocessor.value = { visualizationModule, expression, positionalArgumentsExpressions }
  }

  /** Ask as the visualization does when it is first shown. */
  function switchToDefaultPreprocessor() {
    updatePreprocessor(
      ...(defaultPreprocessor ?? [
        DEFAULT_VISUALIZATION_CONFIGURATION.visualizationModule,
        DEFAULT_VISUALIZATION_CONFIGURATION.expression,
        ...DEFAULT_VISUALIZATION_CONFIGURATION.positionalArgumentsExpressions,
      ]),
    )
  }
  let defaultPreprocessor: Readonly<Parameters<typeof updatePreprocessor>> | undefined

  // What the user chose is asked for as long as the panel exists, unless it failed: what is shown
  // again then starts afresh. While the failure is on screen, it stays.
  watchEffect(() => {
    if (toValue(shown)) return
    const data = nodeVisualizationData.value
    if (data?.ok === false && !endedByStop(data) && !refreshing.value) switchToDefaultPreprocessor()
  })

  watch(
    () => [currentVisualization.value, visualization.value],
    () => (vueError.value = undefined),
  )

  watchEffect(async () => {
    moduleLoading.value = true
    try {
      if (currentVisualization.value == null) return
      visualization.value = undefined
      const module = await visualizationStore.get(currentVisualization.value).value
      if (module) {
        defaultPreprocessor = module.defaultPreprocessor
        switchToDefaultPreprocessor()
        visualization.value = module.default
      } else {
        switch (currentVisualization.value.module.kind) {
          case 'Builtin': {
            vueError.value = new Error(
              `The builtin visualization '${currentVisualization.value.name}' was not found.`,
            )
            break
          }
          case 'CurrentProject': {
            vueError.value = new Error(
              `The visualization '${currentVisualization.value.name}' was not found in the current project.`,
            )
            break
          }
          case 'Library': {
            vueError.value = new Error(
              `The visualization '${currentVisualization.value.name}' was not found in the library '${currentVisualization.value.module.name}'.`,
            )
            break
          }
        }
      }
    } catch (caughtError) {
      vueError.value = toError(caughtError)
    } finally {
      moduleLoading.value = false
    }
  })

  const allVisualizations = computed(() => Array.from(visualizationStore.byType(toValue(typeinfo))))

  const effectiveVisualization = computed(() => {
    if (unobservedReason.value != null) return NotObservedVisualization
    // A stopped node shows the data it had, or says that it was stopped.
    if (stopped.value && !vueError.value) {
      if (!dataBeforeStop.value) return NotObservedVisualization
      return visualization.value ?? LoadingVisualization
    }
    // Whatever the visualization is, it cannot read a failure: it would show as no data at all.
    if (
      vueError.value ||
      (nodeVisualizationData.value && !nodeVisualizationData.value.ok) ||
      (expressionVisualizationData.value && !expressionVisualizationData.value.ok)
    ) {
      return LoadingErrorVisualization
    }
    if (!visualization.value || effectiveVisualizationData.value == null) {
      return LoadingVisualization
    }
    return visualization.value
  })

  /**
   * Whether the view on screen is the real one, the loading one or the error one. One that asked for
   * other data (another row limit, say) is loading too, while it shows the data it had: that a
   * visualization is on screen is `isVisualizationShown`.
   */
  const isVisualizationShown = computed(
    () =>
      effectiveVisualization.value !== LoadingErrorVisualization &&
      effectiveVisualization.value !== LoadingVisualization,
  )
  /** Data asked for again and not there yet; a stopped node waits for none. */
  const waitingForData = computed(() => refreshing.value && !stopped.value)
  const status = computed<VisualizationStatus>(() =>
    waitingForData.value ? 'loading'
    : effectiveVisualization.value === LoadingErrorVisualization ? 'error'
    : effectiveVisualization.value === LoadingVisualization ? 'loading'
    : 'ready',
  )

  // Visualization-provided configuration
  const toolbarOverlay = ref(false)
  const toolbarDefinition = shallowRef<ToValue<Readonly<ToolbarItem[]>>>()
  watch(effectiveVisualization, () => {
    toolbarOverlay.value = false
    toolbarDefinition.value = undefined
  })

  return {
    effectiveVisualization,
    effectiveVisualizationData,
    status,
    isVisualizationShown,
    refreshing: waitingForData,
    /** See {@link VisualizationConfig.finishedRuns}. */
    finishedRuns: computed(() => projectStore.runs?.finishedRuns ?? 0),
    /** Whether the data shown is from before a Stop. */
    fromBeforeStop: computed(() => !vueError.value && dataBeforeStop.value != null),
    preprocessorArguments: computed(() => visPreprocessor.value.positionalArgumentsExpressions),
    updatePreprocessor,
    allVisualizations,
    currentVisualization,
    setToolbarDefinition: (definition: ToValue<Readonly<ToolbarItem[]>>) =>
      (toolbarDefinition.value = definition),
    visualizationDefinedToolbar: computed(() => toValue(toolbarDefinition.value)),
    toolbarOverlay,
    canExecuteExpression,
    executeExpression,
  }
}

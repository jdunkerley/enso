import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import type { VisualizationDataSource } from '@/stores/visualization'
import type { Opt } from '@/util/data/opt'
import { computed, shallowReactive, toValue, type MaybeRefOrGetter } from 'vue'
import { visualizationSettingKey } from 'ydoc-shared/ast'
import type { VisualizationIdentifier } from 'ydoc-shared/yjsModel'

/**
 * The settings of the visualization shown: see `ydoc-shared/ast/visualizationSettings.ts`. Those of
 * a node's visualization are saved on the node; a visualization of anything else (the preview of a
 * component not yet made) keeps them only as long as its panel.
 */
export function useVisualizationSettings(
  dataSource: MaybeRefOrGetter<Opt<VisualizationDataSource | { type: 'raw' }>>,
  visualization: MaybeRefOrGetter<Opt<VisualizationIdentifier>>,
) {
  const { graph, module } = useCurrentProject()
  const unsaved = shallowReactive(new Map<string, unknown>())

  const node = computed(() => {
    const source = toValue(dataSource)
    if (source?.type !== 'node') return undefined
    return graph.value.db.nodeIdToNode.get(asNodeId(source.nodeId))
  })

  function key(name: string) {
    const identifier = toValue(visualization)
    return identifier && visualizationSettingKey(identifier, name)
  }

  function getSetting(name: string): unknown {
    const settingKey = key(name)
    if (settingKey == null) return undefined
    return node.value ? node.value.rootExpr.widgetMetadata(settingKey) : unsaved.get(settingKey)
  }

  /** Set the setting, or remove it with `undefined`: one step of the undo stack. */
  function setSetting(name: string, value: unknown) {
    const settingKey = key(name)
    if (settingKey == null || getSetting(name) === value) return
    const root = node.value?.rootExpr
    if (root == null) {
      if (value === undefined) unsaved.delete(settingKey)
      else unsaved.set(settingKey, value)
    } else {
      module.value.batchEdits(() => module.value.setWidgetMetadata(root.id, settingKey, value))
    }
  }

  return { getSetting, setSetting }
}

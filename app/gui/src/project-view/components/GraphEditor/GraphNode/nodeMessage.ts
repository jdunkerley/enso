import type { NodeId } from '$/providers/openedProjects/graph'
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import type { ToValue } from '$/utils/reactivity'
import type GraphNodeMessage from '@/components/GraphEditor/GraphNodeMessage.vue'
import {
  colorForMessageType,
  iconForMessageType,
  type MessageType,
  type WarningCount,
} from '@/components/GraphEditor/GraphNodeMessage.vue'
import type SvgIcon from '@/components/SvgIcon.vue'
import type { Opt } from '@/util/data/opt'
import { computed, toValue } from 'vue'
import type { ComponentProps } from 'vue-component-type-helpers'
import type { Warnings } from 'ydoc-shared/languageServerTypes'
import type { ExternalId, VisualizationIdentifier } from 'ydoc-shared/yjsModel'

/** The visualization that lists all of a value's warnings. */
export const WARNINGS_VISUALIZATION: VisualizationIdentifier = {
  module: { kind: 'Builtin' },
  name: 'Warnings',
}

/**
 * The number shown beside a value's warning icon; none for a single warning. The engine keeps a
 * limited number of warnings (100), and says when it is reached: there may be more.
 */
function countBadge({ count, reachedMaxCount }: Warnings): WarningCount | undefined {
  if (reachedMaxCount) return { text: `${count}+`, title: `Show warnings: ${count} or more` }
  if (count > 1) return { text: `${count}`, title: `Show all ${count} warnings` }
  return undefined
}

interface NodeMessageOptions {
  graphDb: GraphDb
  expand: ToValue<boolean>
  nodeId: ToValue<NodeId>
}

/** Composable managing messages (warnings, errors, etc.) associated with a node. */
export function useNodeMessage({ graphDb, expand, nodeId }: NodeMessageOptions) {
  const inputExternalIds = computed(() => {
    const externalIds = new Array<ExternalId>()
    for (const inputId of graphDb.nodeDependents.reverseLookup(toValue(nodeId))) {
      if (inputId) {
        externalIds.push(inputId)
      }
    }
    return externalIds
  })

  function getPanic(id: ExternalId) {
    const info = graphDb.getExpressionInfo(id)
    return info?.payload.type === 'Panic' ? info.payload.message : undefined
  }

  function getDataflowError(id: ExternalId) {
    return graphDb.getDataflowErrorMessage(id)
  }

  interface Message {
    type: MessageType
    text: string
    alwaysShow: boolean
    count?: WarningCount | undefined
  }
  const availableMessage = computed<Message | undefined>(() => {
    const externalId = toValue(nodeId)
    if (!externalId) return undefined
    const info = graphDb.getExpressionInfo(externalId)
    switch (info?.payload.type) {
      case 'Panic': {
        const text = info.payload.message
        const alwaysShow = !inputExternalIds.value.some((id) => getPanic(id) === text)
        return { type: 'panic', text, alwaysShow } satisfies Message
      }
      case 'DataflowError': {
        const rawText = getDataflowError(externalId)
        const text = rawText?.split(' (at')[0]
        if (!text) return undefined
        const alwaysShow = !inputExternalIds.value.some((id) => getDataflowError(id) === rawText)
        const type = rawText.includes('Missing_Argument') ? 'missing' : 'error'
        return { type, text, alwaysShow } satisfies Message
      }
      case 'Value': {
        const warnings = info.payload.warnings
        if (!warnings?.count) return undefined
        return {
          type: 'warning',
          // The engine sends no text when it could not get one from the warnings.
          text: 'Warning: ' + (warnings.value || 'its text could not be read'),
          alwaysShow: false,
          count: countBadge(warnings),
        } satisfies Message
      }
      default:
        return undefined
    }
  })

  const visibleMessage = computed((): Opt<ComponentProps<typeof GraphNodeMessage>> => {
    if (!availableMessage.value || !(availableMessage.value?.alwaysShow || toValue(expand)))
      return null
    return {
      type: availableMessage.value.type,
      message: availableMessage.value.text,
      count: availableMessage.value.count,
    }
  })

  const hiddenMessage = computed((): Opt<ComponentProps<typeof SvgIcon>> => {
    if (visibleMessage.value || !availableMessage.value) return null
    return {
      name: iconForMessageType[availableMessage.value.type],
      style: { color: colorForMessageType[availableMessage.value.type] },
    }
  })

  const warningCount = computed(() => availableMessage.value?.count)

  return { visibleMessage, hiddenMessage, warningCount }
}

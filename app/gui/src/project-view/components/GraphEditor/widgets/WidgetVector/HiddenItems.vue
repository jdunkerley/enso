<script setup lang="ts">
/**
 * @file How many items of a list are not drawn, after those that are: `… +9`. The edges into these
 * items end here (see `hiddenItems.ts`). In rows it is a line of its own, a button that opens the
 * pop-up at the first of them.
 */
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { PortViewInstance } from '$/providers/openedProjects/graph'
import { hiddenItemsPort } from '$/providers/openedProjects/graph/hiddenItems'
import type {
  HandledUpdate,
  UpdateHandler,
  WidgetUpdate,
} from '$/providers/openedProjects/widgetRegistry'
import { disconnectHidden } from '@/components/GraphEditor/widgets/WidgetVector/disconnectHidden'
import { isNodeClick, keepPressUnlessNodeClick } from '@/bindings'
import { usePortRect } from '@/composables/portRect'
import { ARGUMENT_ROW_ATTRIBUTE, injectArgumentRow, injectCallRows } from '@/providers/argumentRow'
import { injectListPopup } from '@/providers/listPopup'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { computed, ref, useTemplateRef, watchEffect } from 'vue'

const { list, count, updateCallback, asRow } = defineProps<{
  list: Ast.AstId
  /** How many items are not drawn. */
  count: number
  updateCallback: UpdateHandler
  asRow?: boolean
}>()
const emit = defineEmits<{ open: [button: HTMLElement] }>()

const { graph, module } = useCurrentProject()
const tree = injectWidgetTree()
const element = useTemplateRef<HTMLElement>('element')
const rect = usePortRect(element)
const outerRow = injectArgumentRow(true)
const layout = injectCallRows(true)?.layout
const isInPopup = injectListPopup(true) != null

const port = computed(() => hiddenItemsPort(list))
const row = computed(() =>
  asRow ? { id: port.value, entryY: layout?.entryY(port.value) } : outerRow?.row.value,
)
const text = computed(() => `… +${count}`)
const label = computed(() => (count === 1 ? '1 more item' : `${count} more items`))

/** A disconnected edge: the count is in the place of the widgets that would know what to remove. */
function onUpdate(update: WidgetUpdate): HandledUpdate {
  const { edit, portUpdate, directInteraction } = update
  const isDisconnected =
    portUpdate != null && 'value' in portUpdate && portUpdate.value === undefined
  if (!isDisconnected || !Ast.isAstId(portUpdate.origin)) return updateCallback(update)
  if (!edit) return module.value.edit((edit) => onUpdate({ ...update, edit }))
  const replaced = disconnectHidden(edit, portUpdate.origin)
  return updateCallback({ edit, portUpdate: replaced, directInteraction })
}

function open(event: MouseEvent) {
  if (isNodeClick(event)) return
  event.stopPropagation()
  if (element.value) emit('open', element.value)
}

watchEffect(
  (onCleanup) => {
    const { externalId } = tree
    if (isInPopup || externalId == null || !graph.value.db.isNodeId(externalId)) return
    const id = port.value
    const instance = new PortViewInstance(rect, ref(undefined), externalId, onUpdate, row)
    const store = graph.value
    store.addPortInstance(id, instance)
    onCleanup(() => store.removePortInstance(id, instance))
  },
  { flush: 'post' },
)
</script>

<template>
  <button
    v-if="asRow"
    ref="element"
    type="button"
    class="HiddenItems asRow clickable"
    data-testid="hidden-items"
    aria-haspopup="dialog"
    :aria-label="label"
    v-bind="{ [ARGUMENT_ROW_ATTRIBUTE]: port }"
    @pointerdown="keepPressUnlessNodeClick"
    @mousedown.prevent
    @keydown.enter.stop
    @keydown.space.stop
    @click="open"
  >
    {{ text }}
  </button>
  <span
    v-else
    ref="element"
    class="HiddenItems widgetSingleLine"
    data-testid="hidden-items"
    role="note"
    :aria-label="label"
    v-text="text"
  />
</template>

<style scoped>
.HiddenItems {
  flex: none;
  opacity: 0.8;
  white-space: nowrap;
  margin: 0 var(--widget-token-pad-unit);

  &.asRow {
    display: block;
    height: var(--node-port-height);
    margin: 0;
    padding: 0 var(--widget-token-pad-unit);
    border-radius: var(--node-port-border-radius);
    color: inherit;
    &:hover {
      opacity: 1;
    }
  }
}
</style>

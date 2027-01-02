<script setup lang="ts">
/**
 * @file The items of a list, one to a row: a handle to drag, its number, its own widget and a button
 * that removes it, with "Add item" and "Paste" after the last. An open node and a list's pop-up draw
 * the same.
 */
import ArgumentRowProvider from '@/components/GraphEditor/ArgumentRowProvider'
import { itemsDrawn } from '$/providers/openedProjects/graph/argumentRows'
import { isNodeClick, keepPressUnlessNodeClick } from '@/bindings'
import DraggableList from '@/components/widgets/DraggableList.vue'
import SvgIcon from '@/components/SvgIcon.vue'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { ARGUMENT_ROW_ATTRIBUTE, injectCallRows, type ArgumentRow } from '@/providers/argumentRow'
import { PORT_AREA_ATTRIBUTE } from '@/composables/selection'
import { Ast } from '@/util/ast'
import { computed, shallowRef, watch } from 'vue'

const {
  items,
  start = 0,
  limit,
  showHandles,
  inPopup = false,
} = defineProps<{
  items: Ast.Expression[]
  /** The index of the first item drawn. */
  start?: number
  /** How many items are drawn; one more, where it would be the only one missing. */
  limit: number
  showHandles: boolean
  inPopup?: boolean
  /** The same list is open in a pop-up: nothing is dragged from or to here. */
  noDragging?: boolean
}>()
const emit = defineEmits<{
  addItem: []
  paste: []
  reorder: [oldIndex: number, newIndex: number]
  remove: [index: number]
  dropInsert: [index: number, payload: string]
}>()

const navigator = injectGraphNavigator(true)
const layout = injectCallRows(true)?.layout
const drawn = computed(() => items.slice(start, start + itemsDrawn(items.length - start, limit)))

/** The row of an item, for the edges into it. The pop-up has none. */
function rowOf(item: Ast.Ast): ArgumentRow | undefined {
  return inPopup ? undefined : { id: item.id, entryY: layout?.entryY(item.id) }
}
/** An edge anywhere on the line of an item is for the item. */
const itemAttributes = (item: Ast.Ast) => (inPopup ? {} : { [PORT_AREA_ATTRIBUTE]: item.id })
function rowAttributes(item: Ast.Ast) {
  return inPopup ? {} : { [ARGUMENT_ROW_ATTRIBUTE]: item.id }
}
// Drop-downs open under their own widgets: an item's row has no name before its value.
const rowContext = { valueElement: shallowRef<HTMLElement>() }

if (!inPopup)
  watch(
    () => drawn.value.map(({ id }) => id).join(),
    () => layout?.requestMeasure(),
    { flush: 'post', immediate: true },
  )

/** Only a click on an item is one on the list: the column picker opens on one. */
function onClick(event: MouseEvent) {
  if (isNodeClick(event)) return
  const { target } = event
  if (!(target instanceof Element && target.closest('[data-testid="list-item-content"]')))
    event.stopPropagation()
}

function press(event: MouseEvent, action: () => void) {
  if (isNodeClick(event)) return
  event.stopPropagation()
  action()
}
</script>

<template>
  <div
    class="ListRows"
    :style="{ '--number-width': `${String(items.length).length}ch` }"
    @click="onClick"
  >
    <DraggableList
      :items="drawn"
      axis="y"
      :showHandles="showHandles"
      :keepHandlesRoom="!inPopup"
      noAddButton
      :noDragging="noDragging"
      :itemAttributes="itemAttributes"
      :firstNumber="start + 1"
      :ignoresClick="isNodeClick"
      :getKey="(ast) => ast.id"
      dragMimeType="application/x-enso-ast-node"
      :toPlainText="Ast.serializeExpression"
      :toDragPayload="Ast.serializeExpression"
      :toDragPosition="(p) => navigator?.clientToScenePos(p) ?? p"
      @remove="(index) => emit('remove', start + index)"
      @reorder="(from, to) => emit('reorder', start + from, start + to)"
      @dropInsert="(index, payload) => emit('dropInsert', start + index, payload)"
    >
      <template #first><slot name="first" /></template>
      <template #before="{ index }">
        <span class="number" aria-hidden="true">{{ start + index + 1 }}</span>
      </template>
      <template #default="{ item }">
        <ArgumentRowProvider :row="rowOf(item)" :own="false" :context="rowContext">
          <div class="itemRow" data-testid="list-row" v-bind="rowAttributes(item)">
            <slot :item="item" />
          </div>
        </ArgumentRowProvider>
      </template>
      <template #after>
        <slot name="more" :hidden="items.length - start - drawn.length" />
      </template>
    </DraggableList>
    <div class="footer">
      <button
        type="button"
        class="textButton clickable"
        data-testid="add-list-item"
        @pointerdown="keepPressUnlessNodeClick"
        @mousedown.prevent
        @keydown.enter.stop
        @keydown.space.stop
        @click="press($event, () => emit('addItem'))"
      >
        <SvgIcon name="vector_add" />Add item
      </button>
      <button
        type="button"
        class="textButton clickable"
        data-testid="paste-list-items"
        @pointerdown="keepPressUnlessNodeClick"
        @mousedown.prevent
        @keydown.enter.stop
        @keydown.space.stop
        @click="press($event, () => emit('paste'))"
      >
        <SvgIcon name="paste" />Paste
      </button>
    </div>
  </div>
</template>

<style scoped>
.ListRows {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.ListRows :deep(.DraggableList) {
  gap: 4px;
}
.ListRows :deep(.draggableContent) {
  align-items: flex-start;
}

.itemRow {
  display: flex;
  align-items: flex-start;
  min-height: var(--node-port-height);
}

.number {
  flex: none;
  box-sizing: content-box;
  min-width: max(14px, var(--number-width));
  padding: 0 6px 0 4px;
  height: var(--node-port-height);
  line-height: var(--node-port-height);
  text-align: right;
  font-family: var(--font-sans);
  font-size: 11px;
  opacity: 0.6;
  user-select: none;
}

.footer {
  display: flex;
  gap: 14px;
}

.textButton {
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--node-port-height);
  padding-right: 4px;
  color: inherit;
  font-family: var(--font-sans);
  font-size: 12px;
  opacity: 0.8;
  &:hover,
  &:focus-visible {
    opacity: 1;
  }
}
</style>

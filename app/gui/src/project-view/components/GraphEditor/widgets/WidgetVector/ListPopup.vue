<script setup lang="ts">
/**
 * @file The pop-up of a list that has no place for rows in its node (the node, or the call that holds
 * the list, is on one line): the same rows, eight of them in sight, below the list. Each edit in it
 * applies at once. It closes on Escape and on a press outside it. What is drawn in it takes no edges.
 */
import { MAX_ITEM_ROWS } from '$/providers/openedProjects/graph/argumentRows'
import { WidgetEditHandler } from '$/providers/openedProjects/widgetRegistry/editHandler'
import ListRows from '@/components/GraphEditor/widgets/WidgetVector/ListRows.vue'
import { isListPaste } from '@/components/GraphEditor/widgets/WidgetVector/listPaste'
import { pickerMenuStyles } from '@/components/GraphEditor/widgets/WidgetSelection/styles'
import { provideArgumentRow, provideCallRows } from '@/providers/argumentRow'
import { injectListPopup, provideListPopup } from '@/providers/listPopup'
import { providePopoverRoot, usePopoverRoot } from '@/providers/popoverRoot'
import type { PortId } from '@/providers/portInfo'
import type { Ast } from '@/util/ast'
import { targetIsOutside } from '@/util/autoBlur'
import { nextTick, onMounted, ref, shallowRef, toRef, useTemplateRef, watch } from 'vue'

const props = defineProps<{
  port: PortId
  /** What the pop-up hangs from; a press on it is left to it. */
  anchor: HTMLElement
  /** What the list is: the name of the argument. */
  name: string | undefined
  items: Ast.Expression[]
  /** The index of the item to open at. */
  startAt: number
}>()
const emit = defineEmits<{
  /** `hadFocus`: the keyboard focus was in the pop-up, and is lost with it. */
  close: [hadFocus: boolean]
  addItem: []
  paste: []
  reorder: [oldIndex: number, newIndex: number]
  remove: [index: number]
  dropInsert: [index: number, payload: string]
}>()

const popoverRoot = usePopoverRoot()
const root = useTemplateRef<HTMLElement>('root')
const { floatingStyles } = pickerMenuStyles(toRef(props, 'anchor'), root)

const scroller = () => root.value?.querySelector<HTMLElement>('.DraggableList')

/** The most items drawn: "Show 200 more" raises it. */
const limit = ref(MAX_ITEM_ROWS * (Math.floor(props.startAt / MAX_ITEM_ROWS) + 1))

const outerPopup = injectListPopup(true)
const close = () => emit('close', root.value?.contains(document.activeElement) ?? false)
const interaction = WidgetEditHandler.NewNested(
  () => props.port,
  () => outerPopup?.interaction.value,
  {
    end: close,
    cancel: close,
    // An edit of an item is a part of it.
    childEnded: () => {},
    pointerdown: (e) => {
      if (
        targetIsOutside(e, root.value) &&
        targetIsOutside(e, props.anchor) &&
        targetIsOutside(e, document.getElementById('floatingLayer'))
      ) {
        interaction.value.end()
        return true
      }
      // The widget being edited inside may want to know.
      return false
    },
  },
)

defineExpose({ end: () => interaction.value.end() })
provideListPopup({ interaction })
// Menus opened in the pop-up are drawn inside it, so that a press on one is not outside.
providePopoverRoot(root)
provideArgumentRow({ row: ref(undefined), valueElement: shallowRef(), awaitsName: ref(false) })
provideCallRows({
  callId: ref(undefined),
  name: ref(''),
  rows: ref(false),
  outermost: ref(false),
  toggle: () => {},
  layout: { entryY: () => undefined, measured: ref(0), requestMeasure: () => {} },
})

onMounted(async () => {
  interaction.value.start()
  await nextTick()
  root.value?.focus({ preventScroll: true })
  // Only the list is scrolled, never what the pop-up is in: `scrollIntoView` would.
  const list = scroller()
  const first = list?.querySelectorAll('li')[props.startAt]
  if (props.startAt > 0 && list && first) list.scrollTop = first.offsetTop - list.offsetTop
})

// Items were added after the last: bring them into sight.
watch(
  () => [props.items.length, props.items.at(-1)?.id] as const,
  ([now, last], [before, lastBefore]) => {
    if (now <= before || last === lastBefore) return
    limit.value = Math.max(limit.value, MAX_ITEM_ROWS * Math.ceil(now / MAX_ITEM_ROWS))
    void nextTick(() => scroller()?.scrollTo({ top: Number.MAX_SAFE_INTEGER }))
  },
)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    interaction.value.cancel()
    return
  }
  if (isListPaste(event)) {
    emit('paste')
    return
  }
  // The graph's keys (Delete, Space ...) are not meant. Its shortcuts with Ctrl or Cmd still are.
  if (!event.ctrlKey && !event.metaKey) event.stopPropagation()
}
</script>

<template>
  <Teleport :to="popoverRoot">
    <div
      ref="root"
      class="ListPopup define-node-colors widgetPaddingRoot widgetOutOfLayout selected"
      data-testid="list-popup"
      role="dialog"
      :aria-label="name ? `Items of ${name}` : 'Items of the list'"
      tabindex="-1"
      :style="floatingStyles"
      @keydown="onKeydown"
      @pointerdown.stop
      @click.stop
      @wheel.stop.passive
    >
      <div class="header">
        <template v-if="name">{{ name }}: </template
        >{{ items.length === 1 ? '1 item' : `${items.length} items` }}
      </div>
      <div class="body">
        <ListRows
          :items="items"
          :limit="limit"
          showHandles
          inPopup
          @addItem="emit('addItem')"
          @paste="emit('paste')"
          @remove="(index) => emit('remove', index)"
          @reorder="(from, to) => emit('reorder', from, to)"
          @dropInsert="(index, payload) => emit('dropInsert', index, payload)"
        >
          <template #default="{ item }">
            <slot :item="item" :interaction="interaction" />
          </template>
          <template #more="{ hidden }">
            <button
              v-if="hidden > 0"
              key="more"
              type="button"
              class="showMore clickable"
              @click="limit += MAX_ITEM_ROWS"
            >
              Show {{ Math.min(hidden, MAX_ITEM_ROWS) }} more
            </button>
          </template>
        </ListRows>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ListPopup {
  z-index: calc(var(--z-index-component-menu) + 1);
  min-width: 220px;
  max-width: 600px;
  padding: 8px 6px 8px 10px;
  border-radius: 14px;
  background-color: var(--color-node-background);
  color: var(--color-node-text);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
  outline: none;
}

.header {
  margin-bottom: 6px;
  font-family: var(--font-sans);
  font-size: 12px;
  opacity: 0.75;
}

/* Eight rows, and a glimpse of the ninth. "Add item" stays in sight below them. */
.body :deep(.DraggableList) {
  /* The room of a drop-down's arrow, which hangs out under the last item. */
  padding-bottom: 8px;
  max-height: calc(8 * (var(--node-port-height) + 4px) + 4px);
  overflow: hidden auto;
  align-self: stretch;
}

.body :deep(.footer) {
  align-self: stretch;
  padding-top: 4px;
  border-top: 1px solid rgb(0 0 0 / 0.12);
}

.showMore {
  height: var(--node-port-height);
  padding: 0 8px;
  border-radius: var(--node-port-border-radius);
  color: inherit;
  font-family: var(--font-sans);
  font-size: 12px;
  &:hover {
    background-color: rgb(0 0 0 / 0.06);
  }
}
</style>

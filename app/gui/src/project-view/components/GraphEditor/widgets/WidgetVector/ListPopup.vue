<script setup lang="ts">
/**
 * @file The pop-up of a list that has no place for rows in its node (the node, or the call that holds
 * the list, is on one line): the same rows, eight of them in sight, below the list. Each edit in it
 * applies at once. It closes on Escape and on a press outside it, and keeps the keyboard focus. What
 * is drawn in it takes no edges.
 */
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { itemsDrawn, POPUP_PAGE } from '$/providers/openedProjects/graph/argumentRows'
import { WidgetEditHandler } from '$/providers/openedProjects/widgetRegistry/editHandler'
import { isEditableElement, isTextControl, isTextControlShortcut } from '$/utils/event'
import { APART_FROM_NODE_ATTRIBUTE, graphBindings } from '@/bindings'
import ListRows from '@/components/GraphEditor/widgets/WidgetVector/ListRows.vue'
import { isListPaste } from '@/components/GraphEditor/widgets/WidgetVector/listPaste'
import { popupStyles } from '@/components/GraphEditor/widgets/WidgetSelection/styles'
import { modKey, useEvent } from '@/composables/events'
import { provideArgumentRow, provideCallRows } from '@/providers/argumentRow'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { provideListPopup } from '@/providers/listPopup'
import { providePopoverRoot, usePopoverRoot } from '@/providers/popoverRoot'
import type { PortId } from '@/providers/portInfo'
import type { Ast } from '@/util/ast'
import { targetIsOutside } from '@/util/autoBlur'
import { computed, nextTick, onMounted, ref, shallowRef, toRef, useTemplateRef, watch } from 'vue'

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
  /** `dismissed`: from the keyboard or with its arrow, not by a press or an action elsewhere. */
  close: [dismissed: boolean]
  addItem: []
  paste: []
  reorder: [oldIndex: number, newIndex: number]
  remove: [index: number]
  dropInsert: [index: number, payload: string]
}>()

/** Drawn around the last item when the end of a long list is shown: fewer than a page, as each costs. */
const TAIL = 40

const popoverRoot = usePopoverRoot()
const { module } = useCurrentProject()
const navigator = injectGraphNavigator(true)
const root = useTemplateRef<HTMLElement>('root')
const availableHeight = ref<number>()
const { floatingStyles } = popupStyles(
  toRef(props, 'anchor'),
  root,
  (height) => (availableHeight.value = height),
)
const maxHeight = computed(() =>
  availableHeight.value != null ?
    { maxHeight: `${availableHeight.value / (navigator?.scale ?? 1)}px` }
  : {},
)

// === The items drawn: a window of `POPUP_PAGE`, which "Show 200 more" and "before" move ===

const scroller = () => root.value?.querySelector<HTMLElement>('.DraggableList')
const tailStart = () => Math.max(0, props.items.length - TAIL)
// (A few items more than asked for are drawn rather than left behind a button.)
const first = ref(props.startAt <= TAIL ? 0 : Math.min(props.startAt, tailStart()))
/** The index of the first item drawn. Items may be removed from under the window. */
const start = computed(() => {
  const from = first.value < props.items.length ? first.value : tailStart()
  // Never only one before it.
  return from === 1 ? 0 : from
})

/** Draw the items from `index` on, then bring the item `inSight` to the top or the bottom. */
async function showFrom(index: number, inSight: number, edge: 'top' | 'bottom') {
  first.value = index
  await nextTick()
  // Only the list is scrolled, never what the pop-up is in: `scrollIntoView` would.
  const list = scroller()
  const row = list?.querySelectorAll<HTMLElement>(':scope > li')[inSight - start.value]
  if (!list || !row) return
  const top = row.offsetTop - list.offsetTop
  list.scrollTop = edge === 'top' ? top : top + row.offsetHeight - list.clientHeight + 8
}
function showMore() {
  const next = start.value + POPUP_PAGE
  void showFrom(next, next, 'top')
}
function showBefore() {
  void showFrom(Math.max(0, start.value - POPUP_PAGE), start.value - 1, 'bottom')
}

/**
 * The user has just added items after the last: bring them into sight. (Not for those that another
 * client adds: the item that is being edited would go out of sight, and what was typed with it.)
 */
async function showLast() {
  await nextTick()
  const { length } = props.items
  const isDrawn = itemsDrawn(length - start.value, POPUP_PAGE) === length - start.value
  await showFrom(isDrawn ? start.value : tailStart(), length - 1, 'bottom')
}

// === Editing ===

let dismissed = false
const interaction = WidgetEditHandler.NewNested(
  () => props.port,
  () => undefined,
  {
    end: () => emit('close', dismissed),
    // Escape. A menu or an edit inside is canceled before.
    cancel: () => emit('close', true),
    // An edit of an item is a part of it: neither its end nor its cancelling is that of the pop-up.
    childEnded: () => {},
    outlivesChildren: true,
    pointerdown: (e) => {
      if (
        targetIsOutside(e, root.value) &&
        targetIsOutside(e, props.anchor) &&
        targetIsOutside(e, document.getElementById('floatingLayer'))
      )
        // The widget being edited inside comes first: it writes what was typed.
        queueMicrotask(() => root.value && interaction.value.end())
      return false
    },
  },
)
/** Close it with its arrow: as from the keyboard, the focus goes back to what opened it. */
function dismiss() {
  dismissed = true
  interaction.value.end()
}

defineExpose({ end: () => interaction.value.end(), dismiss, showLast })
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
  focusRoot()
  if (props.startAt > 0) await showFrom(first.value, props.startAt, 'top')
})

// === The keyboard ===

const focusRoot = () => root.value?.focus({ preventScroll: true })
const isFocusLost = () => document.activeElement == null || document.activeElement === document.body

/**
 * An edit that ends, and a control that goes, leave the focus nowhere: the pop-up takes it. Not at
 * once: Tab ends the edit first, and then goes on from there.
 */
function keepFocus(event?: FocusEvent) {
  if (event?.relatedTarget != null) return
  setTimeout(() => {
    if (isFocusLost()) focusRoot()
  })
}
watch(
  () => [props.items, start.value],
  () => keepFocus(),
)

function focusControl(which: 'first' | 'last') {
  const controls = [
    ...(root.value?.querySelectorAll<HTMLElement>('button, input, [contenteditable="true"]') ?? []),
  ].filter((control) => control.checkVisibility({ visibilityProperty: true }))
  controls.at(which === 'first' ? 0 : -1)?.focus()
}

/** Tab goes round in the pop-up: before its first control and after its last there is a stop. */
function goRound(event: FocusEvent, to: 'first' | 'last') {
  // From the pop-up itself, the stop before the first is only passed.
  focusControl(event.relatedTarget === root.value ? 'first' : to)
}

const undoAndRedo = graphBindings.handler({
  'graph.undo': () => module.value.undoManager.undo(),
  'graph.redo': () => module.value.undoManager.redo(),
})

/**
 * Keys are for the pop-up while it is open: none of the graph's, but undo and redo. (Escape never gets
 * here: the app cancels the interaction.)
 */
function onKeydown(event: KeyboardEvent) {
  // The app keeps track of which modifiers are held.
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return
  event.stopPropagation()
  // Before the pop-up itself there is no stop: the focus would leave it.
  if (event.key === 'Tab' && event.shiftKey && document.activeElement === root.value) {
    event.preventDefault()
    return focusControl('last')
  }
  if (isListPaste(event)) return emit('paste')
  // An `input` has its own undo.
  if (isTextControl(event.target) && isTextControlShortcut(event)) return
  if (undoAndRedo(event)) return
  // "Select all" would select the text of the whole page.
  if (modKey(event) && event.key.toLowerCase() === 'a' && !isEditableElement(event.target))
    event.preventDefault()
}

// The same where the focus is nowhere, or on a control of the node: the graph would take the keys.
useEvent(
  window,
  'keydown',
  (event) => {
    // A pop-up opened from this one is inside it, and takes them.
    if (!root.value || root.value.querySelector('.ListPopup')) return
    const { activeElement } = document
    const isLost = isFocusLost()
    const isOnNode =
      !root.value.contains(activeElement) &&
      !isEditableElement(activeElement) &&
      props.anchor.closest('.GraphNode')?.contains(activeElement) === true
    if (!isLost && !isOnNode) return
    if (isLost) focusRoot()
    onKeydown(event)
  },
  { capture: true },
)
</script>

<template>
  <Teleport :to="popoverRoot">
    <div
      ref="root"
      class="ListPopup define-node-colors widgetPaddingRoot widgetOutOfLayout selected"
      data-testid="list-popup"
      v-bind="{ [APART_FROM_NODE_ATTRIBUTE]: '' }"
      role="dialog"
      :aria-label="name ? `Items of ${name}` : 'Items of the list'"
      tabindex="-1"
      :style="[floatingStyles, maxHeight]"
      @keydown="onKeydown"
      @focusout="keepFocus"
      @pointerdown.stop
      @click.stop
      @wheel.stop.passive
    >
      <span tabindex="0" data-testid="focus-stop" @focus="goRound($event, 'last')" />
      <div class="header">
        <template v-if="name">{{ name }}: </template
        >{{ items.length === 1 ? '1 item' : `${items.length} items` }}
      </div>
      <div class="body">
        <ListRows
          :items="items"
          :start="start"
          :limit="POPUP_PAGE"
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
          <template #first>
            <button
              v-if="start > 0"
              key="before"
              type="button"
              class="showMore clickable"
              @click="showBefore"
            >
              Show {{ Math.min(start, POPUP_PAGE) }} before
            </button>
          </template>
          <template #more="{ hidden }">
            <button
              v-if="hidden > 0"
              key="more"
              type="button"
              class="showMore clickable"
              @click="showMore"
            >
              Show {{ Math.min(hidden, POPUP_PAGE) }} more
            </button>
          </template>
        </ListRows>
      </div>
      <span tabindex="0" data-testid="focus-stop" @focus="goRound($event, 'first')" />
    </div>
  </Teleport>
</template>

<style scoped>
.ListPopup {
  /* Over the node too: near the lower edge of the window it stands on it. */
  z-index: calc(var(--z-index-component) + 1);
  min-width: 220px;
  max-width: 600px;
  padding: 8px 6px 8px 10px;
  border-radius: 14px;
  background-color: var(--color-node-background);
  color: var(--color-node-text);
  box-shadow:
    0 0 0 1px rgb(0 0 0 / 0.12),
    0 4px 16px rgb(0 0 0 / 0.25);
  outline: none;
  display: flex;
  flex-direction: column;
}

/* In a low window only the list gets lower. */
.header,
.body :deep(.footer) {
  flex: none;
}
.body,
.body :deep(.ListRows) {
  display: flex;
  flex-direction: column;
  min-height: 0;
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
  min-height: var(--node-port-height);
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

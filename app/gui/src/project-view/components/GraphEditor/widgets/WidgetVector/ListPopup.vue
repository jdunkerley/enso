<script setup lang="ts">
/**
 * @file The pop-up of a list that has no place for rows in its node (the node, or the call that holds
 * the list, is on one line): the same rows, eight of them in sight, below the list. It scrolls through
 * the whole list, and draws only what is near (see `listWindow.ts`). Each edit in it applies at once. It closes on Escape and on a press outside it, and keeps the keyboard focus. What
 * is drawn in it takes no edges.
 */
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { WidgetEditHandler } from '$/providers/openedProjects/widgetRegistry/editHandler'
import { isEditableElement, isTextControl, isTextControlShortcut } from '$/utils/event'
import { APART_FROM_NODE_ATTRIBUTE, graphBindings } from '@/bindings'
import ListRows from '@/components/GraphEditor/widgets/WidgetVector/ListRows.vue'
import {
  MAX_WHOLE,
  ROW_INDEX_ATTRIBUTE,
  useListWindow,
} from '@/components/GraphEditor/widgets/WidgetVector/listWindow'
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
import {
  computed,
  nextTick,
  onMounted,
  ref,
  shallowRef,
  toRef,
  useTemplateRef,
  watch,
  type ComponentPublicInstance,
} from 'vue'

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

const popoverRoot = usePopoverRoot()
const { module } = useCurrentProject()
const navigator = injectGraphNavigator(true)
const root = useTemplateRef<HTMLElement>('root')
const rows = useTemplateRef<ComponentPublicInstance>('rows')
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

// === The items drawn ===

const scroller = computed(() =>
  (rows.value?.$el as HTMLElement | undefined)?.querySelector<HTMLElement>(
    ':scope > .DraggableList',
  ),
)
/** As wide as the widest item so far: it does not get wider and narrower as the list is scrolled. */
const minWidth = ref<string>()
const ids = computed(() => props.items.map(({ id }) => id))
const list = useListWindow({
  ids: () => ids.value,
  scroller,
  startAt: props.startAt,
})

watch(
  list.drawn,
  () => {
    if (root.value && props.items.length > MAX_WHOLE)
      minWidth.value = `${Math.max(parseFloat(minWidth.value ?? '0'), root.value.offsetWidth)}px`
  },
  { flush: 'post' },
)

/**
 * The user has just added items after the last: bring them into sight. (Not for those that another
 * client adds: the list stays where the user is.)
 */
async function showLast() {
  await nextTick()
  await list.show(props.items.length - 1, 'bottom')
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
  if (props.startAt > 0) await list.show(props.startAt, 'top')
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
  () => props.items,
  () => keepFocus(),
)

const controlsOf = (element: HTMLElement | null | undefined) =>
  [
    ...(element?.querySelectorAll<HTMLElement>('button, input, [contenteditable="true"]') ?? []),
  ].filter((control) => control.checkVisibility({ visibilityProperty: true }))
/** The first is that of the first item in sight: those before it may not be drawn. */
function focusControl(which: 'first' | 'last') {
  const controls = which === 'first' ? controlsOf(list.elementOf(list.firstInSight())) : []
  if (controls.length === 0) controls.push(...controlsOf(root.value))
  controls.at(which === 'first' ? 0 : -1)?.focus()
}

const rowElementAt = (target: EventTarget | null) =>
  target instanceof Element ?
    target.closest<HTMLElement>(`.DraggableList > [${ROW_INDEX_ATTRIBUTE}]`)
  : null
const rowOf = (target: EventTarget | null) => {
  const element = rowElementAt(target)
  return element && root.value?.contains(element) ?
      Number(element.getAttribute(ROW_INDEX_ATTRIBUTE))
    : undefined
}
/** What the user works in stays drawn when it is scrolled out of sight, with what is typed in it. */
function keepRow(event: Event) {
  const row = rowOf(event.target)
  if (row != null) list.keep(row)
}

/**
 * The arrows, Page Up and Down, Home and End: on a button of an item they go to that of another item,
 * and elsewhere they scroll the list. Returns whether the key was one of them.
 */
function moveByKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.shiftKey || event.altKey || modKey(event)) return false
  const element = scroller.value
  if (!element || isEditableElement(event.target)) return false
  const page = Math.max(1, Math.floor(element.clientHeight / list.rowPitch) - 1)
  const { length } = props.items
  const by: Record<string, number> = {
    ArrowDown: 1,
    ArrowUp: -1,
    PageDown: page,
    PageUp: -page,
    End: length,
    Home: -length,
  }
  const rows = by[event.key]
  if (rows == null) return false
  event.preventDefault()
  const row = rowOf(document.activeElement)
  if (row != null) void focusRow(Math.min(Math.max(row + rows, 0), length - 1))
  else if (event.key === 'End') void list.show(length - 1, 'bottom')
  else if (event.key === 'Home') void list.show(0, 'top')
  else element.scrollTop += rows * list.rowPitch
  return true
}
/** Go on to the same control of another item, which may not be drawn yet. */
async function focusRow(row: number) {
  const from = rowElementAt(document.activeElement)
  const at = controlsOf(from).indexOf(document.activeElement as HTMLElement)
  await list.show(row, 'nearest')
  const controls = controlsOf(list.elementOf(row))
  // (An item may have fewer of them: the last is the one that removes it.)
  const isLast = at === controlsOf(from).length - 1
  ;(isLast ? controls.at(-1) : (controls[at] ?? controls.at(-1)))?.focus({ preventScroll: true })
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
  if (moveByKey(event)) return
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
      :style="[floatingStyles, maxHeight, { minWidth }]"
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
      <div
        class="body"
        @scroll.capture.passive="list.scrolled()"
        @focusin="keepRow"
        @pointerdown.capture="keepRow"
      >
        <ListRows
          ref="rows"
          :items="items"
          :window="list.drawn.value"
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
</style>

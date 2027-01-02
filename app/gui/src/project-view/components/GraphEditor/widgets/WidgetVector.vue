<script setup lang="ts">
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import {
  holderOf,
  inRows,
  ITEMS_ON_ONE_LINE,
  itemsDrawn,
  MAX_ITEM_ROWS,
  savedOpen,
} from '$/providers/openedProjects/graph/argumentRows'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  defineWidget,
  Score,
  WidgetInput,
  widgetProps,
} from '$/providers/openedProjects/widgetRegistry'
import { WidgetEditHandler } from '$/providers/openedProjects/widgetRegistry/editHandler'
import { isTypeDefault } from '$/providers/openedProjects/widgetRegistry/typeDefaults'
import {
  defaultItemCode,
  itemLikeOthers,
  vectorElementType,
  vectorItemConfig,
  vectorItemKind,
} from '@/components/GraphEditor/widgets/WidgetVector/elementType'
import { kindDefaultCode } from '@/components/GraphEditor/widgets/WidgetKindPicker/kindMatch'
import { useKindImports } from '@/components/GraphEditor/widgets/WidgetKindPicker/kindImports'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import ArgumentRowsToggle from '@/components/GraphEditor/widgets/WidgetFunction/ArgumentRowsToggle.vue'
import HiddenItems from '@/components/GraphEditor/widgets/WidgetVector/HiddenItems.vue'
import ListPopup from '@/components/GraphEditor/widgets/WidgetVector/ListPopup.vue'
import ListRows from '@/components/GraphEditor/widgets/WidgetVector/ListRows.vue'
import {
  insertItems,
  moveItem,
  removeItem,
} from '@/components/GraphEditor/widgets/WidgetVector/listItems'
import { isNodeClick } from '@/bindings'
import { widthsOfList } from '@/components/GraphEditor/widgets/WidgetVector/lineWidths'
import { isListPaste } from '@/components/GraphEditor/widgets/WidgetVector/listPaste'
import { listContent, pastedItems } from '@/components/GraphEditor/widgets/WidgetVector/pasteItems'
import DraggableList from '@/components/widgets/DraggableList.vue'
import { PORT_AREA_ATTRIBUTE, REFUSES_EDGES_ATTRIBUTE } from '@/composables/selection'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import {
  injectArgumentRow,
  injectCallRows,
  provideCallRows,
  useArrowFocus,
  useRowsLayout,
} from '@/providers/argumentRow'
import { injectLineRoom } from '@/providers/lineRoom'
import { injectListPopup } from '@/providers/listPopup'
import { usePopoverRoot } from '@/providers/popoverRoot'
import type { PortId } from '@/providers/portInfo'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { ArgumentInfoKey } from '@/util/callTree'
import { useToast } from '@/util/toast'
import {
  computed,
  nextTick,
  ref,
  shallowRef,
  toRef,
  toValue,
  useTemplateRef,
  watch,
  watchEffect,
  type ComponentPublicInstance,
  type WatchSource,
} from 'vue'
import { isAstId, MutableModule } from 'ydoc-shared/ast'

const props = defineProps(widgetProps(widgetDefinition))
const project = useCurrentProject()
const tree = injectWidgetTree()
const argumentRow = injectArgumentRow(true)

function doEdit(editFn: (ast: Ast.MutableVector, edit: Ast.MutableModule) => void) {
  project.module.value.edit((edit) => {
    if (props.input.value instanceof Ast.Vector) {
      editFn(edit.getVersion(props.input.value), edit)
      return props.updateCallback({ edit, directInteraction: true })
    } else {
      const value = Ast.Vector.new(MutableModule.Transient(), [])
      editFn(value, edit)
      return props.updateCallback({
        edit,
        portUpdate: { value, origin: props.input.portId },
        directInteraction: true,
      })
    }
  })
}

// A `Vector Date` argument's items are Dates, so each gets the date picker (and likewise for any type
// whose widget is keyed on it).
const itemType = computed(() => vectorElementType(props.input.expectedType))

// The vector's own expression is the frame the type default is asked in.
const itemConfig = computed(() =>
  vectorItemConfig(
    props.input.dynamicConfig?.kind === 'Vector_Editor' ?
      props.input.dynamicConfig.item_editor
    : undefined,
    itemType.value,
    (type) =>
      props.input.value instanceof Ast.Ast ?
        project.typeDefaults.value.lookup(type, props.input.value.externalId)
      : undefined,
  ),
)

// Asked as soon as the vector is drawn: an empty one draws no item that would ask, and its first ＋
// would otherwise find the items' type default still unknown and write `_`.
watchEffect(() => void itemConfig.value)

/**
 * Whether an annotation's `Vector_Editor` says what a new item is. The list kind of a `Vector X`
 * union member is a type default: its items are written as a plain `Vector X`'s are, imports too.
 */
const annotatedEditor = computed(
  () =>
    props.input.dynamicConfig?.kind === 'Vector_Editor' &&
    !isTypeDefault(props.input.dynamicConfig),
)

/** The kind a new item is written as, when no annotation's `item_default` says what to write. */
const defaultItemKind = computed(() =>
  annotatedEditor.value ? undefined : vectorItemKind(itemConfig.value),
)

const defaultItem = computed(() => {
  if (annotatedEditor.value && props.input.dynamicConfig?.kind === 'Vector_Editor')
    return Ast.parseExpression(props.input.dynamicConfig.item_default) ?? DEFAULT_ITEM.value
  const typed =
    (defaultItemKind.value !== undefined ? kindDefaultCode(defaultItemKind.value) : undefined) ??
    defaultItemCode(itemType.value)
  const code = typed ?? itemLikeOthers(value.value)
  return (code != null ? Ast.parseExpression(code) : undefined) ?? DEFAULT_ITEM.value
})

const addKindImports = useKindImports()

function handleAddItem() {
  if (props.input.editHandler?.addItem()) return
  const last = value.value.length
  doEdit((ast, edit) => {
    // The kind's imports, as switching to that kind in the picker adds them.
    addKindImports(edit, defaultItemKind.value)
    insertItems(ast, [defaultItem.value])
  })
  void showAdded(last)
}

const pasteToast = useToast.error()
async function handlePaste() {
  try {
    const text = await window.navigator.clipboard.readText()
    const { expectedType, dynamicConfig } = props.input
    // The default widget of a type says no more than the type.
    const annotation = isTypeDefault(dynamicConfig) ? undefined : dynamicConfig
    const pasted = pastedItems(text, listContent(expectedType, annotation), value.value)
    if (!pasted.ok) return pasteToast.show(pasted.error.payload)
    // Parsed together: one by one, thousands take seconds.
    const items = Ast.parseExpression(`[${pasted.value.join(', ')}]`)
    if (!(items instanceof Ast.MutableVector) || items.length !== pasted.value.length)
      throw new Error('The pasted items are not a list.')
    const first = value.value.length
    // A step of its own: edits that follow each other at once are joined otherwise.
    const release = project.module.value.undoManager.holdStep()
    try {
      doEdit((ast) => insertItems(ast, [...items.values()] as Ast.Owned<Ast.MutableExpression>[]))
    } finally {
      release()
    }
    void showAdded(first, first + pasted.value.length - 1)
  } catch (error) {
    console.error('Pasting into a list failed.', error)
    pasteToast.show('Pasting failed, and the list was not changed.')
  }
}
function handleRemove(index: number) {
  const byKeyboard = root.value?.querySelector(':focus-visible') != null
  doEdit((ast) => removeItem(ast, index))
  // The last item takes the rows with it. (Any other leaves the focus to the next one.)
  if (byKeyboard)
    void nextTick(() => document.activeElement === document.body && arrowFocus.focusArrow())
}

/** On a control of the list, `Mod+V` is for the list, and Delete and Backspace not for the node. */
function onKeydown(event: KeyboardEvent) {
  if (isListPaste(event)) void handlePaste()
  else if (event.key === 'Delete' || event.key === 'Backspace') event.stopPropagation()
}

function handleReorder(oldIndex: number, newIndex: number) {
  doEdit((ast) => moveItem(ast, oldIndex, newIndex))
}

function handleDropInsert(index: number, payload: string) {
  const expr = Ast.deserializeExpression(payload)
  if (!expr) return
  doEdit((ast) => insertItems(ast, [expr], index))
  void showAdded(index)
}

/** What was added at the end, or is not drawn, is shown in the pop-up, which opens for it. */
async function showAdded(first: number, last = first) {
  await nextTick()
  await lineRoom?.settled()
  const { length } = value.value
  if (popup.value) {
    if (last === length - 1) void popupComponent.value?.showLast()
  } else if (last < length && last >= length - hiddenCount.value)
    openPopup(countButton.value?.element ?? root.value, first)
}

const value = computed({
  get() {
    return props.input.value instanceof Ast.Vector ? [...props.input.value.values()] : []
  },
  set(value) {
    // This doesn't preserve AST identities, because the values are not `Ast.Owned`.
    // Getting/setting an Array is incompatible with ideal synchronization anyway;
    // `DraggableList` needs to operate on the `Ast.Vector` for edits to be merged as `Y.Array` operations.
    const newAst = Ast.Vector.build(value, (element, tempModule) => tempModule.copy(element))
    props.updateCallback({
      portUpdate: { value: newAst, origin: props.input.portId },
      directInteraction: true,
    })
  },
})

const navigator = injectGraphNavigator(true)

function useChildEditForwarding(input: WatchSource<Ast.Expression | unknown>) {
  let editStarted = false
  const childEdit = shallowRef<{
    origin: PortId
    editedValue: Ast.Owned<Ast.MutableExpression> | string
  }>()

  watchEffect(() => {
    if (!editStarted && !childEdit.value) return
    const inputValue = toValue(input)
    if (!(inputValue instanceof Ast.Ast)) return
    const editedAst = Ast.copyIntoNewModule(inputValue as Ast.Expression)
    if (childEdit.value) {
      const module = editedAst.module
      const origin = childEdit.value.origin
      const ast = isAstId(origin) ? module.tryGet(origin) : undefined
      if (ast) {
        const replacement = childEdit.value.editedValue
        ast.replace(
          typeof replacement === 'string' ? Ast.parseExpression(replacement, module)! : replacement,
        )
      }
    }
    editHandler.value.edit(editedAst)
    editStarted = true
  })

  return {
    childEnded: (origin: PortId) => {
      if (childEdit.value?.origin === origin) childEdit.value = undefined
    },
    edit: (origin: PortId, value: Ast.Owned<Ast.MutableExpression> | string) => {
      // The ID is used to locate a subtree; if the port isn't identified by an AstId, the lookup will simply fail.
      childEdit.value = { origin, editedValue: value }
    },
  }
}
const { childEnded, edit } = useChildEditForwarding(toRef(props.input, 'value'))

const editHandler = WidgetEditHandler.New(props, {
  cancel: () => {},
  end: () => {},
  childEnded,
  edit,
})

function itemInput(
  ast: Ast.Expression,
  handler: WidgetEditHandler = editHandler.value,
): WidgetInput {
  return {
    ...WidgetInput.FromAst(ast),
    ...(itemType.value != null ? { expectedType: itemType.value } : {}),
    dynamicConfig: itemConfig.value,
    forcePort: true,
    editHandler: handler,
  }
}

// === Rows and the pop-up ===

const root = useTemplateRef<HTMLElement>('root')
const popoverRoot = usePopoverRoot(true)
const graph = project.graph
const holder = injectCallRows(true)
const nodeId = computed(() => (tree.externalId != null ? asNodeId(tree.externalId) : undefined))
const list = computed(() =>
  props.input.value instanceof Ast.Vector ? props.input.value : undefined,
)
/** The list is the whole node: the node's own state opens it. */
const outermost = computed(() => {
  const node = nodeId.value && graph.value.db.nodeIdToNode.get(nodeId.value)
  return node != null && list.value != null && Ast.unwrapGroups(node.innerExpr).id === list.value.id
})
const heldInRows = computed(
  () =>
    holder != null &&
    list.value != null &&
    holder.rows.value &&
    holderOf(list.value) === holder.callId.value,
)
const rows = computed(
  () =>
    list.value != null &&
    value.value.length > 0 &&
    inRows({
      nodeOpen: tree.argumentRows,
      // `tree.argumentRows` is false while a frame hangs from the node.
      frameOpen: false,
      parentInRows: heldInRows.value,
      saved: savedOpen(list.value),
      opensByDefault: value.value.length > 1,
      depth: outermost.value ? 0 : 1,
      // An operand is held by no list: see `holderOf`.
      inOperatorChain: false,
    }),
)
const layout =
  holder?.layout ??
  useRowsLayout(
    root,
    () => tree.rootElement,
    () => rows.value,
  )
provideCallRows({
  callId: toRef(() => list.value?.id),
  name: toRef(() => 'the list'),
  rows,
  outermost,
  toggle: pressArrow,
  layout,
})

// The node has something to put in rows.
watchEffect((onCleanup) => {
  const id = outermost.value && value.value.length > 0 ? nodeId.value : undefined
  if (id == null) return
  const { nodeShowsArguments } = graph.value
  nodeShowsArguments.add(id)
  onCleanup(() => nodeShowsArguments.delete(id))
})

const argumentName = computed(() => props.input[ArgumentInfoKey]?.info?.name)
const itemCount = computed(() =>
  value.value.length === 1 ? '1 item' : `${value.value.length} items`,
)

/** Whether there is a node for the pop-up to hang from: a default value in a signature has none. */
const hasPopup = computed(
  () =>
    popoverRoot?.value != null &&
    nodeId.value != null &&
    graph.value.db.nodeIdToNode.has(nodeId.value),
)
/** How many items there is room for on one line: more, when the user made the node wider. */
const lineLimit = ref(ITEMS_ON_ONE_LINE)
/** The items drawn on one line: with nowhere to show the others, all of them. */
const shown = computed(() =>
  hasPopup.value ?
    value.value.slice(0, itemsDrawn(value.value.length, lineLimit.value))
  : value.value,
)
const shownInRows = computed(() => itemsDrawn(value.value.length, MAX_ITEM_ROWS))
const hiddenCount = computed(
  () => value.value.length - (rows.value ? shownInRows.value : shown.value.length),
)
const countButton = useTemplateRef<InstanceType<typeof HiddenItems>>('countButton')

// What a pop-up draws is not on the line of the node.
const lineRoom = injectListPopup(true) ? undefined : injectLineRoom(true)
const line = useTemplateRef<ComponentPublicInstance>('line')
const lineElement = () => line.value?.$el as HTMLElement | undefined
const itemIds = computed(() => value.value.map(({ id }) => id))
const lineList = {
  ids: () => itemIds.value,
  keyOf: (index: number) => `${itemIds.value[index]} ${value.value[index]?.code()}`,
  limit: lineLimit,
  measure: () => widthsOfList(lineElement(), countButton.value?.element),
  element: lineElement,
}
watchEffect((onCleanup) => {
  if (lineRoom && hasPopup.value && !rows.value && value.value.length > 0)
    onCleanup(lineRoom.add(lineList))
})

/** The arrow opens rows in the node where there is a place for them, and the pop-up elsewhere. */
const opensInNode = computed(
  () =>
    value.value.length > 0 &&
    (heldInRows.value ||
      (outermost.value && nodeId.value != null && graph.value.canOpenRows(nodeId.value))),
)
const arrowFocus = useArrowFocus(
  root,
  ':scope > [data-testid="toggle-list"], :scope > .head [data-testid="toggle-list"]',
)
const keepsArrow = arrowFocus.keepsArrow
/** On one line it shows on a selected node, and always where it is the way to what is not drawn. */
const showArrow = computed(
  () =>
    hasPopup.value &&
    (hiddenCount.value > 0 ||
      tree.showDetails ||
      heldInRows.value ||
      keepsArrow.value ||
      popup.value != null),
)
const arrowLabel = computed(() => {
  const name = argumentName.value ?? 'the list'
  return opensInNode.value || rows.value ? `Items of ${name} in rows` : `Edit ${name}`
})

function pressArrow() {
  const id = nodeId.value
  if (rows.value || opensInNode.value) {
    if (id == null || list.value == null) return
    const listId = list.value.id
    const open = !rows.value
    arrowFocus.pressed(open, () => {
      if (outermost.value) graph.value.setArgumentRows([id], open)
      else graph.value.setCallRows(id, listId, open)
    })
  } else if (popup.value) popupComponent.value?.dismiss()
  else openPopup(root.value)
}

/**
 * The pop-up, while it is open: what it hangs from, the item it opened at, and the control of the list
 * that had the keyboard focus.
 */
const popup = shallowRef<{
  anchor: HTMLElement
  startAt: number
  openedFrom: HTMLElement | undefined
}>()
const popupComponent = useTemplateRef('popupComponent')
// Its items are in rows now, or on one line (another client, or an undo, did it).
watch(rows, () => popupComponent.value?.end())
// The count it hangs from is gone with the last item that was not drawn.
watch(
  [() => value.value.length, hiddenCount],
  () => {
    if (popup.value?.anchor.isConnected === false && root.value)
      popup.value = { ...popup.value, anchor: root.value }
  },
  { flush: 'post' },
)
function openPopup(anchor: HTMLElement | null, startAt = 0) {
  if (!anchor) return
  const { activeElement } = document
  const isInList = root.value?.contains(activeElement) && activeElement instanceof HTMLElement
  popup.value = { anchor, startAt, openedFrom: isInList ? activeElement : undefined }
}
/** The count opens the pop-up at the first item that is not drawn, also where the arrow opens rows. */
function pressCount(button: HTMLElement) {
  if (popup.value) popupComponent.value?.dismiss()
  else openPopup(button, value.value.length - hiddenCount.value)
}
/** `dismissed`: from the keyboard or with the arrow, not by a press or an action elsewhere. */
function closePopup(dismissed: boolean) {
  const closed = popup.value
  popup.value = undefined
  if (!dismissed || !closed?.openedFrom) return
  // Back to what opened it: the count, "Add item" or "Paste", or the arrow.
  const { openedFrom } = closed
  void nextTick(() => {
    const isArrow = openedFrom.dataset.testid === 'toggle-list'
    if (openedFrom.isConnected && !isArrow) openedFrom.focus({ preventScroll: true })
    else arrowFocus.focusArrow()
  })
}

/**
 * An edge over the list is for the item it is over, or for none: dropped on the count or a button, it
 * would replace all the items. An empty list has none to lose, and nothing else to take the edge.
 */
const edgeAttributes = computed(() =>
  value.value.length > 0 ? { [REFUSES_EDGES_ATTRIBUTE]: '' } : {},
)
const itemAttributes = (item: Ast.Ast) => ({ [PORT_AREA_ATTRIBUTE]: item.id })
</script>

<script lang="ts">
export const widgetDefinition = defineWidget(
  WidgetInput.placeholderOrAstMatcher(Ast.Vector),
  {
    priority: 500,
    score: (props) =>
      props.input.dynamicConfig?.kind === 'Vector_Editor' ? Score.Perfect
      : props.input.dynamicConfig?.kind === 'SomeOfFunctionCalls' ? Score.Perfect
      : props.input.dynamicConfig?.kind === 'Pending' && !isLong(props.input.value) ? Score.Mismatch
      : props.input.value instanceof Ast.Vector ? Score.Good
      : props.input.expectedType?.startsWith('Standard.Base.Data.Vector.Vector') ? Score.Good
      : Score.Mismatch,
  },
  import.meta.hot,
)

/** What is drawn in the meantime, for a list whose widget is still asked for, draws every item. */
const isLong = (value: unknown) => value instanceof Ast.Vector && value.length > MAX_ITEM_ROWS

const DEFAULT_ITEM = computed(() => Ast.Wildcard.new())
</script>

<template>
  <div
    ref="root"
    class="WidgetVector"
    :class="{ widgetParent: !rows, listRows: rows, outermost }"
    data-testid="list"
    v-bind="edgeAttributes"
    @keydown="onKeydown"
  >
    <template v-if="rows">
      <div class="head" @click="(e) => !isNodeClick(e) && e.stopPropagation()">
        <span class="chip widgetSingleLine">
          <span class="token">[ … ]</span>
          <ArgumentRowsToggle
            open
            testId="toggle-list"
            :label="arrowLabel"
            :atNodeEnd="outermost"
            @toggle="pressArrow"
          />
        </span>
        <span class="itemCount" data-testid="item-count">{{ itemCount }}</span>
      </div>
      <ListRows
        class="rows"
        :items="value"
        :limit="MAX_ITEM_ROWS"
        :showHandles="tree.showDetails"
        :noDragging="popup != null"
        @addItem="handleAddItem"
        @paste="handlePaste"
        @remove="handleRemove"
        @reorder="handleReorder"
        @dropInsert="handleDropInsert"
      >
        <template #default="{ item }">
          <NodeWidget :input="itemInput(item)" nest />
        </template>
        <template #more="{ hidden }">
          <HiddenItems
            v-if="hidden > 0 && list"
            key="hidden"
            ref="countButton"
            asRow
            :list="list.id"
            :count="hidden"
            :updateCallback="props.updateCallback"
            @open="pressCount"
          />
        </template>
      </ListRows>
    </template>
    <template v-else>
      <span class="token widgetSingleLine widgetApplyPadding">[</span>
      <DraggableList
        ref="line"
        :items="shown"
        axis="x"
        :showHandles="tree.showDetails"
        :keepHandlesRoom="argumentRow?.row.value != null"
        :handlesOver="lineRoom?.hasWidth.value ?? false"
        :noDragging="popup != null"
        :itemAttributes="itemAttributes"
        :ignoresClick="isNodeClick"
        :getKey="(ast) => ast.id"
        dragMimeType="application/x-enso-ast-node"
        :toPlainText="Ast.serializeExpression"
        :toDragPayload="Ast.serializeExpression"
        :toDragPosition="(p) => navigator?.clientToScenePos(p) ?? p"
        @addItem="handleAddItem"
        @remove="handleRemove"
        @reorder="handleReorder"
        @dropInsert="handleDropInsert"
      >
        <template #default="{ item }">
          <NodeWidget :input="itemInput(item)" nest />
        </template>
        <template #separator>
          <div class="token widgetSingleLine widgetApplyPadding">,&nbsp;</div>
        </template>
        <template #after>
          <HiddenItems
            v-if="hiddenCount > 0 && list"
            key="hidden"
            ref="countButton"
            :list="list.id"
            :count="hiddenCount"
            :updateCallback="props.updateCallback"
            @open="pressCount"
          />
        </template>
      </DraggableList>
      <span class="token widgetSingleLine widgetApplyPadding">]</span>
      <ArgumentRowsToggle
        v-if="showArrow"
        testId="toggle-list"
        :open="popup != null"
        :label="arrowLabel"
        :popup="!opensInNode"
        @toggle="pressArrow"
        @blur="keepsArrow = false"
      />
    </template>
    <ListPopup
      v-if="popup"
      ref="popupComponent"
      :port="props.input.portId"
      :anchor="popup.anchor"
      :startAt="popup.startAt"
      :name="argumentName"
      :items="value"
      @close="closePopup"
      @addItem="handleAddItem"
      @paste="handlePaste"
      @remove="handleRemove"
      @reorder="handleReorder"
      @dropInsert="handleDropInsert"
    >
      <template #default="{ item, interaction }">
        <NodeWidget :input="itemInput(item, interaction)" nest />
      </template>
    </ListPopup>
  </div>
</template>
<style scoped>
.WidgetVector {
  position: relative;
}

.token {
  opacity: 0.33;
  user-select: none;
}

/* In rows: the brackets and the count, then a line for each item behind a thin line. */
.listRows {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;

  &.outermost {
    position: static;
    padding-bottom: 4px;
  }
}

.head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--node-port-height);
  /* The room of the arrow at the node's right end. */
  .outermost > & {
    padding-right: calc(var(--node-port-height) + 4px);
  }
}

.chip {
  display: flex;
  align-items: center;
  height: var(--node-port-height);
  padding-left: 8px;
  border-radius: var(--node-port-border-radius);
  background-color: color-mix(in srgb, currentColor 12%, transparent);
  .outermost > .head > & {
    padding-right: 8px;
  }
}

.itemCount {
  font-family: var(--font-sans);
  font-size: 12px;
  opacity: 0.65;
  white-space: nowrap;
}

.rows {
  margin-left: 11px;
  padding-left: 11px;
  border-left: 1px solid color-mix(in srgb, currentColor 30%, transparent);
  .outermost > & {
    margin-left: 0;
    padding-left: 0;
    border-left: none;
  }
}
</style>

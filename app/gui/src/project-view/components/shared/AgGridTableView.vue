<script lang="ts">
import type { CellCoord } from './AgGridTableView/communityCellRange'

// The optional props admit an explicit `undefined`, which Vue treats as absent: wrappers forward
// their own `$props` here, and in `$props` an optional prop that was not passed is present as
// `undefined` (plain `boolean` props excepted, which Vue casts to `false`).
export type AgGridTableViewProps<TData, TValue> = {
  rowData: TData[]
  columnDefs: (ColDef<TData, TValue> | ColGroupDef<TData>)[] | null
  defaultColDef: ColDef<TData>
  getRowId?: GetRowIdFunc<TData> | undefined
  components?: Record<string, Component> | undefined
  singleClickEdit?: boolean
  stopEditingWhenCellsLoseFocus?: boolean
  suppressDragLeaveHidesColumns?: boolean
  suppressMoveWhenColumnDragging?: boolean
  textFormatOption?: TextFormatOptions | undefined
  processDataFromClipboard?:
    ((params: ProcessDataFromClipboardParams<TData>) => string[][] | null) | undefined
  datasource?: IDatasource | boolean | undefined
  isServerSideModel?: boolean
  /** Keep the sorting, order and widths of the columns when `gridIdHash` changes but they do not. */
  keepColumnState?: boolean
  /** Stay at the scroll position when `rowData` changes: AG Grid goes to the top by default. */
  keepScrollOnNewData?: boolean
  gridIdHash?: string | null | undefined
  getContextMenuItems?:
    ((params: GetContextMenuItemsParams) => (MenuItemDef | DefaultMenuItem)[]) | undefined
}

/**
 * A more specialized version of AGGrid's `MenuItemDef` to simplify testing (the tests need to provide
 * only values actually used by the composable)
 */
export interface MenuItem<TData> extends MenuItemDef<TData> {
  action: (params: {
    node: { data: TData | undefined } | null
    api: { copyToClipboard: () => void; cutToClipboard: () => void; pasteFromClipboard: () => void }
  }) => void
}

const AGGRID_DEFAULT_COPY_ICON =
  '<span class="ag-icon ag-icon-copy" unselectable="on" role="presentation"></span>'
const AGGRID_DEFAULT_CUT_ICON =
  '<span class="ag-icon ag-icon-cut" unselectable="on" role="presentation"></span>'
const AGGRID_DEFAULT_PASTE_ICON =
  '<span class="ag-icon ag-icon-paste" unselectable="on" role="presentation"></span>'

/** Whether to include column headers in copied clipboard content or not. See {@link sendToClipboard}. */
const copyWithHeaders = ref(false)

export const commonContextMenuActions = {
  cut: {
    name: 'Cut',
    shortcut: gridBindings.bindings['grid.cutCells'].humanReadable,
    action: ({ api }) => {
      copyWithHeaders.value = false
      api.cutToClipboard()
    },
    icon: AGGRID_DEFAULT_CUT_ICON,
  },
  copy: {
    name: 'Copy',
    shortcut: gridBindings.bindings['grid.copyCells'].humanReadable,
    action: ({ api }) => {
      copyWithHeaders.value = false
      api.copyToClipboard()
    },
    icon: AGGRID_DEFAULT_COPY_ICON,
  },
  copyWithHeaders: {
    name: 'Copy with Headers',
    action: ({ api }) => {
      copyWithHeaders.value = true
      api.copyToClipboard()
    },
    icon: AGGRID_DEFAULT_COPY_ICON,
  },
  paste: {
    name: 'Paste',
    shortcut: gridBindings.bindings['grid.pasteCells'].humanReadable,
    action: ({ api }) => api.pasteFromClipboard(),
    icon: AGGRID_DEFAULT_PASTE_ICON,
  },
} satisfies Record<string, MenuItem<unknown>>

/**
 * Merges the cell-range highlight into `defaultColDef`, closing directly over this grid instance's
 * own `isInRange` predicate — no module-level indirection needed (a prior version routed through a
 * module-level ref, which leaked state across simultaneously-mounted grid instances; closing
 * per-instance avoids that entirely). It must be a `cellClassRules` entry on the `ColDef`, not a
 * top-level grid option: `cellClassRules` only exists on `ColDef` (verified against
 * `ComponentUtil.ALL_PROPERTIES`), which is why a grid-level version used to silently do nothing.
 */
export function buildDefaultColDef<TData, TValue>(
  defaultColDef: ColDef<TData, TValue>,
  isInRange: (coord: CellCoord) => boolean,
): ColDef<TData, TValue> {
  return {
    ...defaultColDef,
    cellClassRules: {
      ...defaultColDef.cellClassRules,
      // Read the column id from the runtime column, not from `colDef`: `colDef` is the definition
      // as supplied, and TableVisualization's `toField` sets only `field`/`headerName`, leaving
      // `colDef.colId` undefined there. AG Grid derives an id for the runtime column regardless,
      // so keying off `colDef` made this predicate always false for visualizations — the highlight
      // never appeared, even though range tracking (which uses `column.getColId()` throughout) was
      // working. `colDef.colId` remains as a fallback for callers that do set it explicitly.
      communityCellRangeSelected: (params: {
        node: { rowIndex: number | null }
        column?: { getColId: () => string } | null | undefined
        colDef: { colId?: string }
      }) => {
        const colId = params.column?.getColId() ?? params.colDef.colId
        return (
          params.node.rowIndex != null &&
          colId != null &&
          isInRange({ rowIndex: params.node.rowIndex, colId })
        )
      },
    },
  }
}
</script>

<script setup lang="ts" generic="TData, TValue">
/**
 * Component adding some useful logic to AGGrid table component (like keeping track of colum sizes),
 * and using common style for tables in our application.
 */ import { LINE_BOUNDARIES } from '$/utils/data/string'
import { gridBindings } from '@/bindings'
import { clipboardNodeData, writeClipboard } from '@/components/GraphEditor/graphClipboard'
import {
  parseTsvData,
  rowsToTsv,
  tableToEnsoExpression,
} from '@/components/GraphEditor/widgets/WidgetTableEditor/tableParsing'
import type { TextFormatOptions } from '@/components/visualizations/TableVisualization.vue'
import {
  default as VueComponentHost,
  VueHostInstance,
  type VueComponentHandle,
} from '@/components/VueHostRender.vue'
import { modKey } from '@/composables/events'
import { registerHandlers } from '@/providers/action'
import { useAutoBlur } from '@/util/autoBlur'
import type {
  BodyScrollEndEvent,
  CellContextMenuEvent,
  CellEditingStartedEvent,
  CellEditingStoppedEvent,
  ColDef,
  ColGroupDef,
  ColumnMovedEvent,
  ColumnResizedEvent,
  ColumnVisibleEvent,
  DefaultMenuItem,
  FirstDataRenderedEvent,
  GetContextMenuItems,
  GetContextMenuItemsParams,
  GetRowIdFunc,
  GridApi,
  GridPreDestroyedEvent,
  GridReadyEvent,
  GridState,
  ICellEditorComp,
  IDatasource,
  IHeaderComp,
  IHeaderParams,
  MenuItemDef,
  ProcessDataFromClipboardParams,
  RowDataUpdatedEvent,
  RowEditingStartedEvent,
  RowEditingStoppedEvent,
  RowHeightParams,
  SortChangedEvent,
} from 'ag-grid-community'
import * as iter from 'enso-common/src/utilities/data/iter'
import * as objects from 'enso-common/src/utilities/data/object'
import {
  computed,
  h,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  watch,
  type Component,
  type ComponentInstance,
} from 'vue'
import { AG_GRID_LOCALE_EN } from '@ag-grid-community/locale'

import {
  cellCoordFromEvent,
  displayedColumnIds,
  useCommunityCellRange,
} from './AgGridTableView/communityCellRange'
import {
  installCommunityClipboardPatch,
  type ClipboardDeps,
  type PasteDeps,
} from './AgGridTableView/communityClipboard'

/**
 * `GridPopupMenu` deliberately lives outside `components/shared/` even though this shared
 * component imports it. `shared/README.md`'s "shared components must depend only on shared
 * components" rule exists because a non-shared dependency would be missing styles *inside the
 * shadow root* — but `GridPopupMenu` always `<Teleport>`s to `#floatingLayer` in the light DOM
 * and never renders in the shadow root, so it needs globally-injected (non-shared) styles, which
 * is exactly what living outside `shared/` gives it. Keeping it in `shared/` is what breaks it:
 * custom-element-mode compilation (`vite.config.ts`'s `customElement` matcher) would leave its
 * styles unapplied in both this component's light-DOM path and the shadow-DOM visualization path
 * (see `GridPopupMenu.vue`'s own comment for the visualization-side half of that story). Do not
 * "fix" this by moving it back.
 */ import GridPopupMenu from '@/components/GridPopupMenu.vue'
import {
  resolveGridMenuItems,
  type ColumnMenus,
  type GridMenuItem,
} from './AgGridTableView/gridPopupMenuItems'

const props = defineProps<AgGridTableViewProps<TData, TValue>>()
const emit = defineEmits<{
  cellEditingStarted: [event: CellEditingStartedEvent]
  cellEditingStopped: [event: CellEditingStoppedEvent]
  rowEditingStarted: [event: RowEditingStartedEvent]
  rowEditingStopped: [event: RowEditingStoppedEvent]
  rowDataUpdated: [event: RowDataUpdatedEvent]
  sortOrFilterUpdated: [event: SortChangedEvent]
  columnVisibleChanged: [event: ColumnVisibleEvent]
  columnMoved: [event: ColumnMovedEvent]
  bodyScrollEnd: [event: BodyScrollEndEvent]
}>()
defineOptions({ inheritAttrs: false })

const widths = reactive(new Map<string, number>())
const wrapper = ref<HTMLElement>()
const grid = ref<ComponentInstance<typeof AgGridVue>>()
const gridApi = shallowRef<GridApi<TData>>()
const popupParent = document.body
useAutoBlur(() => grid.value?.$el)

const {
  range: communityRange,
  startAt,
  extendTo,
  clear,
  isInRange,
  rectangle,
} = useCommunityCellRange(() => displayedColumnIds(gridApi.value))

const effectiveDefaultColDef = computed(() => buildDefaultColDef(props.defaultColDef, isInRange))

function onGridReady(event: GridReadyEvent<TData>) {
  gridApi.value = event.api
  // A new grid means the previous one's coordinates are meaningless. `gridKey` changes on a table
  // version change or `forceGridRefresh`, which recreates the grid without any sort/filter event —
  // the two places that otherwise clear the range — so a stale rectangle would survive and both
  // highlight and copy/cut the wrong cells.
  clear()
  installCommunityClipboardPatch(event.api, clipboardDeps, pasteClipboardDeps)
}

/**
 * Forget the API as soon as its grid starts to be destroyed. The cell class rule behind the range
 * highlight and the deferred repaint both go through `gridApi`, and AG Grid keeps evaluating cell
 * rules while it removes the rows; a destroyed API answers `undefined` to calls that are typed to
 * return values (warning #26 and then `TypeError`s). Comparing the API keeps a late event of an old
 * grid from dropping the API of the grid that replaced it (`gridKey` changed).
 */
function onGridPreDestroyed(event: GridPreDestroyedEvent<TData>) {
  if (gridApi.value === event.api) gridApi.value = undefined
}

onBeforeUnmount(() => {
  gridApi.value = undefined
})

function clipboardDeps(): ClipboardDeps {
  return {
    // Deliberately not an `as unknown as` cast: these structural types name the exact grid API
    // this file depends on, and checking them against the real `GridApi` is the only thing that
    // catches a method disappearing under us. `api.getValue` vanishing in v33 reached CI as a
    // silently broken copy because a double cast used to sit here.
    gridApi: gridApi.value as ClipboardDeps['gridApi'],
    rectangle,
    processCellForClipboard,
    sendToClipboard,
  }
}

function pasteClipboardDeps(): PasteDeps {
  return {
    gridApi: gridApi.value as PasteDeps['gridApi'],
    readClipboardText: () => navigator.clipboard.readText(),
    processDataFromClipboard: (params) => props.processDataFromClipboard?.(params as any),
    parseTsvData,
  }
}

// Server-side sorting and filtering is backed by AG Grid Community's Infinite Row Model.
const rowModelType = computed(() => (props.isServerSideModel ? 'infinite' : 'clientSide'))

const infiniteDatasourceValue = computed(() =>
  rowModelType.value === 'infinite' ? (props.datasource as IDatasource) : undefined,
)

const gridKeyIncrement = ref(0)
const gridKey = computed(() =>
  props.gridIdHash ?
    `${props.gridIdHash}-${gridKeyIncrement.value}`
  : `grid-${gridKeyIncrement.value}`,
)

/** What a grid made for another version of the same columns starts with. */
const initialState = shallowRef<GridState>()
// Just before the render that replaces the grid: the props are the new ones, and the old grid is
// still there to ask.
watch(gridKey, () => {
  const ids = (columns: (string | undefined)[] | undefined) => JSON.stringify(columns?.sort())
  const api = gridApi.value
  const sameColumns =
    props.keepColumnState &&
    api != null &&
    ids(api.getColumns()?.map((column) => column.getColId())) ===
      ids(props.columnDefs?.map((column) => ('field' in column ? column.field : undefined)))
  if (!sameColumns) return (initialState.value = undefined)
  const { sort, columnOrder, columnVisibility, columnSizing } = api.getState()
  initialState.value = definedOnly({ sort, columnOrder, columnVisibility, columnSizing })
})

const forceGridRefresh = () => {
  // With a server-side datasource this forces the grid to 'refresh' and call getRows.
  gridKeyIncrement.value++
}

watch(
  () => props.textFormatOption,
  () => {
    gridApi.value?.redrawRows()
    gridApi.value?.resetRowHeights()
  },
)

function updateColumnWidths(event: FirstDataRenderedEvent | RowDataUpdatedEvent) {
  if (event.api == null) {
    console.warn('AG Grid API does not exist.')
    return
  }
  const cols = event.api.getAllGridColumns().filter((c) => {
    const id = c.getColId()
    return id && !widths.has(id)
  })
  event.api.autoSizeColumns(cols)
}

function lockColumnSize(e: ColumnResizedEvent) {
  // Check if the resize is finished, and it's not from the API (which is triggered by us).
  if (!e.finished || e.source === 'api') return
  // If the user manually resized (or manually autosized) a column, we don't want to auto-size it
  // on a resize.
  if (e.source !== 'autosizeColumns') {
    for (const column of e.columns ?? []) {
      const id = column.getColId()
      if (id) widths.set(id, column.getActualWidth())
    }
  }
}

/**
 * Copy the provided TSV-formatted table data to the clipboard.
 *
 * The data will be copied as `text/plain` TSV data for spreadsheet applications, and an Enso-specific MIME section for
 * pasting as a new table node.
 *
 * By default, AG Grid writes only `text/plain` TSV data to the clipboard. This is sufficient to paste into spreadsheet
 * applications, which are liberal in what they try to interpret as tabular data; however, when pasting into Enso, the
 * application needs to be able to distinguish tabular clipboard contents to choose the correct paste action.
 *
 * Our heuristic to identify clipboard data from applications like Excel and Google Sheets is to check for a <table> tag
 * in the clipboard `text/html` data. If we were to add a `text/html` section to the data so that it could be recognized
 * like other spreadsheets, when pasting into other applications some applications might use the `text/html` data in
 * preference to the `text/plain` content--so we would need to construct an HTML table that fully represents the
 * content.
 *
 * To avoid that complexity, we bypass our table-data detection by including application-specific data in the clipboard
 * content. This data contains a ready-to-paste node that constructs an Enso table from the provided TSV.
 */
function sendToClipboard({ data }: { data: string }) {
  const rows = parseTsvData(data)
  if (rows == null) return
  // First row of `data` contains column names.
  const columnNames = rows[0]
  const rowsWithoutHeaders = rows.slice(1)
  const expression = tableToEnsoExpression(rowsWithoutHeaders, columnNames)
  if (expression == null) return
  const clipboardContent = copyWithHeaders.value ? rows : rowsWithoutHeaders
  return writeClipboard({
    ...clipboardNodeData([{ expression }]),
    'text/plain': rowsToTsv(clipboardContent),
  })
}

/**
 * AgGrid does not conform RFC 4180 when serializing copied cells to TSV before calling {@link sendToClipboard}.
 * We need to escape tabs, newlines and double quotes in the cell values to make
 * sure round-trip with Excel and Google Spreadsheet works.
 */
function processCellForClipboard({
  value,
  formatValue,
}: {
  value: any
  formatValue: (arg: any) => string
}) {
  if (value == null) return ''
  else if (typeof value === 'object' && '_display_text_' in value && value['_display_text_'])
    return String(value['_display_text_'])
  const formatted = formatValue(value)
  if (formatted.match(/[\t\n\r"]/)) {
    return `"${formatted.replaceAll(/"/g, '""')}"`
  }
  return formatted
}

defineExpose({ gridApi, forceGridRefresh })

// === Keybinds ===

function gridAction(action: () => void) {
  return {
    action: () => {
      if (gridApi.value?.getFocusedCell() == null) return
      action()
    },
  }
}

const actionHandlers = registerHandlers({
  'grid.cutCells': gridAction(() => {
    copyWithHeaders.value = false
    gridApi.value?.cutToClipboard()
  }),
  'grid.copyCells': gridAction(() => {
    copyWithHeaders.value = false
    gridApi.value?.copyToClipboard()
  }),
  'grid.pasteCells': gridAction(() => gridApi.value?.pasteFromClipboard()),
})

const handler = gridBindings.handler(
  objects.mapEntries(gridBindings.bindings, (actionName) => actionHandlers[actionName].action),
)

function suppressCopy(event: KeyboardEvent) {
  // Suppress the default keybindings of AgGrid, because we want to use our own handlers (and bindings),
  // and AgGrid API does not allow copy suppression.
  if (
    (event.code === 'KeyX' || event.code === 'KeyC' || event.code === 'KeyV') &&
    modKey(event) &&
    wrapper.value != null &&
    event.target != wrapper.value
  ) {
    event.stopPropagation()
    wrapper.value.dispatchEvent(new KeyboardEvent(event.type, event))
  }
}

function stopIfPrevented(event: Event) {
  // AG Grid dispatches its own `cellContextMenu` event *asynchronously*
  // (`LocalEventService.dispatchAsync`, queued behind a `setTimeout(…, 0)` because
  // `cellContextMenu` isn't in `ALWAYS_SYNC_GLOBAL_EVENTS` and `suppressAsyncEvents` is never set
  // in this repo). `onCellContextMenu` below — and its `preventDefault()` — therefore runs a
  // macrotask *after* this handler and after the browser already finished dispatching
  // `contextmenu`, so checking `event.defaultPrevented` here would always see `false` for cells.
  // Do the prevent/stop synchronously ourselves instead, whenever the right-click lands on a grid
  // cell: `.ag-cell` is the class AG Grid puts on every cell element (verified against
  // `ag-grid.css`, e.g. its `.ag-cell { ... }` rule) — `preventDefaultOnContextMenu: true` is not a
  // substitute, since under Community it's honored only for the body viewport background and
  // header cells, not for cells. This intentionally suppresses the native menu over every cell,
  // matching how the background/header already suppress theirs, even for a cell whose resolved
  // item list later turns out empty — consistent behavior across the whole grid body, rather than
  // a menu that sometimes appears and sometimes silently does nothing. Stopping propagation keeps
  // the right-click from reaching ancestors (e.g. `WidgetTableEditor`'s enclosing `GraphNode.vue`).
  //
  // Right-clicks that aren't over a cell (the header — handled by `TableHeader.vue`'s own
  // `@click.right` — or outside the grid body entirely) are left alone and continue to bubble.
  if (
    event instanceof MouseEvent &&
    event.target instanceof Element &&
    event.target.closest('.ag-cell')
  ) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.defaultPrevented) event.stopPropagation()
}

// === Context menu ===

const contextMenuState = ref<{
  point: { x: number; y: number }
  items: GridMenuItem[]
} | null>(null)

/**
 * Resolves the items for the cell context menu.
 *
 * Async menu callbacks are deliberately unsupported: the popup is positioned from a
 * synchronously-read mouse position and rendered in the same tick, and nothing in this codebase
 * returns a promise here. A promise is dropped rather than awaited, so the menu simply does not
 * open — preferable to opening it late, detached from the click that asked for it.
 */
function resolveColumnOrGridContextMenuItems(
  event: CellContextMenuEvent<TData>,
  domEvent: MouseEvent,
): (DefaultMenuItem | MenuItemDef)[] {
  // `event` became a required member of the params in AG Grid v36.
  const params: GetContextMenuItemsParams<TData> = {
    api: event.api,
    context: event.context,
    column: event.column ?? null,
    node: event.node ?? null,
    value: event.value,
    defaultItems: undefined,
    event: domEvent,
  }
  const resolve = (
    items: GetContextMenuItems<TData> | (DefaultMenuItem | MenuItemDef)[],
  ): (DefaultMenuItem | MenuItemDef)[] => {
    const resolved = typeof items === 'function' ? items(params) : items
    return resolved instanceof Promise ? [] : resolved
  }

  const menus: ColumnMenus | undefined = event.column?.getColDef()?.context
  if (menus?.contextMenuItems != null) return menus.contextMenuItems
  const gridItems = props.getContextMenuItems
  if (gridItems == null) return []
  return resolve(gridItems(params))
}

function onCellContextMenu(event: CellContextMenuEvent<TData>) {
  const domEvent = event.event
  if (!(domEvent instanceof MouseEvent)) return
  const rawItems = resolveColumnOrGridContextMenuItems(event, domEvent)
  if (!rawItems.length) return
  // No `domEvent.preventDefault()` here: it would run too late to matter (see `stopIfPrevented`'s
  // comment above, on the synchronous `@contextmenu` handler that now does this instead).
  openContextMenu({
    point: { x: domEvent.clientX, y: domEvent.clientY },
    // `resolveGridMenuItems`'s parameter type narrows each item's `action` signature to the
    // subset of `IMenuActionParams` it actually invokes it with (`{ node, api }`) — see
    // `gridPopupMenuItems.ts`'s internal `RawMenuItem` type. A real AG Grid `MenuItemDef`'s
    // `action` is typed to expect the full `IMenuActionParams`, which `exactOptionalPropertyTypes`
    // then flags as a structural mismatch even though every actual action here only reads `node`
    // and `api` (see `commonContextMenuActions`). The cast documents that the narrower call is
    // intentional and safe for every item this codebase produces.
    items: resolveGridMenuItems(rawItems as Parameters<typeof resolveGridMenuItems>[0], {
      api: event.api,
      column: event.column ?? null,
      node: event.node ?? null,
    }),
  })
}

/**
 * Every way of opening the menu goes through here, so that the scroll position it was opened at is
 * always recorded (see {@link onBodyScroll}).
 */
function openContextMenu(state: NonNullable<typeof contextMenuState.value>) {
  menuScrollPosition = bodyScrollPosition()
  contextMenuState.value = state
}

function closeContextMenu() {
  menuScrollPosition = undefined
  contextMenuState.value = null
}

/**
 * Where the grid body is scrolled to *right now*. AG Grid 36 scrolls both axes in one element, the
 * `.ag-grid-viewport` (`GridBodyCtrl.eGridViewport`), so its `scrollLeft` and `scrollTop` are read
 * directly. The grid API's `getVerticalPixelRange` is not equivalent: it returns a cached
 * `lastScrollTop` until the viewport's own `scroll` event invalidates it, so a position read right
 * after the right-click can be stale.
 */
function bodyScrollPosition() {
  const viewport = wrapper.value?.querySelector('.ag-grid-viewport')
  return viewport == null ? undefined : { left: viewport.scrollLeft, top: viewport.scrollTop }
}

/** Where the grid body was scrolled to when the open menu was opened. */
let menuScrollPosition: { left: number; top: number } | undefined

/**
 * Closes the menu when the user scrolls the grid. AG Grid raises `bodyScroll` asynchronously, like
 * `cellContextMenu`, so the scroll that the right-click itself causes (AG Grid focuses the cell and
 * brings it into view, as it does for the cell cut off at the table's edge) is reported *after* the
 * menu opened, a millisecond later. It has already happened, so the position is unchanged since the
 * menu opened: ignore it. (Closing on it made the menu flicker shut under the click that chose from
 * it, which failed the sorted-table spec on Linux CI.)
 */
function onBodyScroll() {
  const opened = menuScrollPosition
  const now = bodyScrollPosition()
  if (opened != null && now != null && now.left === opened.left && now.top === opened.top) return
  closeContextMenu()
}

// === Cell-range selection ===

// Both handlers are bound to the wrapper's native `mousedown`/`mouseover`, not to AG Grid's
// `cellMouseDown`/`cellMouseOver`: AG Grid dispatches those asynchronously (behind a
// `setTimeout(…, 0)`), so under load a key press queued behind the click — Shift+Click, then
// Ctrl+C — ran first and copied the stale range. The range itself now changes synchronously, in
// the input event; only the repaint stays deferred, see `repaintRange`.

/**
 * Repaint the range highlight after the current event has finished. `refreshCells({ force: true })`
 * re-renders every displayed cell; doing that *during* `mousedown` replaced the clicked element
 * before the browser's default action focused it, so the grid lost focus and a following Ctrl+C
 * went to the graph editor instead. Deferring it keeps the timing the async AG Grid events had.
 */
let repaintQueued = false
function repaintRange() {
  if (repaintQueued) return
  repaintQueued = true
  setTimeout(() => {
    repaintQueued = false
    const api = gridApi.value
    if (api != null && !api.isDestroyed()) api.refreshCells({ force: true })
  })
}

function onCellMouseDown(event: MouseEvent) {
  // Only the left/primary button starts or extends a range — right-click (context menu) and
  // middle-click must not collapse an existing selection.
  if (event.button !== 0) return
  const coord = cellCoordFromEvent(event)
  if (coord == null) return
  // Shift+Click extends the existing range from its anchor.
  const changed = event.shiftKey && communityRange.value != null ? extendTo(coord) : startAt(coord)
  if (changed) repaintRange()
}

function onCellMouseOver(event: MouseEvent) {
  if (!mouseButtonDown) return
  const coord = cellCoordFromEvent(event)
  // Only repaint when the range actually moved. `mouseover` fires continuously while dragging
  // within a single cell, and `refreshCells({ force: true })` re-renders every displayed cell —
  // doing that on each event replaced the cell DOM many times a second, so nothing in the grid
  // was ever stable mid-drag.
  if (coord != null && extendTo(coord)) repaintRange()
}

let mouseButtonDown = false
function onWrapperMouseDown() {
  mouseButtonDown = true
}
function onWrapperMouseUp() {
  mouseButtonDown = false
}

// Also listen on `window`, not just the wrapper's own `mouseup` — releasing the mouse button
// outside the grid (a normal thing to do mid-drag) would otherwise leave `mouseButtonDown` stuck
// `true`, so subsequent hovering (not dragging) keeps extending the range.
onMounted(() => {
  window.addEventListener('mouseup', onWrapperMouseUp)
})
onUnmounted(() => {
  window.removeEventListener('mouseup', onWrapperMouseUp)
})

function extendRangeByKeyboard(event: KeyboardEvent) {
  if (!event.shiftKey) return
  // Back off while a cell editor is active, matching AG Grid's own native Shift+Arrow handling —
  // otherwise this fights with text selection inside an active cell editor (e.g. Table Input).
  if ((gridApi.value?.getEditingCells().length ?? 0) > 0) return
  const delta =
    event.key === 'ArrowDown' ? { rowIndex: 1, colIndex: 0 }
    : event.key === 'ArrowUp' ? { rowIndex: -1, colIndex: 0 }
    : event.key === 'ArrowLeft' ? { rowIndex: 0, colIndex: -1 }
    : event.key === 'ArrowRight' ? { rowIndex: 0, colIndex: 1 }
    : undefined
  const focused = gridApi.value?.getFocusedCell()
  if (delta == null || focused == null) return
  const columnIds = gridApi.value?.getAllDisplayedColumns().map((c) => c.getColId()) ?? []
  const current = communityRange.value ?? {
    anchor: { rowIndex: focused.rowIndex, colId: focused.column.getColId() },
    focus: { rowIndex: focused.rowIndex, colId: focused.column.getColId() },
  }
  // Use the tracked range's own focus column, not `focused.column` — AG Grid's native Shift+Arrow
  // navigation has already moved the DOM focus by the time this handler runs, so reading it here
  // would double-apply `delta.colIndex`.
  const currentColIndex = columnIds.indexOf(current.focus.colId)
  const nextColId = columnIds[currentColIndex + delta.colIndex] ?? current.focus.colId
  if (communityRange.value == null) startAt(current.anchor)
  const maxRowIndex = (gridApi.value?.getDisplayedRowCount() ?? 1) - 1
  const moved = extendTo({
    rowIndex: Math.min(maxRowIndex, Math.max(0, current.focus.rowIndex + delta.rowIndex)),
    colId: nextColId,
  })
  if (moved) gridApi.value?.refreshCells({ force: true })
  event.preventDefault()
}

// === Wrapping and Hosting Vue Components ===

const vueHost = new VueHostInstance()

const mappedComponents = computed(() => {
  if (!props.components) return
  const retval: Record<string, new () => IHeaderComp | ICellEditorComp> = {}
  for (const [key, comp] of Object.entries(props.components)) {
    class ComponentWrapper implements IHeaderComp {
      private readonly container: HTMLElement = document.createElement('div')
      private handle: VueComponentHandle | undefined

      init(params: IHeaderParams) {
        this.handle = vueHost.register(h(comp, params), this.container, params.column.getColId())
      }

      getGui() {
        return this.container
      }

      refresh(params: IHeaderParams) {
        this.handle?.update(h(comp, params), this.container)
        return true
      }

      destroy() {
        this.handle?.unregister()
      }
    }
    retval[key] = ComponentWrapper
  }
  return retval
})
const DEFAULT_ROW_HEIGHT = 22
function getRowHeight(params: RowHeightParams): number {
  if (props.textFormatOption === 'off') {
    return DEFAULT_ROW_HEIGHT
  }
  const rowData = Object.values(params.data)
  const textValues = rowData.filter((r): r is string => typeof r === 'string')
  if (!textValues.length) {
    return DEFAULT_ROW_HEIGHT
  }
  const returnCharsCount = iter.map(textValues, (text) =>
    iter.count(text.matchAll(LINE_BOUNDARIES)),
  )
  const maxReturnCharsCount = iter.reduce(returnCharsCount, Math.max, 0)
  return (maxReturnCharsCount + 1) * DEFAULT_ROW_HEIGHT
}

/** Drops the keys whose value is `undefined`, rather than passing them through as explicit ones. */
function definedOnly<T extends object>(options: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>
  }
}

/**
 * The grid options that are only present in some configurations.
 *
 * Omitting a key is not the same as passing `undefined` under `exactOptionalPropertyTypes`, and
 * AG Grid's own prop types now actually apply to these bindings — the vendored wrapper typed
 * every prop as `any`, so a `:prop="cond ? value : undefined"` binding went unchecked. Passing
 * them as one object keeps that distinction in one place instead of at each binding.
 */
const conditionalGridOptions = computed(() => ({
  ...definedOnly({
    singleClickEdit: props.singleClickEdit,
    stopEditingWhenCellsLoseFocus: props.stopEditingWhenCellsLoseFocus,
    suppressDragLeaveHidesColumns: props.suppressDragLeaveHidesColumns,
    suppressMoveWhenColumnDragging: props.suppressMoveWhenColumnDragging,
    processDataFromClipboard: props.processDataFromClipboard,
    components: mappedComponents.value,
    datasource: infiniteDatasourceValue.value,
    initialState: initialState.value,
  }),
  ...(rowModelType.value === 'clientSide' ? { getRowHeight } : { cacheBlockSize: 1000 }),
}))

// AG Grid's own Vue wrapper, rather than a vendored copy of it. The two things we used to
// vendor it for are now first-class: every grid option is a typed prop, and `modules` registers
// the module bundle (see `./AgGridTableView/agGridModules`).
const { AgGridVue } = await import('ag-grid-vue3')
const { agGridModules } = await import('./AgGridTableView/agGridModules')

const customLocale = {
  ...AG_GRID_LOCALE_EN,
  // Add any customizations to the locale here
  loadingError: 'Error fetching data - close and reopen visualization to retry',
}
</script>

<template>
  <div
    ref="wrapper"
    class="agGridTableViewWrapper"
    @keydown="(handler($event) || stopIfPrevented($event), extendRangeByKeyboard($event))"
    @keydown.capture="suppressCopy"
    @keydown.space.stop
    @mousedown.capture="onWrapperMouseDown"
    @mouseup.capture="onWrapperMouseUp"
    @mousedown="onCellMouseDown"
    @mouseover="onCellMouseOver"
  >
    <!-- The `cacheBlockSize` value of `1000` below must stay in sync with the backend's
         `max_rows` in `get_rows_for_table`
         (distribution/lib/Standard/Table/0.0.0-dev/src/Internal/In_Memory_Viz_Source.enso) and
         `server_page_rows`
         (distribution/lib/Standard/Visualization/0.0.0-dev/src/Internal/View_Json.enso) —
         nothing currently links them, so a one-sided change would silently break paging. -->
    <AgGridVue
      v-bind="{ ...$attrs, ...conditionalGridOptions }"
      ref="grid"
      :key="gridKey"
      class="ag-theme-alpine agGridTableView"
      :modules="agGridModules"
      :theme="'legacy'"
      :localeText="customLocale"
      :headerHeight="26"
      :rowModelType="rowModelType"
      :rowData="rowModelType === 'clientSide' ? rowData : null"
      :columnDefs="columnDefs"
      :suppressScrollOnNewData="keepScrollOnNewData"
      :defaultColDef="effectiveDefaultColDef"
      :copyHeadersToClipboard="true"
      :processCellForClipboard="processCellForClipboard"
      :sendToClipboard="sendToClipboard"
      :suppressFieldDotNotation="true"
      :popupParent="popupParent"
      @gridReady="onGridReady"
      @gridPreDestroyed="onGridPreDestroyed"
      @firstDataRendered="updateColumnWidths"
      @rowDataUpdated="(updateColumnWidths($event), emit('rowDataUpdated', $event))"
      @columnResized="lockColumnSize"
      @cellEditingStarted="emit('cellEditingStarted', $event)"
      @cellEditingStopped="emit('cellEditingStopped', $event)"
      @rowEditingStarted="emit('rowEditingStarted', $event)"
      @rowEditingStopped="emit('rowEditingStopped', $event)"
      @sortChanged="(clear(), emit('sortOrFilterUpdated', $event))"
      @filterChanged="(clear(), emit('sortOrFilterUpdated', $event))"
      @columnVisible="emit('columnVisibleChanged', $event)"
      @columnMoved="emit('columnMoved', $event)"
      @contextmenu="stopIfPrevented"
      @cellContextMenu="onCellContextMenu"
      @bodyScroll="onBodyScroll"
      @bodyScrollEnd="emit('bodyScrollEnd', $event)"
    />
    <VueComponentHost :host="vueHost" />
    <GridPopupMenu
      v-if="contextMenuState"
      :items="contextMenuState.items"
      :point="contextMenuState.point"
      @close="closeContextMenu"
    />
  </div>
</template>

<style src="ag-grid-community/styles/ag-grid.css" />
<style src="ag-grid-community/styles/ag-theme-alpine.css" />
<style src="@/components/shared/AgGridTableView/tableViewStyle.css" />

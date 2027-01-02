import type { ToValue } from '$/utils/reactivity'
import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import type { ToolbarItem } from '@/components/visualizations/toolbar'
import { Ast } from '@/util/ast'
import { Pattern } from '@/util/ast/match'
import { computed, type ComputedRef, type Ref, toValue } from 'vue'
import type { Expression, MutableExpression } from 'ydoc-shared/ast'
import type { TextFormatOptions } from '../TableVisualization.vue'
import {
  actionPattern,
  type ActionValues,
  chainPattern,
  type ChainStep,
  findAction,
  type VizAction,
} from '../vizActions'
import {
  actionMap,
  type FilterAction,
  type FilterType,
  type FilterValue,
  type FilterValueRange,
  getFilterValue,
  type GridFilterModel,
} from './tableVizFilterUtils'

type SortDirection = 'asc' | 'desc'
export type SortModel = {
  columnName: string
  sortDirection: SortDirection
  sortIndex: number
}

export interface SortFilterNodesButtonOptions {
  filterModel: ToValue<GridFilterModel[]>
  sortModel: ToValue<SortModel[]>
  actions: ToValue<readonly VizAction[]>
  createNodes: (...options: NodeCreationOptions[]) => void
  getColumnValueToEnso: (
    columnName: string,
  ) => (columnValue: string, module: Ast.MutableModule) => Ast.Owned<Ast.MutableAst>
}

export interface FormatMenuOptions {
  textFormatterSelected: Ref<TextFormatOptions>
}

export interface ColumnNodeButton {
  actions: ToValue<readonly VizAction[]>
  createNodes: (...options: NodeCreationOptions[]) => void
  hiddenColumns: ToValue<string[]>
  vizColumnOrder: ToValue<string[] | null>
}

interface NewNodeOptions extends SortFilterNodesButtonOptions, ColumnNodeButton {
  tableFilteredOrSorted: ToValue<boolean>
}

export interface RefreshButtonOptions {
  refreshGrid: () => void
  tableFilteredOrSorted: ToValue<boolean>
}

export interface Options extends NewNodeOptions, FormatMenuOptions, RefreshButtonOptions {}

/** The actions the toolbar's "create components" button understands. */
export const TABLE_TOOLBAR_ACTIONS = [
  'sort',
  'filter',
  'remove_columns',
  'reorder_columns',
] as const

/**
 * The toolbar's "create components" button: it makes a node of the grid's filters, one of its
 * sort, and one each of the hidden and the reordered columns, each from the action Enso offers for
 * it (an action the value does not offer makes no node). The button is there when the value offers
 * any of {@link TABLE_TOOLBAR_ACTIONS}, and `undefined` otherwise.
 */
function useSortFilterNodesButton({
  filterModel,
  sortModel,
  tableFilteredOrSorted,
  actions,
  createNodes,
  getColumnValueToEnso,
  hiddenColumns,
  vizColumnOrder,
}: NewNodeOptions): ComputedRef<ToolbarItem | undefined> {
  const sortSpecPattern = Pattern.parseExpression('(..Name __ __ )')!
  const conditionPattern = Pattern.parseExpression('(__ __)')!
  const betweenPattern = Pattern.parseExpression('(..Between __ __)')!

  const sortDirection = { asc: '..Ascending', desc: '..Descending' }

  /** The condition of one grid filter, as the filter action's `{{condition}}`: `(..Equal 3)`. */
  function conditionBuilder(
    columnName: string,
    filterType: FilterType,
    filterAction: FilterAction | undefined,
    value?: FilterValue,
  ) {
    const valueFormatter = getColumnValueToEnso(columnName)
    return (module: Ast.MutableModule): Ast.Owned<Ast.MutableExpression> => {
      if (filterAction === 'blank' || filterAction === 'notBlank') {
        return Ast.parseExpression(actionMap[filterAction], module)!
      }
      if (filterType === 'set') {
        // A Boolean column's values are JSON Booleans (#778); the formatters read their text.
        const items = Array.isArray(value) ? value.map(String) : []
        if (items.length === 1) {
          return conditionPattern.instantiateCopied([
            Ast.parseExpression('..Equal')!,
            valueFormatter(items[0]!, module) as Expression | MutableExpression,
          ])
        }
        return conditionPattern.instantiateCopied([
          Ast.parseExpression('..Is_In')!,
          Ast.Vector.build(
            items,
            (element, tempModule) => valueFormatter(element, tempModule),
            module,
          ),
        ])
      }
      if (filterType === 'number' && filterAction === 'inRange' && typeof value === 'object') {
        const { fromValue, toValue } = value as FilterValueRange
        return betweenPattern.instantiateCopied([
          valueFormatter(fromValue, module) as Expression | MutableExpression,
          valueFormatter(toValue, module) as Expression | MutableExpression,
        ])
      }
      return conditionPattern.instantiateCopied([
        Ast.parseExpression(actionMap[filterAction!])!,
        valueFormatter(value as string, module) as Expression | MutableExpression,
      ])
    }
  }

  /**
   * One chain of everything the grid has applied, a call for each: its filters, the removal of
   * the columns it hides, its sort and the columns' order. The columns go first, so that there is
   * less to sort; but when the sort reads one of them, the removal (all of it, as one call) comes
   * after the sort. (The graph makes a component of each call.)
   */
  function createNewNodes() {
    const offered = toValue(actions)
    const steps: ChainStep[] = []
    const others: Pattern[] = []
    /** Add a call of `action` to the chain, unless the action starts a node of its own. */
    const add = (action: VizAction, values: ActionValues) => {
      if (action.kind === 'chain') steps.push({ template: action.template, values })
      else {
        const pattern = actionPattern(action, values)
        if (pattern) others.push(pattern)
      }
    }

    const filterAction = findAction(offered, 'filter')
    if (filterAction) {
      for (const filter of toValue(filterModel)) {
        add(filterAction, {
          column: filter.columnName,
          condition: conditionBuilder(
            filter.columnName,
            filter.filterType,
            filter.filterAction,
            getFilterValue(filter),
          ),
        })
      }
    }
    const filtered = steps.length > 0

    const sortAction = findAction(offered, 'sort')
    const sorts =
      sortAction ?
        toValue(sortModel)
          .filter((s) => s?.columnName)
          .sort((a, b) => a.sortIndex - b.sortIndex)
      : []
    const removeAction = findAction(offered, 'remove_columns')
    const removed = removeAction ? toValue(hiddenColumns) : []

    const addSort = () => {
      if (!sortAction || sorts.length === 0) return
      const columns = sorts.map(
        (sort) => (module: Ast.MutableModule) =>
          sortSpecPattern.instantiateCopied(
            [
              Ast.TextLiteral.new(sort.columnName),
              Ast.parseExpression(sortDirection[sort.sortDirection as SortDirection])!,
            ],
            module,
          ),
      )
      add(sortAction, { columns })
    }
    const addRemoval = () => {
      if (removeAction && removed.length) add(removeAction, { columns: removed })
    }
    const sortReadsRemoved = sorts.some((sort) => removed.includes(sort.columnName))
    for (const step of sortReadsRemoved ? [addSort, addRemoval] : [addRemoval, addSort]) step()

    const reorderAction = findAction(offered, 'reorder_columns')
    // Without the columns removed before it: naming one that is gone is a warning.
    const columnOrder = toValue(vizColumnOrder)?.filter((column) => !removed.includes(column))
    if (reorderAction && columnOrder?.length) add(reorderAction, { columns: columnOrder })

    const chain = chainPattern(steps, { firstSpaced: filtered })
    createNodes(
      ...[...(chain ? [chain] : []), ...others].map(
        (content) => ({ content, commit: true }) satisfies NodeCreationOptions,
      ),
    )
  }

  const createNodesButton: ToolbarItem = {
    icon: 'add_to_graph_editor',
    title: "Create new component(s) with the current grid's state applied to the workflow",
    disabled: computed(() => !toValue(tableFilteredOrSorted)),
    onClick: createNewNodes,
  }

  return computed(() =>
    TABLE_TOOLBAR_ACTIONS.some((id) => findAction(toValue(actions), id)) ? createNodesButton : (
      undefined
    ),
  )
}

function createFormatMenu({ textFormatterSelected }: FormatMenuOptions): ToolbarItem {
  return {
    selected: textFormatterSelected,
    title: 'Text Display Options',
    options: {
      full: {
        icon: 'paragraph',
        iconStyle: {
          stroke: 'black',
          color: 'black',
        },
        title:
          'Text displayed in monospace font and all whitespace characters displayed as symbols',
        label: 'Full whitespace rendering',
      },
      partial: {
        icon: 'paragraph',
        iconStyle: {
          stroke: '#525252',
          color: '#525252',
        },
        title: 'Text displayed in monospace font, only multiple spaces displayed with "\xB7"',
        label: 'Partial whitespace rendering',
      },
      off: {
        icon: 'not_paragraph',
        title: 'No formatting applied to text',
        label: 'No whitespace rendering',
      },
    },
  }
}

function createRefreshMenu({
  refreshGrid,
  tableFilteredOrSorted,
}: RefreshButtonOptions): ToolbarItem {
  return {
    title: 'Reset any sort, filter or column changes made to the table',
    icon: 'undo',
    disabled: computed(() => !toValue(tableFilteredOrSorted)),
    onClick: refreshGrid,
  }
}

/** TODO: Add docs */
export function useTableVizToolbar(options: Options): ComputedRef<ToolbarItem[]> {
  const createNodesButton = useSortFilterNodesButton(options)
  const formatMenu = createFormatMenu(options)
  const refreshButton = createRefreshMenu(options)
  return computed(() => [
    formatMenu,
    ...(createNodesButton.value ? [createNodesButton.value] : []),
    refreshButton,
  ])
}

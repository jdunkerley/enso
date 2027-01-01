import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import { Ast } from '@/util/ast'
import { describe, expect, test } from 'vitest'
import { ref } from 'vue'
import { columnValueToEnso } from '../TableVisualization/columnValueToEnso'
import type { GridFilterModel } from '../TableVisualization/tableVizFilterUtils'
import {
  TABLE_TOOLBAR_ACTIONS,
  useTableVizToolbar,
  type SortModel,
} from '../TableVisualization/tableVizToolbar'
import { isActionButton } from '../toolbar'
import type { VizAction } from '../vizActions'

// The toolbar's node text is pinned by `vizNodeTextSnapshot.test.ts` (once 3.2.7 rewires it); these
// cases check that the toolbar follows the actions the value offers, with the text of a few of them.

const chain = (id: string, template: string): VizAction => ({
  id,
  label: id,
  icon: '',
  kind: 'chain',
  template,
})

/** The table actions, as the table goldens send them. */
const TABLE_ACTIONS: VizAction[] = [
  chain('sort', 'sort {{columns*}}'),
  chain('filter', 'filter {{@column}} {{condition}}'),
  chain('remove_columns', 'remove_columns {{@columns*}}'),
  chain('reorder_columns', 'reorder_columns {{@columns*}}'),
]

const COLUMN_TYPES = new Map([
  ['a', 'Integer'],
  ['b', 'Char'],
  ['d', 'Date'],
  ['flag', 'Boolean'],
])

interface State {
  sorts?: SortModel[]
  filters?: GridFilterModel[]
  hidden?: string[]
  order?: string[] | null
}

/** The nodes the "create components" button makes, `undefined` when the toolbar has no button. */
function created(actions: VizAction[], state: State): string[] | undefined {
  const nodes: string[] = []
  const toolbar = useTableVizToolbar({
    textFormatterSelected: ref('partial'),
    filterModel: state.filters ?? [],
    sortModel: state.sorts ?? [],
    tableFilteredOrSorted: true,
    actions,
    createNodes: (...options: NodeCreationOptions[]) => {
      for (const option of options) {
        expect(option.content).toBeDefined()
        nodes.push(option.content!.instantiateCopied([Ast.parseExpression('operator1')!]).code())
      }
    },
    getColumnValueToEnso: columnValueToEnso(COLUMN_TYPES),
    hiddenColumns: state.hidden ?? [],
    vizColumnOrder: state.order ?? null,
    refreshGrid: () => {},
  })
  const button = toolbar.value.find(
    (item) => isActionButton(item) && item.icon === 'add_to_graph_editor',
  )
  if (button == null || !isActionButton(button)) return undefined
  button.onClick()
  return nodes
}

const filter = (f: Partial<GridFilterModel> & Pick<GridFilterModel, 'columnName' | 'filterType'>) =>
  f as GridFilterModel

const EVERYTHING: State = {
  sorts: [{ columnName: 'a', sortDirection: 'desc', sortIndex: 0 }],
  filters: [
    filter({ columnName: 'a', filterType: 'number', filterAction: 'lessThan', filter: '10' }),
    filter({ columnName: 'b', filterType: 'set', values: ['x', 'y'] }),
  ],
  hidden: ['d'],
  order: ['b', 'a'],
}

describe('The table toolbar, from the value actions', () => {
  test('the actions are the four the button understands', () => {
    expect(TABLE_TOOLBAR_ACTIONS).toEqual(['sort', 'filter', 'remove_columns', 'reorder_columns'])
  })

  const FILTERS = "filter 'a' (..Less 10) . filter 'b' (..Is_In ['x', 'y'])"
  const SORT = "sort [(..Name 'a' ..Descending )]"
  const REMOVE = "remove_columns ['d']"
  const REORDER = "reorder_columns ['b', 'a']"

  test('it makes one chain: the filters, then remove, sort and reorder', () => {
    expect(created(TABLE_ACTIONS, EVERYTHING)).toEqual([
      `operator1 . ${FILTERS} . ${REMOVE} . ${SORT} . ${REORDER}`,
    ])
  })

  test('the removal comes after a sort that reads a removed column, and stays one call', () => {
    const state: State = {
      sorts: [{ columnName: 'd', sortDirection: 'asc', sortIndex: 0 }],
      hidden: ['c', 'd'],
    }
    expect(created(TABLE_ACTIONS, state)).toEqual([
      "operator1.sort [(..Name 'd' ..Ascending )] . remove_columns ['c', 'd']",
    ])
  })

  test('the columns it removes are left out of the order', () => {
    expect(created(TABLE_ACTIONS, { hidden: ['d'], order: ['d', 'b', 'a'] })).toEqual([
      `operator1.${REMOVE} . ${REORDER}`,
    ])
  })

  test('there is no button when the value offers none of them', () => {
    expect(created([], EVERYTHING)).toBeUndefined()
    expect(created([chain('open_row', 'get_row {{#index}}')], EVERYTHING)).toBeUndefined()
  })

  test('an action the value does not offer makes no step', () => {
    const without = (missing: string) =>
      created(
        TABLE_ACTIONS.filter((action) => action.id !== missing),
        EVERYTHING,
      )
    expect(without('filter')).toEqual([`operator1.${REMOVE} . ${SORT} . ${REORDER}`])
    expect(without('sort')).toEqual([`operator1 . ${FILTERS} . ${REMOVE} . ${REORDER}`])
    // Nothing is removed, so the order names every column.
    expect(without('remove_columns')).toEqual([`operator1 . ${FILTERS} . ${SORT} . ${REORDER}`])
    expect(without('reorder_columns')).toEqual([`operator1 . ${FILTERS} . ${REMOVE} . ${SORT}`])
  })

  test('nothing to apply makes no node', () => {
    expect(created(TABLE_ACTIONS, {})).toEqual([])
  })

  test('a filter the builder cannot write makes no node, and does not throw', () => {
    // A date range has no condition the Date column's value formatter can write.
    const nodes = created(TABLE_ACTIONS, {
      filters: [
        filter({
          columnName: 'd',
          filterType: 'date',
          filterAction: 'inRange',
          dateFrom: '2024-01-02 00:00:00',
          dateTo: '2024-02-03 00:00:00',
        }),
      ],
    })
    expect(nodes).toEqual([])
  })
})

describe('The table toolbar, from a Boolean column set filter', () => {
  // The engine lists a Boolean column's values as JSON Booleans (#778): `false` is not `'false'`.
  test.each([
    [[true], "operator1 . filter 'flag' (..Equal True)"],
    [[false], "operator1 . filter 'flag' (..Equal False)"],
    [[true, false], "operator1 . filter 'flag' (..Is_In [True, False])"],
  ])('picking %j', (values, node) => {
    const filters = [filter({ columnName: 'flag', filterType: 'set', values })]
    expect(created(TABLE_ACTIONS, { filters })).toEqual([node])
  })
})

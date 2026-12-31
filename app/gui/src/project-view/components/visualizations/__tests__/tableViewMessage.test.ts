// The messages below are the engine's table view format, whose field names are snake_case
// (`row_count`, `number_format`, …); renaming them would stop them being that format.
/* eslint-disable camelcase */
import * as frameExecute from '@/components/GraphEditor/GraphVisualization/frameExecute'
import { Ast } from '@/util/ast'
import type { CellDoubleClickedEvent } from 'ag-grid-community'
import { describe, expect, test } from 'vitest'
import {
  buildTableView,
  distinctValuesFromResponse,
  pageFailureMessage,
  rowsFromPage,
  tableViewFlags,
  viewLink,
  type TableViewContext,
} from '../TableVisualization/tableView'

function context(created: string[] = []): TableViewContext {
  return {
    isSSRM: false,
    getFilterValues: async () => {},
    createNode: (pattern) =>
      created.push(pattern.instantiateCopied([Ast.parseExpression('operator1')!]).code()),
  }
}

describe('The table view message', () => {
  test('an error shows in one Error cell', () => {
    const view = buildTableView(
      { kind: 'error', error: 'Error querying the database:\nboom' },
      context(),
    )
    expect(view.columnDefs.map((col) => col.field)).toEqual(['Error'])
    expect(view.rowData).toEqual([{ Error: 'Error querying the database:\nboom' }])
  })

  test('a message that fails the schema shows why', () => {
    const view = buildTableView({ kind: 'grid', columns: 'x', data: [] }, context())
    expect(view.columnDefs.map((col) => col.field)).toEqual(['Error'])
    expect(view.rowData?.[0]?.Error).toMatch(/^Invalid table visualization data: columns: /)
  })

  test('an object of another visualisation shows an empty grid', () => {
    const view = buildTableView({ a: 1 }, context())
    expect(view.columnDefs).toEqual([])
    expect(view.rowData).toEqual([])
  })

  test('a value that is not an object shows as one value', () => {
    expect(buildTableView(42, context()).rowData).toEqual([{ Value: 42 }])
  })

  test('a grid without columns shows an empty grid', () => {
    const view = buildTableView(
      { kind: 'grid', row_count: 2, columns: [], data: [[], []] },
      context(),
    )
    expect(view.columnDefs).toEqual([])
    expect(view.rowData).toEqual([])
    expect(view.rowCount).toBe(2)
    expect(
      tableViewFlags({ kind: 'grid', row_count: 2, columns: [], data: [] }).columnNames,
    ).toEqual([])
  })

  test('a missing cell is empty, unlike Nothing', () => {
    const view = buildTableView(
      {
        kind: 'grid',
        row_count: 2,
        columns: [{ name: '0' }, { name: '1' }],
        index: { action: 'at {{#index}}' },
        data: [
          [1, null],
          [2, { _missing_: true }],
        ],
      },
      context(),
    )
    expect(view.rowData?.[1]).toEqual({ '#': 1, '0': null })
    expect('1' in view.rowData![1]! && view.rowData![1]!['1'] === undefined).toBe(true)
  })

  test('{{#index}} is the row number', () => {
    const created: string[] = []
    const view = buildTableView(
      {
        kind: 'grid',
        row_count: 1,
        columns: [{ name: 'index' }],
        index: { action: 'get_row {{#index}}' },
        data: [['x']],
      },
      context(created),
    )
    view.columnDefs[0]!.onCellDoubleClicked!({
      data: view.rowData![0],
    } as CellDoubleClickedEvent)
    expect(created[0]).toMatch(/\.get_row 0$/)
  })

  test('a server view gives the rows sent with it apart from the grid’s own', () => {
    const message = {
      kind: 'grid',
      row_count: 5000,
      columns: [{ name: 'Value', number_format: false }],
      index: { action: 'at {{#index}}' },
      data: [[7, 5]],
      version_hash: 'v',
      server: true,
    }
    const view = buildTableView(message, { ...context(), isSSRM: true })
    expect(view.rowData).toBeUndefined()
    expect(view.firstRows).toEqual([
      { '#': 0, Value: 7 },
      { '#': 1, Value: 5 },
    ])
    expect(view.rowCount).toBe(5000)
    expect(buildTableView({ ...message, data: null }, context()).firstRows).toBeUndefined()
    const whole = buildTableView({ ...message, server: undefined, row_count: 2 }, context())
    expect(whole.isTruncated).toBe(false)
    expect(whole.firstRows).toBeUndefined()
    expect(whole.rowData).toHaveLength(2)
  })

  test('where the server cannot be asked, the rows sent are shown, and cannot be sorted', () => {
    const message = {
      kind: 'grid',
      row_count: 3,
      columns: [{ name: 'Value', number_format: false }],
      index: { action: 'at {{#index}}' },
      data: [[7, 5]],
      version_hash: 'v',
      server: true,
    }
    expect(tableViewFlags(message)).toMatchObject({ isSSRM: true, hasRows: true })
    const view = buildTableView(message, context())
    expect(view.rowData).toHaveLength(2)
    expect(view.firstRows).toBeUndefined()
    expect(view.isTruncated).toBe(true)
    expect(view.columnDefs.map((column) => column.sortable)).toEqual([false, false])
    // A limit that covers the list.
    const whole = buildTableView({ ...message, data: [[7, 5, 6]] }, context())
    expect(whole.isTruncated).toBe(false)
    expect(whole.columnDefs[1]?.sortable).not.toBe(false)
  })

  test('a server page numbers its rows from its index', () => {
    const view = buildTableView(
      {
        kind: 'grid',
        row_count: 5000,
        columns: [{ name: 'x' }],
        index: { action: 'get_row {{#index}}' },
        data: null,
        server: true,
      },
      context(),
    )
    expect(view.rowData).toBeUndefined()
    const page = rowsFromPage(view.columnDefs, {
      row_count: 2,
      index: [7, 3],
      data: [['a', 'b']],
    })
    expect(page).toEqual({
      rows: [
        { '#': 7, x: 'a' },
        { '#': 3, x: 'b' },
      ],
      rowCount: 2,
    })
  })

  test('a server page of a view without row numbers (a dictionary) has only its cells', () => {
    const view = buildTableView(
      {
        kind: 'grid',
        row_count: 5000,
        columns: [{ name: 'key', link: { action: 'at {{#key}}' } }, { name: 'value' }],
        data: [['a'], [1]],
        version_hash: 'v',
        server: true,
      },
      { ...context(), isSSRM: true },
    )
    expect(view.firstRows).toEqual([{ key: 'a', value: 1 }])
    // The keys are links, and filtered as text; the values have no type to filter by.
    expect(view.columnDefs.map((column) => column.filter)).toEqual(['agTextColumnFilter', null])
    expect(view.columnDefs[0]?.filterParams.filterOptions).toContain('contains')
    const page = {
      row_count: 5000,
      index: [7, 3],
      data: [
        ['x', 'y'],
        [2, 3],
      ],
      version_hash: 'v',
    }
    expect(rowsFromPage(view.columnDefs, page)).toEqual({
      rows: [
        { key: 'x', value: 2 },
        { key: 'y', value: 3 },
      ],
      rowCount: 5000,
      versionHash: 'v',
    })
  })

  test('distinct values pass through, null included', () => {
    expect(distinctValuesFromResponse({ values: ['a', 'b'] })).toEqual(['a', 'b'])
    expect(distinctValuesFromResponse({ values: null })).toBeNull()
  })

  test('the flags come from the grid', () => {
    const flags = tableViewFlags({
      kind: 'grid',
      row_count: 3,
      columns: [
        {
          name: 'x',
          value_type: { constructor: 'Integer', display_text: 'Integer' },
        },
      ],
      data: [[1, 2, 3]],
      version_hash: 'v',
      options: { status_bar: true },
    })
    expect(flags).toEqual({
      allRowCount: 3,
      versionHash: 'v',
      isSSRM: false,
      hasRows: true,
      bottomStatusBarRequested: true,
      columnNames: ['x'],
      columnTypes: new Map([['x', 'Integer']]),
    })
  })
})

describe('The view link', () => {
  const column = (name: string, link?: { action: string; label?: string }) => ({
    name,
    ...(link ? { link } : {}),
  })

  test('the row-number column’s link comes first', () => {
    expect(
      viewLink({
        kind: 'grid',
        columns: [column('a', { action: 'at {{@a}}' })],
        index: { action: 'get_row {{#index}}', label: 'row' },
        data: [[1]],
      }),
    ).toEqual({ action: 'get_row {{#index}}', label: 'row' })
  })

  test('else the first column with a link', () => {
    expect(
      viewLink({
        kind: 'grid',
        columns: [
          column('a'),
          column('b', { action: 'query {{@b}}', label: 'table' }),
          column('c', { action: 'other {{@c}}' }),
        ],
        data: [[1], [2], [3]],
      }),
    ).toEqual({ action: 'query {{@b}}', label: 'table' })
  })

  test('none when the grid has no link, or is not a grid', () => {
    expect(viewLink({ kind: 'grid', columns: [column('a')], data: [[1]] })).toBeUndefined()
    expect(viewLink({ kind: 'error', error: 'boom' })).toBeUndefined()
    expect(viewLink(42)).toBeUndefined()
    expect(viewLink({ other: 'visualisation' })).toBeUndefined()
  })
})

describe('A page of rows that could not be fetched', () => {
  test('says why, so that a table with rows is not taken for an empty one', () => {
    const { unavailableInFrame, NOT_IN_FRAME_MESSAGE } = frameExecute
    const refused = unavailableInFrame(true)
    expect(refused?.ok).toBe(false)
    if (refused?.ok !== false) return
    expect(pageFailureMessage(refused.error)).toContain(NOT_IN_FRAME_MESSAGE)
    expect(pageFailureMessage({ payload: new Error('boom') })).toContain('boom')
  })
})

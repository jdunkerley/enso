/**
 * @file The pages of rows that AG Grid's Infinite Row Model asks for, and those that failed.
 *
 * AG Grid never asks again for a block that failed: its rows stay blank. Its parameters are kept
 * here, and `retryInView` asks for it again. The callbacks of a failed block still work, also more
 * than once, as long as the grid has not started over (another order, filter or datasource).
 */
import type { IDatasource, IGetRowsParams } from 'ag-grid-community'
import type { Ref } from 'vue'

export type PageResult =
  | { ok: true; rows: Record<string, any>[]; rowCount: number }
  /** `reason`: what to tell the user, when there is something to tell. */
  | { ok: false; reason?: string | undefined }

interface RowPagesOptions {
  /** The rows asked for, when no request is needed for them. */
  known: (params: IGetRowsParams) => PageResult | undefined
  load: (params: IGetRowsParams) => Promise<PageResult>
  /** Why a page failed; empty again when each page that failed has come. */
  failure: Ref<string | undefined>
  /** The number of rows of the table. */
  rowCount: () => number
}

export interface RowPages extends IDatasource {
  /** Asks again for the pages that failed and have a row from `first` to `last`. */
  retryInView: (first: number, last: number) => Promise<void>
}

/** The datasource of one version of a table. */
export function createRowPages({ known, load, failure, rowCount }: RowPagesOptions): RowPages {
  const failed = new Map<number, IGetRowsParams>()
  // The same object for all the blocks of one order and filter.
  let sortModel: IGetRowsParams['sortModel'] | undefined

  async function getRows(params: IGetRowsParams) {
    if (params.sortModel !== sortModel) {
      sortModel = params.sortModel
      failed.clear()
      failure.value = undefined
    }
    const result = known(params) ?? (await load(params))
    if (params.sortModel !== sortModel) return
    if (result.ok) {
      failed.delete(params.startRow)
      if (failed.size === 0) failure.value = undefined
      params.successCallback(result.rows, result.rowCount)
    } else {
      failed.set(params.startRow, params)
      if (result.reason != null) failure.value = result.reason
      params.failCallback()
      // Before its first page the grid has one row, and nothing to scroll.
      if (!params.api.isLastRowIndexKnown()) params.api.setRowCount(rowCount(), true)
    }
  }

  async function retryInView(first: number, last: number) {
    const inView = [...failed.values()].filter(
      ({ startRow, endRow }) => startRow <= last && endRow > first,
    )
    // Not asked for twice while the answer is awaited.
    for (const { startRow } of inView) failed.delete(startRow)
    await Promise.all(inView.map(getRows))
  }

  return { getRows, retryInView }
}

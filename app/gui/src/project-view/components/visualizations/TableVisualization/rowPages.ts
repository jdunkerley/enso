/**
 * @file The pages of rows that AG Grid's Infinite Row Model asks for, and those that failed.
 *
 * AG Grid never asks again for a block that failed: its rows stay blank. Its parameters are kept
 * here, and `retryInView` asks for it again. The callbacks of a failed block still work, also more
 * than once, as long as the grid has not started over (another order, filter or datasource).
 *
 * The engine is asked for one thing at a time: it keeps one request for each node, so of two made
 * at once the first is never answered. A page of an order that is no longer shown is not waited
 * for, as the next request takes its place.
 */
import type { IDatasource, IGetRowsParams } from 'ag-grid-community'
import type { Ref } from 'vue'

export type PageResult =
  | {
      ok: true
      rows: Record<string, any>[]
      rowCount: number
      /** Whether the rows are of another value than the view: the node has run again. */
      isOfAnotherValue?: boolean
    }
  /** `reason`: what to tell the user, when there is something to tell. */
  | { ok: false; reason?: string | undefined }

/**
 * How long to wait for the view of a new value whose rows came first. If none comes, the rows are
 * shown: they are the value's own, whose type makes its table anew, with another version, each time.
 */
export const NEW_VIEW_MS = 3000

interface RowPagesOptions {
  /** The rows asked for, when no request is needed for them. */
  known: (params: IGetRowsParams) => PageResult | undefined
  load: (params: IGetRowsParams) => Promise<PageResult>
  /** Whether the view these are the rows of is still the one shown. */
  isShown: () => boolean
  /** Why a page failed; empty again when each page that failed has come. */
  failure: Ref<string | undefined>
  /** The number of rows of the table. */
  rowCount: () => number
}

export interface RowPages extends IDatasource {
  /** Asks again for the pages that failed and have a row from `first` to `last`. */
  retryInView: (first: number, last: number) => Promise<void>
  /** Asks the engine for something else about the table, when it has answered what was asked before. */
  inTurn: <T>(ask: () => Promise<T>) => Promise<T>
}

/** The datasource of one version of a table. */
export function createRowPages(options: RowPagesOptions): RowPages {
  const { known, load, isShown, failure, rowCount } = options
  const failed = new Map<number, IGetRowsParams>()
  // The same object for all the blocks of one order and filter.
  let sortModel: IGetRowsParams['sortModel'] | undefined
  let lastRequest: Promise<unknown> = Promise.resolve()
  let versionsDiffer = false

  function inTurn<T>(ask: () => Promise<T>): Promise<T> {
    const answer = lastRequest.then(ask)
    lastRequest = answer.catch(() => {})
    return answer
  }

  async function getRows(params: IGetRowsParams) {
    if (params.sortModel !== sortModel) {
      sortModel = params.sortModel
      failed.clear()
      failure.value = undefined
      lastRequest = Promise.resolve()
    }
    const isWanted = () => params.sortModel === sortModel && isShown()
    const result =
      known(params) ??
      (await inTurn(async () => (isWanted() ? await load(params) : { ok: false as const })))
    if (result.ok && result.isOfAnotherValue && !versionsDiffer) {
      await new Promise((resolve) => setTimeout(resolve, NEW_VIEW_MS))
      if (isShown()) versionsDiffer = true
    }
    if (!isWanted()) return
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

  return { getRows, retryInView, inTurn }
}

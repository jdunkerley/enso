import type { IGetRowsParams } from 'ag-grid-community'
import { expect, test, vi } from 'vitest'
import { ref } from 'vue'
import { createRowPages, type PageResult } from '../TableVisualization/rowPages'

const page = (first: number): PageResult => ({
  ok: true,
  rows: [{ Value: first }],
  rowCount: 5000,
})
const failed: PageResult = { ok: false, reason: 'The rows could not be loaded: gone' }

function setup() {
  const failure = ref<string>()
  const load = vi.fn<(params: IGetRowsParams) => Promise<PageResult>>()
  const pages = createRowPages({ known: () => undefined, load, failure, rowCount: () => 5000 })
  const sortModel: IGetRowsParams['sortModel'] = []
  const request = (startRow: number, sort = sortModel) => {
    const params = {
      startRow,
      endRow: startRow + 1000,
      sortModel: sort,
      filterModel: {},
      successCallback: vi.fn(),
      failCallback: vi.fn(),
      api: { isLastRowIndexKnown: vi.fn(() => startRow > 0), setRowCount: vi.fn() },
    }
    const asked = params as unknown as IGetRowsParams
    return { params, done: pages.getRows(asked) as unknown as Promise<void> }
  }
  return { failure, load, pages, request }
}

test('a page that came goes to the grid', async () => {
  const { failure, load, request } = setup()
  load.mockResolvedValue(page(1000))
  const { params, done } = request(1000)
  await done
  expect(params.successCallback).toHaveBeenCalledWith([{ Value: 1000 }], 5000)
  expect(params.failCallback).not.toHaveBeenCalled()
  expect(failure.value).toBeUndefined()
})

test('a page that failed is not the end of the table, and is asked for again when it is in view', async () => {
  const { failure, load, pages, request } = setup()
  load.mockResolvedValue(failed)
  const { params, done } = request(2000)
  await done
  expect(params.failCallback).toHaveBeenCalledOnce()
  expect(params.successCallback).not.toHaveBeenCalled()
  expect(params.api.setRowCount).not.toHaveBeenCalled()
  expect(failure.value).toBe('The rows could not be loaded: gone')

  load.mockResolvedValue(page(2000))
  await pages.retryInView(0, 1999)
  expect(load).toHaveBeenCalledOnce()
  await pages.retryInView(2990, 3040)
  expect(load).toHaveBeenCalledTimes(2)
  expect(params.successCallback).toHaveBeenCalledWith([{ Value: 2000 }], 5000)
  expect(failure.value).toBeUndefined()
  await pages.retryInView(2990, 3040)
  expect(load).toHaveBeenCalledTimes(2)
})

test('when the first page fails the table keeps its length, so that there is something to scroll', async () => {
  const { load, request } = setup()
  load.mockResolvedValue(failed)
  const { params, done } = request(0)
  await done
  expect(params.api.setRowCount).toHaveBeenCalledWith(5000, true)
})

test('the reason stays until every page that failed has come', async () => {
  const { failure, load, pages, request } = setup()
  load.mockResolvedValue(failed)
  await Promise.all([request(1000).done, request(3000).done])
  load.mockResolvedValue(page(0))
  await pages.retryInView(1000, 1050)
  expect(failure.value).toBeDefined()
  await pages.retryInView(3000, 3050)
  expect(failure.value).toBeUndefined()
})

test('a page of an order that is no longer shown is forgotten', async () => {
  const { failure, load, pages, request } = setup()
  load.mockResolvedValue(failed)
  await request(1000).done
  let fail: (result: PageResult) => void
  load.mockReturnValueOnce(new Promise((resolve) => (fail = resolve)))
  const late = request(2000)
  load.mockResolvedValue(page(0))
  await request(0, [{ colId: 'Value', sort: 'asc' }]).done
  fail!(failed)
  await late.done
  expect(failure.value).toBeUndefined()
  await pages.retryInView(1000, 2050)
  expect(load).toHaveBeenCalledTimes(3)
})

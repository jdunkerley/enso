import type { IGetRowsParams } from 'ag-grid-community'
import { afterEach, expect, test, vi } from 'vitest'
import { ref } from 'vue'
import { createRowPages, NEW_VIEW_MS, type PageResult } from '../TableVisualization/rowPages'

const page = (first: number): PageResult => ({
  ok: true,
  rows: [{ Value: first }],
  rowCount: 5000,
})
const failed: PageResult = { ok: false, reason: 'The rows could not be loaded: gone' }

function setup() {
  const failure = ref<string>()
  const load = vi.fn<(params: IGetRowsParams) => Promise<PageResult>>()
  let shown = true
  const pages = createRowPages({
    known: () => undefined,
    load,
    isShown: () => shown,
    failure,
    rowCount: () => 5000,
  })
  const replaceView = () => (shown = false)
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
  return { failure, load, pages, request, replaceView }
}

/** An answer to give later. */
function later() {
  let answer!: (result: PageResult) => void
  const promise = new Promise<PageResult>((resolve) => (answer = resolve))
  return { promise, answer }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

afterEach(() => {
  vi.useRealTimers()
})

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
  const { promise, answer } = later()
  load.mockReturnValueOnce(promise)
  const late = request(2000)
  await settle()
  load.mockResolvedValue(page(0))
  await request(0, [{ colId: 'Value', sort: 'asc' }]).done
  answer(failed)
  await late.done
  expect(failure.value).toBeUndefined()
  await pages.retryInView(1000, 2050)
  expect(load).toHaveBeenCalledTimes(3)
})

test('one page is asked for at a time, and something else only after it', async () => {
  const { load, pages, request } = setup()
  const first = later()
  const second = later()
  load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const one = request(1000)
  const two = request(2000)
  const values = vi.fn(async () => 'values')
  const others = pages.inTurn(values)
  await settle()
  expect(load).toHaveBeenCalledOnce()
  first.answer(page(1000))
  await one.done
  await settle()
  expect(load).toHaveBeenCalledTimes(2)
  expect(values).not.toHaveBeenCalled()
  second.answer(page(2000))
  await two.done
  expect(await others).toBe('values')
})

test('another order does not wait for a page of the one before, nor ask for those still to come', async () => {
  const { load, request } = setup()
  load.mockReturnValueOnce(later().promise)
  request(1000)
  request(2000)
  await settle()
  load.mockResolvedValue(page(0))
  const sorted = request(0, [{ colId: 'Value', sort: 'asc' }])
  await sorted.done
  expect(sorted.params.successCallback).toHaveBeenCalled()
  expect(load.mock.calls.map(([params]) => params.startRow)).toEqual([1000, 0])
})

test('a page of another value waits for its view, and is dropped when it comes', async () => {
  vi.useFakeTimers()
  const { load, request, replaceView } = setup()
  load.mockResolvedValue({ ...page(1000), isOfAnotherValue: true } as PageResult)
  const { params, done } = request(1000)
  await vi.advanceTimersByTimeAsync(NEW_VIEW_MS - 1)
  expect(params.successCallback).not.toHaveBeenCalled()
  replaceView()
  await vi.advanceTimersByTimeAsync(1)
  await done
  expect(params.successCallback).not.toHaveBeenCalled()
  expect(params.failCallback).not.toHaveBeenCalled()
})

test('when no view comes for them the rows are shown, the next ones at once', async () => {
  vi.useFakeTimers()
  const { load, request } = setup()
  load.mockResolvedValue({ ...page(1000), isOfAnotherValue: true } as PageResult)
  const first = request(1000)
  await vi.advanceTimersByTimeAsync(NEW_VIEW_MS)
  await first.done
  expect(first.params.successCallback).toHaveBeenCalledWith([{ Value: 1000 }], 5000)
  const second = request(2000)
  await second.done
  expect(second.params.successCallback).toHaveBeenCalled()
})

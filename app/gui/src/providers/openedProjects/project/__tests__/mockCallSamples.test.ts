/**
 * @file The mock language server's call samples keep what the engine keeps: per context, cleared by
 * a pop, answering the set held when a run ends.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExpressionUpdate } from 'ydoc-shared/languageServerTypes'
import {
  mockLSHandler,
  mockStoredCallFor,
  restoreMockCallSamples,
  setMockCallSampleValues,
} from '../../../../../integration-test/mock/lsHandler'

const LAMBDA = '11111111-1111-1111-1111-111111111111'
const VALUE_ID = '99999999-9999-9999-9999-999999999999'
const CTX_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const CTX_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

type Message = { method: string; params: any }

beforeEach(() => {
  vi.useFakeTimers()
  restoreMockCallSamples()
})
afterEach(() => vi.useRealTimers())

const value = (): ExpressionUpdate => ({
  expressionId: VALUE_ID as never,
  type: [],
  hiddenType: [],
  profilingInfo: [],
  fromCache: false,
  payload: { type: 'Value' },
})

/** A context with its own channel: created, its stack pushed. */
async function context(contextId: string) {
  const messages: Message[] = []
  const send = (message: Message) => void messages.push(message)
  const call = (method: string, params: object) => mockLSHandler(method, params, send, () => {})
  await call('executionContext/create', { contextId })
  await call('executionContext/push', { contextId, stackItem: {} })
  await vi.advanceTimersByTimeAsync(10)
  messages.length = 0
  return { messages, call }
}

const samplesOf = (messages: Message[]) =>
  messages.filter((m) => m.method === 'executionContext/callSamples')

test('two contexts sampling the same lambda at different calls each have their own call', async () => {
  setMockCallSampleValues(() => [value()])
  const a = await context(CTX_A)
  const b = await context(CTX_B)
  await a.call('executionContext/setCallSamples', {
    contextId: CTX_A,
    revision: 1,
    selections: [{ expressionId: LAMBDA, call: 1 }],
  })
  await b.call('executionContext/setCallSamples', {
    contextId: CTX_B,
    revision: 1,
    selections: [{ expressionId: LAMBDA, call: 2 }],
  })
  await vi.advanceTimersByTimeAsync(10)
  expect(mockStoredCallFor(VALUE_ID, CTX_A)).toBe(1)
  expect(mockStoredCallFor(VALUE_ID, CTX_B)).toBe(2)
  expect(samplesOf(a.messages).at(-1)?.params.samples[0].requestedCall).toBe(1)
  expect(samplesOf(b.messages).at(-1)?.params.samples[0].requestedCall).toBe(2)
})

test('a pop clears the stored entries, and the run that follows answers afresh', async () => {
  setMockCallSampleValues(() => [value()])
  const a = await context(CTX_A)
  await a.call('executionContext/setCallSamples', {
    contextId: CTX_A,
    revision: 1,
    selections: [{ expressionId: LAMBDA, call: 1 }],
  })
  await vi.advanceTimersByTimeAsync(10)
  const first = samplesOf(a.messages).at(-1)!.params.samples[0]
  expect(mockStoredCallFor(VALUE_ID, CTX_A)).toBe(1)
  a.messages.length = 0
  // Without a change nothing is sent as new: the stored entry again, with its snapshot.
  await a.call('executionContext/recompute', { contextId: CTX_A })
  await vi.advanceTimersByTimeAsync(10)
  expect(samplesOf(a.messages).at(-1)!.params.samples[0].snapshot).toBe(first.snapshot)
  // A pop: what was stored is gone until the run it starts answers, with a new snapshot.
  a.messages.length = 0
  await a.call('executionContext/pop', { contextId: CTX_A })
  expect(mockStoredCallFor(VALUE_ID, CTX_A)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(10)
  const afterPop = samplesOf(a.messages)
  expect(afterPop).toHaveLength(1)
  expect(afterPop[0]!.params.samples[0].snapshot).not.toBe(first.snapshot)
  expect(a.messages.at(-1)?.method).toBe('executionContext/executionComplete')
})

test('a run that ends after the selection changed does not answer or store the old one', async () => {
  const a = await context(CTX_A)
  // The run for call 1 takes a while; the selection changes meanwhile.
  const { setMockCallSampleDelay } = await import('../../../../../integration-test/mock/lsHandler')
  setMockCallSampleDelay(100)
  await a.call('executionContext/setCallSamples', {
    contextId: CTX_A,
    revision: 1,
    selections: [{ expressionId: LAMBDA, call: 1 }],
  })
  await a.call('executionContext/setCallSamples', {
    contextId: CTX_A,
    revision: 2,
    selections: [{ expressionId: LAMBDA, call: 2 }],
  })
  await vi.advanceTimersByTimeAsync(300)
  const answered = samplesOf(a.messages).flatMap((m) =>
    m.params.samples.map((s: any) => s.requestedCall),
  )
  // The first run ends with call 1 no longer selected: it is not answered.
  expect(answered).toEqual([2])
})

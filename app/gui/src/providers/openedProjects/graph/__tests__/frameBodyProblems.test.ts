/**
 * @file The problems of a frame's body (panics, dataflow errors and their text) and the data
 * visualizations of its expressions are read from the frame's sample, never from the value registry.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  pendingFrameSample,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { ExpressionInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { assert } from '@/util/assert'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    result
`
function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  host: rangeOf(`prices.map item->
        gross = item * 2
        gross.round`),
  grossExpr: rangeOf('item * 2'),
  /** The `2` inside a body line. */
  two: SourceRange.unsafeFromBounds(
    CODE.indexOf('item * 2') + 'item * '.length,
    CODE.indexOf('item * 2') + 'item * 2'.length,
  ),
  lambda: rangeOf(`item->
        gross = item * 2
        gross.round`),
}

const info = (payload: ExpressionInfo['payload']): ExpressionInfo => ({
  typeInfo: undefined,
  methodCall: undefined,
  payload,
  profilingInfo: [],
  evaluationId: 0,
})
const dataflowError = info({ type: 'DataflowError', trace: [] })
const panic = info({ type: 'Panic', message: 'boom', trace: [] })

function setup() {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 })
  const lambda = ctx.eid('lambda')
  const sample = (infos: [keyof typeof spans, ExpressionInfo][]) =>
    ctx.executionContext.frameSamples.set(
      lambda,
      answeredFrameSample(
        callSampleEntry(lambda, 1, 3, { status: 'sampled' }),
        new Map(infos.map(([name, value]) => [ctx.eid(name), value])),
      ),
    )
  return { ...ctx, lambda, sample }
}

test('a body expression is keyed by its node, whichever expression of it is asked about', async () => {
  const { store, eid, lambda, sample } = setup()
  sample([
    ['grossExpr', info({ type: 'Value' })],
    ['two', info({ type: 'Value' })],
  ])
  await nextTick()
  // An expression inside a body line: the frame's key, as for the line itself.
  expect(store.db.frameSampleKey(eid('two'))).toBe(`${lambda}:1`)
  expect(store.db.frameSampleKey(eid('grossExpr'))).toBe(`${lambda}:1`)
  // The host's own expressions are not in the body.
  expect(store.db.frameSampleKey(eid('host'))).toBeUndefined()
})

test('the sampled infos of the bodies are listed, only while sampled', async () => {
  const { store, eid, lambda, sample, executionContext } = setup()
  sample([
    ['grossExpr', dataflowError],
    ['two', panic],
  ])
  await nextTick()
  expect(new Map(store.db.sampledBodyInfos()).get(eid('two'))?.payload.type).toBe('Panic')
  expect([...store.db.sampledBodyInfos()].map(([id]) => id).sort()).toEqual(
    [eid('grossExpr'), eid('two')].sort(),
  )
  executionContext.frameSamples.set(lambda, pendingFrameSample(2))
  await nextTick()
  expect([...store.db.sampledBodyInfos()]).toEqual([])
})

test('the text of a body expression error comes from the body lookup, an ordinary one from the project', async () => {
  const { store, eid, sample, ordinaryErrors, bodyErrors } = setup()
  ordinaryErrors.set(eid('host'), 'ordinary text')
  ordinaryErrors.set(eid('grossExpr'), 'stale text of an earlier run')
  bodyErrors.set(eid('grossExpr'), 'text from the snapshot')
  sample([['grossExpr', dataflowError]])
  await nextTick()
  expect(store.db.getDataflowErrorMessage(eid('host'))).toBe('ordinary text')
  expect(store.db.getDataflowErrorMessage(eid('grossExpr'))).toBe('text from the snapshot')
})

test('a body error has no text while its frame is not sampled', async () => {
  const { store, eid, executionContext, lambda, bodyErrors } = setup()
  bodyErrors.set(eid('grossExpr'), 'text from the snapshot')
  executionContext.frameSamples.set(lambda, pendingFrameSample(1))
  await nextTick()
  expect(store.db.getDataflowErrorMessage(eid('grossExpr'))).toBeUndefined()
})

test('the project is told which body expressions are dataflow errors, and forgets them', async () => {
  const { eid, sample, executionContext, lambda, trackedBodyErrors } = setup()
  sample([
    ['grossExpr', dataflowError],
    ['two', panic],
  ])
  await nextTick()
  expect([...trackedBodyErrors()]).toEqual([eid('grossExpr')])
  executionContext.frameSamples.set(lambda, pendingFrameSample(2))
  await nextTick()
  expect([...trackedBodyErrors()]).toEqual([])
})

test("an id the sample does not list is the engine's own: payload, error text and key agree", async () => {
  const { store, eid, sample, ordinaryErrors, bodyErrors } = setup()
  // The sample lists `two` only. The registry has a dataflow error for `grossExpr` (an expression of
  // the line the sample does not list, as one inside a nested lambda would be).
  sample([['two', info({ type: 'Value' })]])
  ordinaryErrors.set(eid('grossExpr'), 'the registry text')
  bodyErrors.set(eid('grossExpr'), 'text from a snapshot slot')
  await nextTick()
  expect(store.db.frameSampleKey(eid('grossExpr'))).toBeUndefined()
  expect(store.db.getDataflowErrorMessage(eid('grossExpr'))).toBe('the registry text')
  // A listed id is the sample's, text included.
  bodyErrors.set(eid('two'), 'the snapshot text')
  expect(store.db.getDataflowErrorMessage(eid('two'))).toBe('the snapshot text')
})

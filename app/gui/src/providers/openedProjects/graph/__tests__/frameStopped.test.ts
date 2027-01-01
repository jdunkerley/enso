/**
 * @file A Stop and a function frame: the lines the stopped call had computed keep their values, the
 * others are stopped, and an expression that is stopped keeps its type.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { combineInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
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
  rounded: rangeOf('gross.round'),
  lambda: rangeOf(`item->
        gross = item * 2
        gross.round`),
}

test('a stopped call shows what it computed, and the rest as stopped', async () => {
  const { store, executionContext, eid } = setupFrameStore(CODE, spans, 'host', {
    open: true,
    call: 1,
  })
  const lambda = eid('lambda')
  const computed = combineInfo(
    undefined,
    {
      expressionId: eid('grossExpr'),
      type: ['Standard.Base.Data.Numbers.Float'],
      hiddenType: [],
      profilingInfo: [],
      fromCache: false,
      payload: { type: 'Value' },
    },
    mockProjectNameStore(),
  )
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(
      callSampleEntry(lambda, 1, 1, { status: 'stopped' }),
      new Map([[eid('grossExpr'), computed]]),
      new Map([[eid('rounded'), 'stopped' as const]]),
    ),
  )
  await nextTick()
  expect(store.db.getExpressionInfo(eid('grossExpr'))?.payload.type).toBe('Value')
  expect(store.db.getExpressionInfo(eid('rounded'))?.payload).toEqual({
    type: 'Stopped',
    wasRunning: false,
    written: null,
    canWrite: false,
  })
})

test('a stopped update keeps the type and the method call known', () => {
  const update = (type: string[], payload: Parameters<typeof combineInfo>[1]['payload']) => ({
    expressionId: 'expression' as never,
    type,
    hiddenType: [],
    profilingInfo: [],
    fromCache: false,
    payload,
  })
  const names = mockProjectNameStore()
  const known = combineInfo(
    undefined,
    update(['Standard.Table.Table.Table'], { type: 'Value' }),
    names,
  )
  const stopped = combineInfo(
    known,
    update([], { type: 'Stopped', wasRunning: true, written: null, canWrite: true }),
    names,
  )
  expect(stopped.typeInfo).toBe(known.typeInfo)
  expect(stopped.payload.type).toBe('Stopped')
})

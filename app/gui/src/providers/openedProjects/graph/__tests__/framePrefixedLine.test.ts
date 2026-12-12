/** @file A body line with a Write prefix has two roots, outer and inner: the sample answers for both. */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { ExpressionInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { assert } from '@/util/assert'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const PREFIX = 'Standard.Base.Runtime.with_enabled_context Standard.Base.Runtime.Context.Output <| '
const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = ${PREFIX}item * 2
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
        gross = ${PREFIX}item * 2
        gross.round`),
  outer: rangeOf(`${PREFIX}item * 2`),
  inner: rangeOf('item * 2'),
  lambda: rangeOf(`item->
        gross = ${PREFIX}item * 2
        gross.round`),
}
const value = (): ExpressionInfo => ({
  typeInfo: undefined,
  methodCall: undefined,
  payload: { type: 'Value' },
  profilingInfo: [],
  evaluationId: 0,
})

test('the outer root of a prefixed body line is answered by the sample, like its inner root', async () => {
  const { store, eid, executionContext, registry } = setupFrameStore(CODE, spans, 'host', {
    open: true,
    call: 1,
  })
  const lambda = eid('lambda')
  // The engine's own update for the outer root (an earlier run) must not be what the node shows.
  registry.db.set(eid('outer'), {
    ...value(),
    payload: { type: 'Panic', message: 'old', trace: [] },
  })
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(
      callSampleEntry(lambda, 1, 3, { status: 'sampled' }),
      new Map([[eid('inner'), value()]]),
      new Map([[eid('outer'), 'tailCall' as const]]),
    ),
  )
  await nextTick()
  expect(store.db.getExpressionInfo(eid('inner'))?.payload.type).toBe('Value')
  // Listed as unavailable: pending with the reason, not the registry's panic.
  expect(store.db.getExpressionInfo(eid('outer'))?.payload).toEqual({
    type: 'Pending',
    message: 'Value not observed (tail call)',
  })
  expect(store.db.getUnobservedReason(eid('outer'))).toBe('Value not observed (tail call)')
  expect(store.db.frameSampleKey(eid('outer'))).toBe(`${lambda}:1`)
})

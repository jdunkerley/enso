/** @file A body node's message comes from the frame's sample, like its value. */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { ExpressionInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { useNodeMessage } from '@/components/GraphEditor/GraphNode/nodeMessage'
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
  lambda: rangeOf(`item->
        gross = item * 2
        gross.round`),
}

test('the panic of a body node, in the sampled call, is its message', async () => {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 })
  const { store, registry, executionContext, eid, nodeId } = ctx
  const panic = (message: string): ExpressionInfo => ({
    typeInfo: undefined,
    methodCall: undefined,
    payload: { type: 'Panic', message, trace: [] },
    profilingInfo: [],
    evaluationId: 0,
  })
  const { visibleMessage } = useNodeMessage({
    projectStore: {
      computedValueRegistry: registry,
      dataflowErrors: { lookup: () => undefined },
    } as never,
    graphDb: store.db,
    expand: true,
    nodeId: nodeId('grossExpr'),
  })
  // An engine's own update for a body expression is not the call's.
  registry.db.set(eid('grossExpr'), panic('from an earlier run'))
  const lambda = eid('lambda')
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(
      callSampleEntry(lambda, 1, 3, { status: 'sampled' }),
      new Map([[eid('grossExpr'), panic('in the sampled call')]]),
    ),
  )
  await nextTick()
  expect(visibleMessage.value?.message).toBe('in the sampled call')
})

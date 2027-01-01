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

test('the error text of a body node comes from the snapshot, as an ordinary node has its own', async () => {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 })
  const { store, registry, executionContext, eid, nodeId, ordinaryErrors, bodyErrors } = ctx
  const dataflowError: ExpressionInfo = {
    typeInfo: undefined,
    methodCall: undefined,
    payload: { type: 'DataflowError', trace: [] },
    profilingInfo: [],
    evaluationId: 0,
  }
  const messageOf = (name: 'grossExpr' | 'host') =>
    useNodeMessage({
      graphDb: store.db,
      expand: true,
      nodeId: nodeId(name),
    }).visibleMessage
  // An ordinary node: the project's text of its error.
  registry.db.set(eid('host'), dataflowError)
  ordinaryErrors.set(eid('host'), 'Division by zero')
  expect(messageOf('host').value?.message).toBe('Division by zero')
  // A body node: the snapshot's error, with the text fetched for the sampled call.
  const lambda = eid('lambda')
  ordinaryErrors.set(eid('grossExpr'), 'text of an earlier run')
  bodyErrors.set(eid('grossExpr'), 'Type error in the sampled call')
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(
      callSampleEntry(lambda, 1, 3, { status: 'sampled' }),
      new Map([[eid('grossExpr'), dataflowError]]),
    ),
  )
  await nextTick()
  expect(messageOf('grossExpr').value?.message).toBe('Type error in the sampled call')
})

test.each`
  count  | reachedMaxCount | text         | title
  ${1}   | ${false}        | ${undefined} | ${undefined}
  ${2}   | ${false}        | ${'2'}       | ${'Show all 2 warnings'}
  ${99}  | ${false}        | ${'99'}      | ${'Show all 99 warnings'}
  ${100} | ${true}         | ${'100+'}    | ${'Show warnings: 100 or more'}
`(
  'a value with $count warnings (limit reached: $reachedMaxCount) shows $text',
  ({ count, reachedMaxCount, text, title }) => {
    const { store, registry, eid, nodeId } = setupFrameStore(CODE, spans, 'host', {
      open: false,
      call: 1,
    })
    registry.db.set(eid('host'), {
      typeInfo: undefined,
      methodCall: undefined,
      payload: { type: 'Value', warnings: { count, value: 'first', reachedMaxCount } },
      profilingInfo: [],
      evaluationId: 0,
    })
    const badge = text == null ? undefined : { text, title }
    // The number is there with the message and with the icon alone.
    for (const expand of [true, false]) {
      const message = useNodeMessage({ graphDb: store.db, expand, nodeId: nodeId('host') })
      expect(message.warningCount.value).toEqual(badge)
      expect(message.visibleMessage.value?.message).toBe(expand ? 'Warning: first' : undefined)
    }
  },
)

test('warnings the engine could give no text for still make a message', () => {
  const { store, registry, eid, nodeId } = setupFrameStore(CODE, spans, 'host', {
    open: false,
    call: 1,
  })
  registry.db.set(eid('host'), {
    typeInfo: undefined,
    methodCall: undefined,
    payload: { type: 'Value', warnings: { count: 2 } },
    profilingInfo: [],
    evaluationId: 0,
  })
  const message = useNodeMessage({ graphDb: store.db, expand: true, nodeId: nodeId('host') })
  expect(message.visibleMessage.value).toEqual({
    type: 'warning',
    message: 'Warning: its text could not be read',
    count: { text: '2', title: 'Show all 2 warnings' },
  })
})

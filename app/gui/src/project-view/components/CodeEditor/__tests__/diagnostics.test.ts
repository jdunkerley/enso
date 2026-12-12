/** @file The code editor's diagnostics of expression updates include a frame's body, while sampled. */
import {
  answeredFrameSample,
  callSampleEntry,
  pendingFrameSample,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { ExpressionInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { useExpressionUpdateDiagnostics } from '@/components/CodeEditor/diagnostics'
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
  roundExpr: rangeOf('gross.round'),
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

function setup(open = true) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open, call: 1 })
  const { store, registry, module, eid } = ctx
  const diagnostics = useExpressionUpdateDiagnostics({
    spanOfExternalId: (id) => {
      const astId = store.db.idFromExternal(id)
      return astId && module.source.getSpan(astId)
    },
    computedValueDb: () => registry.db,
    db: store.db,
  })
  const lambda = eid('lambda')
  return { ...ctx, diagnostics, lambda }
}

test('an ordinary expression gets its panic and its error text', () => {
  const { diagnostics, registry, eid, ordinaryErrors } = setup()
  registry.db.set(eid('host'), info({ type: 'Panic', message: 'host panic', trace: [] }))
  expect(diagnostics.value.map((d) => d.message)).toEqual(['host panic'])
  registry.db.set(eid('host'), info({ type: 'DataflowError', trace: [] }))
  ordinaryErrors.set(eid('host'), 'host error')
  expect(diagnostics.value.map((d) => d.message)).toEqual(['host error'])
})

test('the body expressions of a sampled call get theirs, and lose them when it is not sampled', async () => {
  const { diagnostics, registry, eid, lambda, executionContext, bodyErrors } = setup()
  // What the engine reported in an earlier run (the registry) is not the call's.
  registry.db.set(eid('roundExpr'), info({ type: 'Panic', message: 'earlier run', trace: [] }))
  bodyErrors.set(eid('grossExpr'), 'error in the sampled call')
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(
      callSampleEntry(lambda, 1, 3, { status: 'sampled' }),
      new Map([
        [eid('grossExpr'), info({ type: 'DataflowError', trace: [] })],
        [
          eid('roundExpr'),
          info({ type: 'Panic', message: 'panic in the sampled call', trace: [] }),
        ],
      ]),
    ),
  )
  await nextTick()
  expect(diagnostics.value.map((d) => d.message).sort()).toEqual([
    'error in the sampled call',
    'panic in the sampled call',
  ])
  // A step is awaited: the call's problems are another call's.
  executionContext.frameSamples.set(lambda, pendingFrameSample(2))
  await nextTick()
  expect(diagnostics.value).toEqual([])
})

test('a panic is marked where it comes from: not also on every expression it propagated out of', () => {
  const { diagnostics, registry, eid } = setup(false)
  // The engine reports a panic that leaves a call for every expression it leaves: the failing
  // expression, the host that ran it, ... as the same message. Only the origin is marked, once.
  const sameMessage = () => info({ type: 'Panic', message: 'boom', trace: [] })
  registry.db.set(eid('host'), sameMessage())
  registry.db.set(eid('grossExpr'), sameMessage())
  registry.db.set(eid('roundExpr'), info({ type: 'Panic', message: 'another', trace: [] }))
  // `host` contains `grossExpr` and `roundExpr`: it carries the same message as the first, another
  // than the second.
  const marked = diagnostics.value.map((d) => [d.message, d.to - d.from]).sort()
  expect(marked).toHaveLength(2)
  expect(marked.map(([message]) => message).sort()).toEqual(['another', 'boom'])
  // The `boom` is the short one (the failing expression), not the host's.
  const boom = diagnostics.value.find((d) => d.message === 'boom')!
  expect(boom.to - boom.from).toBe('item * 2'.length)
})

/**
 * @file The values of a function frame's body come from the engine's sample of the call the frame
 * shows: not from the engine's own updates, not those of the previous call while a new one is
 * awaited, and none at all for a lambda that did not run.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  pendingFrameSample,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import {
  TypeInfo,
  type ExpressionInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import { assert } from '@/util/assert'
import type { MethodCall } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import type { ExternalId } from 'ydoc-shared/yjsModel'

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
  /** The `2` in `item * 2`: an expression inside a body line, not a line itself. */
  two: SourceRange.unsafeFromBounds(
    CODE.indexOf('item * 2') + 'item * '.length,
    CODE.indexOf('item * 2') + 'item * 2'.length,
  ),
  roundExpr: rangeOf('gross.round'),
  lambda: rangeOf(`item->
        gross = item * 2
        gross.round`),
} satisfies Record<string, SourceRange>

const body = ['grossExpr', 'two', 'roundExpr'] as const
const shown = ['host', ...body] as const
const INTEGER = TypeInfo.fromParsedTypes([stdPath('Standard.Base.Data.Numbers.Integer')], [])

function value(evaluationId = 1): ExpressionInfo {
  return {
    typeInfo: INTEGER,
    methodCall: undefined,
    payload: { type: 'Value' },
    profilingInfo: [],
    evaluationId,
  }
}

function setup(call: number) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call })
  const { store, registry, eid, executionContext } = ctx
  const lambda = eid('lambda')
  /** The engine's own updates: the host's value (and, from an engine that has no samples, the body's). */
  const report = (names: readonly (typeof shown)[number][], evaluationId = 1) => {
    for (const name of names) registry.db.set(eid(name), value(evaluationId))
  }
  const infosOf = (names: readonly (typeof body)[number][], make = value) =>
    new Map<ExternalId, ExpressionInfo>(names.map((name) => [eid(name), make()]))
  const setSample = (sample: ReturnType<typeof answeredFrameSample>) =>
    executionContext.frameSamples.set(lambda, sample)
  /** The engine sampled `call` and sent these values. */
  const sampled = (
    answeredCall: number,
    names: readonly (typeof body)[number][] = body,
    unavailable: [(typeof body)[number], 'notExecuted' | 'tailCall'][] = [],
    total = 3,
  ) =>
    setSample(
      answeredFrameSample(
        callSampleEntry(lambda, answeredCall, total, { status: 'sampled' }),
        infosOf(names),
        new Map(unavailable.map(([name, reason]) => [eid(name), reason])),
      ),
    )
  /** Which of the expressions have a value to show (a hidden one is reported as pending). */
  const visible = () =>
    shown.map((name) => store.db.getExpressionInfo(eid(name))?.payload.type === 'Value')
  /** Set the frame as the user does, and let the node database see the new metadata. */
  const setFrame = (frame: { open: boolean; call: number }) => {
    store.setNodeFrame(ctx.nodeId('host'), frame)
    store.db.updateMetadata(ctx.id('host'), ctx.mod.get(ctx.id('host')).nodeMetadata)
  }
  return { ...ctx, lambda, report, infosOf, setSample, sampled, visible, setFrame }
}

test("a sampled frame's body shows the sample's values, and the host the engine's own", async () => {
  const { eid, store, registry, report, sampled, visible } = setup(1)
  report(['host'])
  // The engine's own update for a body expression (from an earlier run) is not the sample's.
  registry.db.set(eid('grossExpr'), {
    ...value(),
    payload: { type: 'DataflowError', trace: [] },
  })
  sampled(1, ['two', 'roundExpr'])
  await nextTick()
  expect(visible()).toEqual([true, false, true, true])
  // The sample does not list it: what the engine reports by itself is what there is (an
  // expression the sample lists, like `two`, is the sample's).
  expect(store.db.getExpressionInfo(eid('grossExpr'))?.payload.type).toBe('DataflowError')
})

test('a body expression with no value in the sample is pending, with the reason', async () => {
  const { eid, store, sampled } = setup(2)
  sampled(2, ['grossExpr', 'two'], [['roundExpr', 'notExecuted']])
  await nextTick()
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.payload).toEqual({
    type: 'Pending',
    message: 'Not run in call 2',
  })
  sampled(2, ['grossExpr', 'two'], [['roundExpr', 'tailCall']])
  await nextTick()
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.payload).toEqual({
    type: 'Pending',
    message: 'Value not observed (tail call)',
  })
  // The same object each time, so that what is computed from it is not recomputed.
  expect(store.db.getExpressionInfo(eid('roundExpr'))).toBe(
    store.db.getExpressionInfo(eid('roundExpr')),
  )
})

test("an error in the sample shows as on any node: the sample's payload is the node's", async () => {
  const { eid, store, setSample, lambda } = setup(2)
  const error: ExpressionInfo = {
    ...value(),
    payload: { type: 'Panic', message: 'boom', trace: [] },
  }
  setSample(
    answeredFrameSample(
      callSampleEntry(lambda, 2, 3, { status: 'sampled', failedCalls: 1, firstFailedCall: 2 }),
      new Map([[eid('roundExpr'), error]]),
    ),
  )
  await nextTick()
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.payload).toEqual(error.payload)
})

test("the previous call's values are not shown while the new call is awaited", async () => {
  const { lambda, executionContext, report, sampled, setSample, infosOf, visible, setFrame } =
    setup(1)
  report(['host'])
  sampled(1)
  await nextTick()
  expect(visible()).toEqual([true, true, true, true])
  // The user steps to call 2: the execution context waits for the engine's answer.
  setFrame({ open: true, call: 2 })
  const last = callSampleEntry(lambda, 1, 3, { status: 'sampled' })
  setSample(pendingFrameSample(2, last, infosOf(body)))
  await nextTick()
  expect(executionContext.setCallSample).toHaveBeenCalledWith(lambda, 2)
  expect(visible()).toEqual([true, false, false, false])
  // The answer arrives: its values show.
  sampled(2)
  await nextTick()
  expect(visible()).toEqual([true, true, true, true])
})

test('while the new call is awaited, the body keeps its type and method information', async () => {
  const { eid, lambda, store, setSample } = setup(1)
  const methodCall: MethodCall = {
    methodPointer: {
      module: stdPath('Standard.Base.Data.Numbers'),
      definedOnType: stdPath('Standard.Base.Data.Numbers.Float'),
      name: 'round' as Identifier,
    },
    notAppliedArguments: [1, 2],
  }
  const known: ExpressionInfo = {
    typeInfo: INTEGER,
    methodCall,
    payload: { type: 'DataflowError', trace: [] },
    profilingInfo: [{ ExecutionTime: { nanoTime: 5 } }],
    evaluationId: 1,
  }
  setSample(
    pendingFrameSample(
      2,
      callSampleEntry(lambda, 1, 3, { status: 'sampled' }),
      new Map([[eid('roundExpr'), known]]),
    ),
  )
  await nextTick()
  // The widgets and ports are laid out from the type and the method: they stay, so the node keeps
  // its size. The value (here an error) and the timing are another call's: they are not shown.
  const info = store.db.getExpressionInfo(eid('roundExpr'))
  expect(info?.typeInfo).toEqual(INTEGER)
  expect(info?.methodCall).toEqual(methodCall)
  expect(info?.payload).toEqual({ type: 'Pending' })
  expect(info?.profilingInfo).toEqual([])
  // The same object each time, so that what is computed from it is not recomputed.
  expect(store.db.getExpressionInfo(eid('roundExpr'))).toBe(info)
})

test('a selection the engine never answered shows no values', async () => {
  const { eid, store, report, setSample, visible } = setup(2)
  report(['host'])
  setSample(pendingFrameSample(2))
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.typeInfo).toBeUndefined()
})

test.each(['notReached', 'notEvaluated', 'notFound'] as const)(
  'a %s lambda shows no values, whatever the engine reports for its body',
  async (status) => {
    const { lambda, report, setSample, visible } = setup(2)
    report(shown)
    setSample(answeredFrameSample(callSampleEntry(lambda, 2, 0, { status })))
    await nextTick()
    expect(visible()).toEqual([true, false, false, false])
    // A value that comes in afterwards (from an earlier execution) stays hidden.
    report(['grossExpr', 'roundExpr'], 2)
    await nextTick()
    expect(visible()).toEqual([true, false, false, false])
  },
)

test('an engine without call sampling shows the body values it sends', async () => {
  const { executionContext, lambda, report, setSample, visible } = setup(2)
  setSample({ ...pendingFrameSample(2), state: 'unsupported' })
  executionContext.callSamplingUnsupported = true
  report(shown)
  await nextTick()
  expect(lambda).toBeDefined()
  expect(visible()).toEqual([true, true, true, true])
})

test('the body values show again when the frame closes', async () => {
  const { lambda, report, setSample, visible, setFrame } = setup(1)
  report(shown)
  setSample(answeredFrameSample(callSampleEntry(lambda, 1, 0, { status: 'notEvaluated' })))
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
  setFrame({ open: false, call: 1 })
  await nextTick()
  // Closed: the lines are part of the host again, and the engine's values show.
  expect(visible()).toEqual([true, true, true, true])
})

test('with no frame open, reading a value looks up no node', async () => {
  const { store, eid, report, visible, setFrame } = setup(1)
  setFrame({ open: false, call: 1 })
  report(shown)
  await nextTick()
  // A hot path for every value of every graph: with no frame open it is a plain registry read.
  const lookup = vi.spyOn(store.db, 'getExpressionNodeId')
  expect(visible()).toEqual([true, true, true, true])
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.payload.type).toBe('Value')
  expect(lookup).not.toHaveBeenCalled()
  // Open, the body is checked again.
  setFrame({ open: true, call: 1 })
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
  expect(lookup).toHaveBeenCalled()
})

test('a method call known only from the function schema stays, also while the new call is awaited', async () => {
  const { eid, id, lambda, store, setSample } = setup(1)
  // A partially applied function: the engine reports its schema in the value, not a method call.
  const withSchema: ExpressionInfo = {
    typeInfo: undefined,
    methodCall: undefined,
    payload: {
      type: 'Value',
      functionSchema: {
        methodPointer: {
          module: 'Standard.Base.Data.Numbers',
          definedOnType: 'Standard.Base.Data.Numbers.Float',
          name: 'round',
        },
        notAppliedArguments: [1, 2],
      },
    },
    profilingInfo: [],
    evaluationId: 1,
  }
  const infos = new Map([[eid('roundExpr'), withSchema]])
  setSample(answeredFrameSample(callSampleEntry(lambda, 1, 3, { status: 'sampled' }), infos))
  await nextTick()
  const shownCall = store.db.getMethodCall(id('roundExpr'))
  expect(shownCall?.methodPointer.name).toBe('round')
  setSample(pendingFrameSample(2, callSampleEntry(lambda, 1, 3, { status: 'sampled' }), infos))
  await nextTick()
  // The value is hidden, the widgets are still laid out from the method call.
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.payload.type).toBe('Pending')
  expect(store.db.getMethodCall(id('roundExpr'))).toEqual(shownCall)
})

test("a body node's sample key says which call its visualization is for, once it is sampled", async () => {
  const { eid, lambda, store, nodeId, sampled, setSample, setFrame } = setup(1)
  const key = (name: 'host' | 'grossExpr') => store.db.frameSampleKey(nodeId(name))
  // Not a node of the frame's body: no key, the visualization is as on any node.
  expect(key('host')).toBeUndefined()
  // The call is awaited: no data to ask for.
  setSample(pendingFrameSample(1))
  await nextTick()
  expect(key('grossExpr')).toBeNull()
  // Answered: the key is the lambda and the revision the call was selected at.
  sampled(1)
  await nextTick()
  expect(key('grossExpr')).toBe(`${lambda}:1`)
  // A step to another call is another key once it is answered, nothing before.
  setFrame({ open: true, call: 2 })
  setSample(pendingFrameSample(2, callSampleEntry(lambda, 1, 3, { status: 'sampled' })))
  await nextTick()
  expect(key('grossExpr')).toBeNull()
  setSample({
    ...answeredFrameSample(
      callSampleEntry(lambda, 2, 3, { status: 'sampled' }),
      new Map([[eid('grossExpr'), value()]]),
    ),
    selectedAt: 2,
  })
  await nextTick()
  expect(key('grossExpr')).toBe(`${lambda}:2`)
  // Other states ask for no data either.
  setSample(answeredFrameSample(callSampleEntry(lambda, 2, 0, { status: 'notEvaluated' })))
  await nextTick()
  expect(key('grossExpr')).toBeNull()
  // The engine sends the values itself: the visualization is as on any node.
  setSample({ ...pendingFrameSample(2), state: 'unsupported' })
  await nextTick()
  expect(key('grossExpr')).toBeUndefined()
  expect(eid('lambda')).toBe(lambda)
})

test('with no frame open, a node has no sample key', async () => {
  const { store, nodeId, setFrame } = setup(1)
  setFrame({ open: false, call: 1 })
  await nextTick()
  expect(store.db.frameSampleKey(nodeId('grossExpr'))).toBeUndefined()
})

test('an expression the snapshot lists as unavailable asks for no data: the engine has none for it', async () => {
  const { eid, lambda, store, sampled } = setup(2)
  sampled(2, ['grossExpr', 'two'], [['roundExpr', 'notExecuted']])
  await nextTick()
  expect(store.db.frameSampleKey(eid('grossExpr'))).toBe(`${lambda}:1`)
  // It would load for ever: the sample has no value to evaluate a visualization of.
  expect(store.db.frameSampleKey(eid('roundExpr'), true)).toBeNull()
  // A widget's query is still keyed to the call: it answers with no value of its own.
  expect(store.db.frameSampleKey(eid('roundExpr'))).toBe(`${lambda}:1`)
})

test('a body expression the call did not observe has its reason to show, nothing else has', async () => {
  const { eid, store, sampled, setSample, lambda } = setup(2)
  sampled(
    2,
    ['grossExpr'],
    [
      ['two', 'tailCall'],
      ['roundExpr', 'notExecuted'],
    ],
  )
  await nextTick()
  expect(store.db.getUnobservedReason(eid('two'))).toBe('Value not observed (tail call)')
  expect(store.db.getUnobservedReason(eid('roundExpr'))).toBe('Not run in call 2')
  // A value, a host, and a call that is awaited are not "not observed".
  expect(store.db.getUnobservedReason(eid('grossExpr'))).toBeUndefined()
  expect(store.db.getUnobservedReason(eid('host'))).toBeUndefined()
  setSample(pendingFrameSample(3, callSampleEntry(lambda, 2, 3, { status: 'sampled' })))
  await nextTick()
  expect(store.db.getUnobservedReason(eid('two'))).toBeUndefined()
})

test('a method renamed from within updates the method pointers of the values a pending frame keeps too', () => {
  const { eid, store, setSample } = setup(1)
  const oldPointer = {
    module: stdPath('Standard.Base.Data.Vector'),
    definedOnType: stdPath('Standard.Base.Data.Vector'),
    name: 'map' as Identifier,
  }
  const newPointer = { ...oldPointer, name: 'map_all' as Identifier }
  const kept: ExpressionInfo = {
    ...value(),
    methodCall: { methodPointer: oldPointer, notAppliedArguments: [] } as MethodCall,
  }
  // The call to the next sample is awaited: the values of the last one stay for the layout.
  setSample(pendingFrameSample(2, undefined, new Map([[eid('grossExpr'), kept]])))
  store.db.insertSyntheticMethodPointerUpdate(oldPointer, newPointer)
  expect(kept.methodCall?.methodPointer.name).toBe('map_all')
})

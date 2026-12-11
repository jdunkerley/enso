/**
 * @file The values of a function frame's body are shown only for the call the engine has answered:
 * not those of the previous call while a new one is awaited, and none at all for a lambda that
 * never ran.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { assert } from '@/util/assert'
import type { MethodCall } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { expect, test, vi } from 'vitest'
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

const shown = ['host', 'grossExpr', 'two', 'roundExpr'] as const

function setup(call: number) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call })
  const { store, registry, eid, executionContext } = ctx
  const value = (evaluationId: number) => ({
    typeInfo: TypeInfo.fromParsedTypes([stdPath('Standard.Base.Data.Numbers.Integer')], []),
    methodCall: undefined,
    payload: { type: 'Value' as const },
    profilingInfo: [],
    evaluationId,
  })
  /** The engine reports a value for each of `names`. */
  const report = (names: readonly (typeof shown)[number][], evaluationId = 1) => {
    for (const name of names) registry.db.set(eid(name), value(evaluationId))
  }
  /** The engine answers the selection of `requestedCall`. */
  const answer = (requestedCall: number, totalCalls: number) => {
    const lambda = eid('lambda')
    executionContext.callSamples.set(lambda, {
      expressionId: lambda,
      totalCalls,
      failedCalls: 0,
      requestedCall,
      ...(totalCalls > 0 ? { sampledCall: Math.min(requestedCall, totalCalls) } : {}),
    })
  }
  /** Which of the expressions have a value to show (a hidden one is reported as pending). */
  const visible = () =>
    shown.map((name) => store.db.getExpressionInfo(eid(name))?.payload.type === 'Value')
  /** Set the frame as the user does, and let the node database see the new metadata. */
  const setFrame = (frame: { open: boolean; call: number }) => {
    store.setNodeFrame(ctx.nodeId('host'), frame)
    store.db.updateMetadata(ctx.id('host'), ctx.mod.get(ctx.id('host')).nodeMetadata)
  }
  return { ...ctx, report, answer, visible, setFrame }
}

test("the previous call's values are not shown while the new call is awaited", async () => {
  const { executionContext, eid, report, answer, visible, setFrame } = setup(1)
  report(shown)
  answer(1, 3)
  await nextTick()
  expect(visible()).toEqual([true, true, true, true])
  // The user steps to call 2: the execution context drops the sample until the engine answers.
  setFrame({ open: true, call: 2 })
  await nextTick()
  expect(executionContext.setCallSample).toHaveBeenCalledWith(eid('lambda'), 2)
  executionContext.callSamples.delete(eid('lambda'))
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
  // The values of call 2 arrive, then the answer: they show.
  report(['grossExpr', 'two', 'roundExpr'], 2)
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
  answer(2, 3)
  await nextTick()
  expect(visible()).toEqual([true, true, true, true])
})

test('while the new call is awaited, the body keeps its type and method information', async () => {
  const { executionContext, eid, registry, store, answer, setFrame } = setup(1)
  const methodCall: MethodCall = {
    methodPointer: {
      module: stdPath('Standard.Base.Data.Numbers'),
      definedOnType: stdPath('Standard.Base.Data.Numbers.Float'),
      name: 'round' as Identifier,
    },
    notAppliedArguments: [1, 2],
  }
  const typeInfo = TypeInfo.fromParsedTypes([stdPath('Standard.Base.Data.Numbers.Integer')], [])
  registry.db.set(eid('roundExpr'), {
    typeInfo,
    methodCall,
    payload: { type: 'DataflowError', trace: [] },
    profilingInfo: [{ ExecutionTime: { nanoTime: 5 } }],
    evaluationId: 1,
  })
  answer(1, 3)
  await nextTick()
  setFrame({ open: true, call: 2 })
  executionContext.callSamples.delete(eid('lambda'))
  await nextTick()
  // The widgets and ports are laid out from the type and the method: they stay, so the node keeps
  // its size. The value (here an error) and the timing are another call's: they are not shown.
  const info = store.db.getExpressionInfo(eid('roundExpr'))
  expect(info?.typeInfo).toEqual(typeInfo)
  expect(info?.methodCall).toEqual(methodCall)
  expect(info?.payload).toEqual({ type: 'Pending' })
  expect(info?.profilingInfo).toEqual([])
  // The same object each time, so that what is computed from it is not recomputed.
  expect(store.db.getExpressionInfo(eid('roundExpr'))).toBe(info)
})

test('a selection the engine never answered shows no values', async () => {
  const { report, visible } = setup(2)
  report(shown)
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
})

test('a lambda that never ran shows no values, also those reported later', async () => {
  const { report, answer, visible } = setup(1)
  report(shown)
  answer(1, 0)
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
  // A value that comes in afterwards (from an earlier execution) stays hidden.
  report(['grossExpr', 'roundExpr'], 2)
  await nextTick()
  expect(visible()).toEqual([true, false, false, false])
})

test('an engine without call sampling shows the body values it sends', async () => {
  const { executionContext, report, visible } = setup(2)
  // The engine answered the selection with "method not found": no sample will ever come.
  executionContext.callSamplingUnsupported = true
  report(shown)
  await nextTick()
  expect(visible()).toEqual([true, true, true, true])
})

test('the body values show again when the frame closes', async () => {
  const { report, answer, visible, setFrame } = setup(1)
  report(shown)
  answer(1, 0)
  await nextTick()
  setFrame({ open: false, call: 1 })
  await nextTick()
  // Closed: the lines are part of the host again, and nothing is hidden.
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

test('while the new call is awaited, a method call known only from the function schema stays', async () => {
  const { executionContext, eid, id, registry, store, answer, setFrame } = setup(1)
  // A partially applied function: the engine reports its schema in the value, not a method call.
  registry.db.set(eid('roundExpr'), {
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
  })
  answer(1, 3)
  await nextTick()
  const shownCall = store.db.getMethodCall(id('roundExpr'))
  expect(shownCall?.methodPointer.name).toBe('round')
  setFrame({ open: true, call: 2 })
  executionContext.callSamples.delete(eid('lambda'))
  await nextTick()
  // The value is hidden, the widgets are still laid out from the method call.
  expect(store.db.getExpressionInfo(eid('roundExpr'))?.payload.type).toBe('Pending')
  expect(store.db.getMethodCall(id('roundExpr'))).toEqual(shownCall)
})

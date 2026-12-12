/**
 * @file The frame's call follows the engine's answer to the current selection only: a call beyond
 * the last one that ran moves to the last, nothing else moves it.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  pendingFrameSample,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import type { CallSampleEntry } from 'ydoc-shared/languageServerTypes'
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
  lambda: rangeOf(`item->
        gross = item * 2
        gross.round`),
} satisfies Record<string, SourceRange>

function setup(call: number) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call })
  // A frame is laid out (and so open) once its host is placed.
  const host = ctx.store.db.nodeIdToNode.get(ctx.nodeId('host'))
  assert(host != null)
  host.position = new Vec2(0, 100)
  const lambda = ctx.eid('lambda')
  const frame = () => {
    const id = ctx.store.db.idFromExternal(ctx.nodeId('host'))
    assert(id != null)
    const meta = ctx.mod.get(id).nodeMetadata
    const frame = meta.get('frame')
    return frame && { open: frame.open, call: meta.get('frameCall') ?? frame.call }
  }
  /** The engine answers the call selected (the sample's `call`, which the frame's call follows). */
  const answer = (entry: CallSampleEntry, selected = entry.requestedCall) =>
    ctx.executionContext.frameSamples.set(lambda, {
      ...answeredFrameSample(entry),
      call: selected,
    })
  /** The engine's answer to `requestedCall` when the lambda ran `totalCalls` times. */
  const entry = (requestedCall: number, totalCalls: number, extra: Partial<CallSampleEntry> = {}) =>
    callSampleEntry(lambda, requestedCall, totalCalls, {
      ...(totalCalls < requestedCall ? { status: 'notReached' } : { status: 'sampled' }),
      ...extra,
    })
  return { ...ctx, lambda, frame, answer, entry }
}

test('a call beyond the last one that ran moves the frame to the last', async () => {
  const { frame, answer, entry } = setup(5)
  answer(entry(5, 3))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 3 })
})

test('a sampled call leaves the call as it is', async () => {
  const { frame, answer, entry } = setup(2)
  answer(entry(2, 3))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
})

test('a lambda that never ran leaves the call as it is', async () => {
  const { frame, answer, entry } = setup(2)
  answer(entry(2, 0))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
})

test('a lambda that was not evaluated or not found leaves the call as it is', async () => {
  const { frame, answer, entry } = setup(2)
  answer(entry(2, 0, { status: 'notEvaluated' }))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
  answer(entry(2, 0, { status: 'notFound' }))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
})

test('an answer to an earlier call never moves the frame', async () => {
  const { frame, executionContext, lambda, answer, entry } = setup(3)
  // The execution context keeps the entry of an earlier selection to itself: the sample is pending,
  // and its `last` is the "1 of 1" of the run before.
  executionContext.frameSamples.set(lambda, pendingFrameSample(3, entry(1, 1)))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 3 })
  // Even a stale entry that reached the sample as its answer, for a call the frame is not on.
  answer(entry(1, 1), 3)
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 3 })
})

test('a run cut short by a failing call does not move the frame: it is half-typed code', async () => {
  const { frame, answer, entry } = setup(2)
  // Editing the lambda: a body that fails on its first call stops the `map` there, and the engine
  // counts one call (and the first failed call is that one), a count that is not the input's.
  // Only the next answer, of the fixed body, says how many there are.
  answer(entry(2, 1, { failedCalls: 1, firstFailedCall: 1 }))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
  answer(entry(2, 3))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
})

test('a shrunk input still moves the frame to the last call that ran', async () => {
  const { frame, answer, entry } = setup(5)
  // Some calls failed, but the count did not end at the first failure: the input is shorter.
  answer(entry(5, 3, { failedCalls: 1, firstFailedCall: 1 }))
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 3 })
})

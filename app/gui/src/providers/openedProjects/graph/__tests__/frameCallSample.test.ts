/** @file The frame's call follows the engine's answer to the current selection only. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import type { CallSample } from 'ydoc-shared/languageServerTypes'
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
  const frame = () => {
    const id = ctx.store.db.idFromExternal(ctx.nodeId('host'))
    assert(id != null)
    return ctx.mod.get(id).nodeMetadata.get('frame')
  }
  const answer = (requestedCall: number, totalCalls: number, sampledCall?: number) => {
    const lambda = ctx.eid('lambda')
    const sample: CallSample = {
      expressionId: lambda,
      totalCalls,
      failedCalls: 0,
      requestedCall,
      ...(sampledCall != null ? { sampledCall } : {}),
    }
    ctx.executionContext.callSamples.set(lambda, sample)
  }
  return { ...ctx, frame, answer }
}

test('a delayed "1 of 1" answer to call 1 does not move a frame stepped to call 3', async () => {
  const { frame, answer } = setup(3)
  answer(1, 1, 1)
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 3 })
})

test('the engine clamping the selected call moves the frame to the sampled call', async () => {
  const { frame, answer } = setup(5)
  answer(5, 3, 3)
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 3 })
})

test('a lambda that never ran leaves the call as it is', async () => {
  const { frame, answer } = setup(2)
  answer(2, 0)
  await nextTick()
  expect(frame()).toEqual({ open: true, call: 2 })
})

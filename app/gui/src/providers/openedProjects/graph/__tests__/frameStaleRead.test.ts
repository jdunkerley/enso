/**
 * @file A node whose frame cannot be read (a part of its call is not in the module) is read again
 * a bounded number of times, and its `frame` metadata is kept while it cannot be read: only a node
 * that reads fine and holds no lambda loses it.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { FRAME_METADATA_SETTLE_MS } from '$/providers/openedProjects/graph/staleFrameMetadata'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

// A frame read that finds a part of its call missing, as the middle of an edit does: the real read
// stands in for it until the test breaks it.
const reads = vi.hoisted(() => ({ broken: false, calls: 0 }))
vi.mock('$/providers/openedProjects/graph/functionFrame', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('$/providers/openedProjects/graph/functionFrame')>()
  return {
    ...original,
    checkedFunctionFrameOf: (...args: Parameters<typeof original.checkedFunctionFrameOf>) => {
      if (reads.broken) {
        reads.calls++
        return { frame: undefined, stale: true }
      }
      return original.checkedFunctionFrameOf(...args)
    },
  }
})

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 1.2
        gross.round
    result
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

beforeEach(() => {
  reads.broken = false
  reads.calls = 0
  vi.useFakeTimers()
})
afterEach(() => void vi.useRealTimers())

function setup() {
  const ctx = setupFrameStore(
    CODE,
    {
      host: rangeOf(`prices.map item->
        gross = item * 1.2
        gross.round`),
      gross: rangeOf('item * 1.2'),
    },
    'host',
    { open: true, call: 2 },
    undefined,
    true,
  )
  const host = ctx.nodeId('host')
  const breakTheFrame = () => {
    reads.broken = true
    // The read depends on the module: touch the node's code so that it is read again.
    const assignment = ctx.mod.get(ctx.id('gross')).parent()
    assert(assignment instanceof Ast.Assignment)
    ctx.module.edit((edit) => {
      edit.getVersion(assignment).setExpression(Ast.parseExpression('item * 3', edit)!)
      return Ok()
    })
  }
  return { ...ctx, host, breakTheFrame }
}

test('a frame that stays unreadable is read again a bounded number of times', async () => {
  const ctx = setup()
  await vi.advanceTimersByTimeAsync(10)
  expect(ctx.store.db.getNodeFrame(ctx.host)).toBeDefined()
  ctx.breakTheFrame()
  await nextTick()
  await vi.advanceTimersByTimeAsync(200)
  expect(ctx.store.db.isNodeFrameStale(ctx.host)).toBe(true)
  const count = reads.calls
  expect(count).toBeGreaterThan(1)
  expect(count).toBeLessThanOrEqual(25)
  await vi.advanceTimersByTimeAsync(5000)
  expect(reads.calls).toBe(count)
})

test('the frame metadata is kept while the frame cannot be read, even after the re-reads ran out', async () => {
  const ctx = setup()
  await vi.advanceTimersByTimeAsync(10)
  ctx.breakTheFrame()
  await nextTick()
  await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
  expect(ctx.store.db.getNodeFrame(ctx.host)).toBeUndefined()
  expect(ctx.store.db.nodeIdToNode.get(ctx.host)?.frame?.open).toBe(true)
  const node = ctx.store.db.nodeIdToNode.get(ctx.host)
  expect(node?.frameCall ?? node?.frameLegacyCall).toBe(2)
})

/** @file A host's message and its open frame never overlap, and a message appearing lays out. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { NODE_MESSAGE_GAP, NODE_MESSAGE_HEIGHT } from '$/providers/openedProjects/graph/frameLayout'
import { FRAME_SHRINK_SETTLE_MS } from '$/providers/openedProjects/graph/frameRelayout'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    after = 42
    after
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
  after: rangeOf('42'),
} satisfies Record<string, SourceRange>

function setup(afterY: number) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 })
  const { store, nodeId } = ctx
  const place = (name: 'host' | 'after', y: number) => {
    const node = store.db.nodeIdToNode.get(nodeId(name))
    assert(node != null)
    node.position = new Vec2(0, y)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  }
  place('host', 100)
  place('after', afterY)
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 32))
  store.nodeBareSizes.set(nodeId('roundExpr'), new Vec2(160, 32))
  store.setFrameInputWidth(nodeId('host'), 'item', 48)
  const frameTop = () => store.openFrames.get(nodeId('host'))!.layout.rect.top
  const frameBottom = () => store.openFrames.get(nodeId('host'))!.layout.rect.bottom
  const savedY = (name: keyof typeof spans) => {
    const id = store.db.idFromExternal(nodeId(name))
    assert(id != null)
    return ctx.mod.get(id).nodeMetadata.get('position')?.y
  }
  /** Let the watchers run, and the node database see the positions the layout wrote. */
  const settle = async () => {
    await nextTick()
    const y = savedY('after')
    const node = store.db.nodeIdToNode.get(nodeId('after'))
    if (y != null && node) node.position = new Vec2(node.position.x, y)
    await nextTick()
  }
  return { ...ctx, frameTop, frameBottom, savedY, settle }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test('the frame starts below the message of the host', async () => {
  const { store, nodeId, frameTop, settle } = setup(900)
  await settle()
  const hostBottom = 100 + 32
  const before = frameTop()
  expect(before).toBeLessThan(hostBottom + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT)
  store.nodeHasMessage.add(nodeId('host'))
  expect(frameTop()).toBeGreaterThanOrEqual(hostBottom + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT)
  store.nodeHasMessage.delete(nodeId('host'))
  expect(frameTop()).toBe(before)
})

test('a message appearing lays out the nodes below; it disappearing releases them', async () => {
  const { store, nodeId, frameBottom, savedY, settle } = setup(420)
  await settle()
  // The frame fits above the node below, by less than the message: nothing moves.
  const bottom = frameBottom()
  const room = 420 - bottom
  expect(room).toBeGreaterThan(0)
  expect(savedY('after')).toBeUndefined()
  store.nodeHasMessage.add(nodeId('host'))
  await settle()
  expect(frameBottom()).toBeGreaterThan(bottom)
  // Pushed clear of the longer frame.
  expect(savedY('after')).toBeGreaterThan(frameBottom())
  store.nodeHasMessage.delete(nodeId('host'))
  await settle()
  await vi.advanceTimersByTimeAsync(FRAME_SHRINK_SETTLE_MS + 50)
  await settle()
  expect(savedY('after')).toBe(420)
})

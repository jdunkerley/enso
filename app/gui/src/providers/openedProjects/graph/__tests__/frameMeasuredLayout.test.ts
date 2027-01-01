/**
 * @file The frame's rectangle comes from its measured body nodes, and the nodes around it make room
 * whenever it changes: not only when it opens, closes or a body visualization is changed.
 */
import {
  SAVED_PUSHES,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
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

const BODY_NODE = new Vec2(160, 32)
const AFTER_Y = 500

/**
 * The graph as loaded with the frame open, the host and the node below placed (at `afterY`),
 * everything measured.
 */
function setup(afterY = AFTER_Y) {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    undefined,
    false,
    SAVED_PUSHES,
  )
  const { store, nodeId } = ctx
  const place = (name: 'host' | 'after', y: number) => {
    const node = store.db.nodeIdToNode.get(nodeId(name))
    assert(node != null)
    node.position = new Vec2(0, y)
    store.nodeBareSizes.set(nodeId(name), BODY_NODE)
  }
  place('host', 100)
  place('after', afterY)
  store.nodeBareSizes.set(nodeId('grossExpr'), BODY_NODE)
  store.nodeBareSizes.set(nodeId('roundExpr'), BODY_NODE)
  // The `item` chip, as `GraphFrame` measures it.
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  const savedY = (name: keyof typeof spans) => {
    const id = store.db.idFromExternal(nodeId(name))
    assert(id != null)
    return ctx.mod.get(id).nodeMetadata.get('position')?.y
  }
  const frameBottom = () => store.openFrames.get(nodeId('host'))?.layout.rect.bottom
  /** Let the watchers run, and the node database see the positions the layout wrote. */
  const settle = async () => {
    await nextTick()
    for (const name of ['after'] as const) {
      const y = savedY(name)
      const node = store.db.nodeIdToNode.get(nodeId(name))
      if (y != null && node) node.position = new Vec2(node.position.x, y)
    }
    await nextTick()
  }
  return { ...ctx, savedY, frameBottom, settle }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test('a body node growing enlarges the frame and pushes the node below it', async () => {
  const { store, nodeId, savedY, frameBottom, settle } = setup()
  await settle()
  // The measured frame fits above the node below: nothing moves.
  expect(savedY('after')).toBeUndefined()
  const before = frameBottom()
  assert(before != null)
  expect(before).toBeLessThan(AFTER_Y)
  // Its widget grows (a value arrived): 268px taller.
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  const after = frameBottom()
  assert(after != null)
  expect(after).toBeCloseTo(before + 268)
  expect(after).toBeGreaterThan(AFTER_Y)
  // Pushed clear of the frame, by the usual gap.
  expect(savedY('after')).toBeCloseTo(after + 32)
})

test('the node below returns once the body node shrinks back', async () => {
  const { store, nodeId, savedY, settle } = setup()
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  expect(savedY('after')).toBeGreaterThan(AFTER_Y)
  store.nodeBareSizes.set(nodeId('grossExpr'), BODY_NODE)
  await settle()
  // Not at once: a shrink that is undone at once (values hidden for a step) moves nothing.
  expect(savedY('after')).toBeGreaterThan(AFTER_Y)
  await vi.advanceTimersByTimeAsync(FRAME_SHRINK_SETTLE_MS + 50)
  await settle()
  expect(savedY('after')).toBe(AFTER_Y)
})

test('a measurement that does not change the frame writes nothing', async () => {
  const { store, nodeId, module, settle } = setup()
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  const edits = module.batchEdits.mock.calls.length
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  store.nodeBareSizes.set(nodeId('roundExpr'), new Vec2(160, 32))
  await settle()
  expect(module.batchEdits.mock.calls.length).toBe(edits)
})

test('the layout that follows a measurement is not a step to undo', async () => {
  const { store, nodeId, module, settle } = setup()
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  expect(module.batchEdits).toHaveBeenLastCalledWith(expect.any(Function), 'local:derivedMetadata')
})

test('a node being dragged is not pushed by a growing frame', async () => {
  const { store, nodeId, savedY, settle } = setup()
  await settle()
  store.setNodesDragged([nodeId('after')])
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  expect(savedY('after')).toBeUndefined()
  store.setNodesDragged([])
})

test("an input chip's measured place is where its edges start, and the frame is no wider for it", async () => {
  const { store, nodeId, frameBottom, settle } = setup()
  await settle()
  const before = frameBottom()
  assert(before != null)
  const width = store.openFrames.get(nodeId('host'))?.layout.rect.width
  // The chip is in the node's row, whose natural width is the node's: measuring the chip lays out
  // where its edges start, and changes neither the frame's width nor its height.
  store.setFrameInputPlace(nodeId('host'), 0, { x: 70, width: 400 })
  await settle()
  const layout = store.openFrames.get(nodeId('host'))?.layout
  expect(layout?.inputs[0]?.left).toBe(
    store.db.nodeIdToNode.get(nodeId('host'))!.position.x + 70 + 200,
  )
  expect(layout?.rect.width).toBe(width)
  expect(frameBottom()).toBeCloseTo(before)
})

test('a frame open when the project is loaded is measured without pushing anything', async () => {
  // The user put the node below where the frame reaches, with the frame open, and saved.
  const { store, nodeId, module, savedY, frameBottom, settle } = setup(300)
  await settle()
  expect(frameBottom()).toBeGreaterThan(300)
  // Its first measurement in this client is where the layout stands: nothing is laid out.
  expect(savedY('after')).toBeUndefined()
  expect(module.batchEdits).not.toHaveBeenCalled()
  // A change of size seen in this session is laid out.
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  expect(module.batchEdits).toHaveBeenCalledWith(expect.any(Function), 'local:derivedMetadata')
})

test('a host removed with its frame open (undo, another client) puts back what it pushed', async () => {
  const { store, nodeId, savedY, settle } = setup()
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  expect(savedY('after')).toBeGreaterThan(AFTER_Y)
  // The node is gone from the graph without this client removing it.
  store.db.nodeIdToNode.delete(nodeId('host'))
  await settle()
  expect(savedY('after')).toBe(AFTER_Y)
})

/** The host leaves the graph for a moment, as when its line is edited into a non-node and back. */
async function withHostAbsent(ctx: ReturnType<typeof setup>, absentMs: number): Promise<void> {
  const { store, nodeId, settle } = ctx
  const host = store.db.nodeIdToNode.get(nodeId('host'))
  assert(host != null)
  store.db.nodeIdToNode.delete(nodeId('host'))
  await settle()
  if (absentMs > 0) await vi.advanceTimersByTimeAsync(absentMs)
  store.db.nodeIdToNode.set(nodeId('host'), host)
  await settle()
}

test('a host that returns after a moment away is laid out as growth again', async () => {
  const ctx = setup()
  const { store, nodeId, savedY, frameBottom, settle } = ctx
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  expect(savedY('after')).toBeGreaterThan(AFTER_Y)
  // The host is away: what the frame pushed returns.
  const host = store.db.nodeIdToNode.get(nodeId('host'))
  assert(host != null)
  store.db.nodeIdToNode.delete(nodeId('host'))
  await settle()
  expect(savedY('after')).toBe(AFTER_Y)
  // It is back with its frame open: the frame is not left over the node.
  store.db.nodeIdToNode.set(nodeId('host'), host)
  await settle()
  const bottom = frameBottom()
  assert(bottom != null)
  expect(savedY('after')).toBeCloseTo(bottom + 32)
})

test('a host that is back after a long time is not laid out as growth', async () => {
  const ctx = setup()
  const { store, nodeId, savedY, settle } = ctx
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  await withHostAbsent(ctx, 60 * 60_000)
  // Nobody remembers what was laid out: the graph stands as the user left it.
  expect(savedY('after')).toBe(AFTER_Y)
})

test('a frame closed while its host was away is not laid out when the host returns', async () => {
  const ctx = setup()
  const { store, nodeId, savedY, settle } = ctx
  await settle()
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 300))
  await settle()
  const host = store.db.nodeIdToNode.get(nodeId('host'))
  assert(host != null)
  store.db.nodeIdToNode.delete(nodeId('host'))
  await settle()
  store.db.nodeIdToNode.set(nodeId('host'), { ...host, frame: undefined })
  await settle()
  expect(savedY('after')).toBe(AFTER_Y)
})

test('a frame opened on a host that is not placed yet pushes once the host is', async () => {
  const ctx = setupFrameStore(CODE, spans, 'host', undefined, undefined, false, SAVED_PUSHES)
  const { store, nodeId, mod } = ctx
  const node = (name: 'host' | 'after') => {
    const n = store.db.nodeIdToNode.get(nodeId(name))
    assert(n != null)
    return n
  }
  for (const name of ['host', 'after'] as const) store.nodeBareSizes.set(nodeId(name), BODY_NODE)
  store.nodeBareSizes.set(nodeId('grossExpr'), BODY_NODE)
  store.nodeBareSizes.set(nodeId('roundExpr'), BODY_NODE)
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  // The node below sits where the frame will reach; the host is not placed yet.
  node('after').position = new Vec2(0, 150)
  expect(node('host').position.isFinite()).toBe(false)
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  // Let the node database see the new metadata, as the module observer does.
  store.db.updateMetadata(ctx.id('host'), mod.get(ctx.id('host')).nodeMetadata)
  await nextTick()
  node('host').position = new Vec2(0, 100)
  await nextTick()
  const id = store.db.idFromExternal(nodeId('after'))
  assert(id != null)
  const y = mod.get(id).nodeMetadata.get('position')?.y
  expect(y).toBeGreaterThan(150)
})

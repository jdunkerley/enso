/** @file Pinning or resizing the visualization of a function frame's body node lays out its host. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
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

/** The graph with the frame open, every node placed and measured. */
function setup(open = true) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open, call: 1 })
  const { store, nodeId } = ctx
  const place = (name: keyof typeof spans, y: number) => {
    const node = store.db.nodeIdToNode.get(nodeId(name))
    assert(node != null)
    node.position = new Vec2(0, y)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  }
  place('host', 100)
  place('after', 400)
  store.nodeBareSizes.set(nodeId('grossExpr'), new Vec2(160, 32))
  store.nodeBareSizes.set(nodeId('roundExpr'), new Vec2(160, 32))
  const savedY = (name: keyof typeof spans) => {
    const id = store.db.idFromExternal(nodeId(name))
    assert(id != null)
    return ctx.mod.get(id).nodeMetadata.get('position')?.y
  }
  return { ...ctx, savedY }
}

test('the node below an open frame is pushed when a body visualization is pinned', () => {
  const { store, nodeId, savedY } = setup()
  // The frame fits above the node below it: nothing moves.
  expect(savedY('after')).toBeUndefined()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  const y = savedY('after')
  expect(y).toBeDefined()
  expect(y!).toBeGreaterThan(400)
})

test('a body visualization that shrinks lets the node below return', () => {
  const { store, nodeId, savedY } = setup()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  expect(savedY('after')).toBeGreaterThan(400)
  store.setNodeVisualization(nodeId('grossExpr'), { visible: false })
  expect(savedY('after')).toBe(400)
})

test('the body node is never moved by the layout', () => {
  const { store, nodeId, savedY } = setup()
  store.setNodeVisualization(nodeId('grossExpr'), { visible: true, height: 400 })
  expect(savedY('grossExpr')).toBeUndefined()
  expect(savedY('roundExpr')).toBeUndefined()
})

/**
 * @file Where the edges that leave a function frame's host start: at the host node's own output
 * port, the same place while the frame is open as while it is closed (the frame is not part of the
 * node's rectangle for this).
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    total = result.sum
    total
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
  total: rangeOf('result.sum'),
} satisfies Record<string, SourceRange>

function setup(open: boolean) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open, call: 1 })
  const { store, nodeId } = ctx
  const host = store.db.nodeIdToNode.get(nodeId('host'))
  assert(host != null)
  host.position = new Vec2(0, 100)
  for (const name of ['host', 'grossExpr', 'roundExpr'] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  /** Every anchor an edge leaving the host can have: its output ports and the node itself. */
  const hostSources = () => {
    const root = store.db.idFromExternal(nodeId('host'))
    assert(root != null)
    return [...store.db.nodeOutputPorts.lookup(nodeId('host')), root]
  }
  return { ...ctx, hostSources }
}

test("with the frame open every edge from the host starts at the node's own output port", () => {
  const { store, nodeId, hostSources } = setup(true)
  const { layout } = store.openFrames.get(nodeId('host'))!
  const sources = hostSources()
  expect(sources.length).toBeGreaterThan(1)
  const nodeRect = new Rect(new Vec2(0, 100), new Vec2(160, 32))
  for (const source of sources) {
    const rect = store.frameSourceRects.get(source)
    assert(rect != null)
    // The node's bottom edge, not the frame's: the frame reaches far below it.
    expect(rect).toEqual(nodeRect)
    expect(rect.bottom).toBeLessThan(layout.rect.bottom)
  }
  expect(store.frameHostPortRects.get(nodeId('host'))).toEqual(nodeRect)
})

test('with the frame closed the host has no anchor of its own: its edges start at the node', () => {
  const { store, hostSources } = setup(false)
  for (const source of hostSources()) expect(store.frameSourceRects.has(source)).toBe(false)
})

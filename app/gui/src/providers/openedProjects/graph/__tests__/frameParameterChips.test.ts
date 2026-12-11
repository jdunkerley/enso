/** @file The input chips of a frame whose lambda parameters are parenthesised or typed. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

function code(parameter: string) {
  return `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map ((${parameter}) -> item * rate)
    result
`
}

function setup(parameter: string) {
  const text = code(parameter)
  const rangeOf = (part: string, occurrence = 0) => {
    let from = -1
    for (let i = 0; i <= occurrence; i++) from = text.indexOf(part, from + 1)
    assert(from >= 0)
    return SourceRange.unsafeFromBounds(from, from + part.length)
  }
  const spans = {
    host: rangeOf(`prices.map ((${parameter}) -> item * rate)`),
  } satisfies Record<string, SourceRange>
  const ctx = setupFrameStore(text, spans, 'host', { open: true, call: 1 })
  return { ...ctx, hostId: ctx.nodeId('host') }
}

test.each(['item', 'item : Integer'])(
  'the chip of the parenthesised parameter `(%s)` is where the edges from it start',
  async (parameter) => {
    const { store, hostId } = setup(parameter)
    const host = store.db.nodeIdToNode.get(hostId)
    assert(host != null)
    host.position = new Vec2(0, 0)
    store.updateNodeRect(hostId, new Rect(new Vec2(0, 0), new Vec2(160, 32)))
    await nextTick()
    const frame = store.db.getNodeFrame(hostId)
    expect(frame?.inputs.map((input) => input.name)).toEqual(['item'])
    // The use of `item` in the body is an edge whose source is the chip: the edge's source has a
    // rectangle and a host.
    const sources = [...store.db.connections.allReverse()].flatMap(([, sources]) => [...sources])
    const chipSources = sources.filter((source) => store.frameInputHosts.has(source))
    expect(chipSources).toHaveLength(1)
    expect(store.frameInputHosts.get(chipSources[0]!)).toBe(hostId)
    expect(store.frameSourceRects.has(chipSources[0]!)).toBe(true)
  },
)

test("a chip's measured width belongs to its parameter, not to its place", async () => {
  // Two parameters: reordering them in the code moves each chip, and its width moves with it.
  const text = `main =
    prices = [12.5, 8, 20]
    result = prices.fold 0 accumulator-> item-> accumulator + item
    result
`
  const from = text.indexOf('prices.fold')
  const to = text.indexOf('accumulator + item') + 'accumulator + item'.length
  const { store, nodeId } = setupFrameStore(
    text,
    { host: SourceRange.unsafeFromBounds(from, to) },
    'host',
    { open: true, call: 1 },
  )
  const hostId = nodeId('host')
  const host = store.db.nodeIdToNode.get(hostId)
  assert(host != null)
  host.position = new Vec2(0, 0)
  store.updateNodeRect(hostId, new Rect(new Vec2(0, 0), new Vec2(160, 32)))
  store.setFrameInputWidth(hostId, 'item', 300)
  store.setFrameInputWidth(hostId, 'accumulator', 90)
  await nextTick()
  const inputs = store.openFrames.get(hostId)?.layout.inputs
  expect(inputs?.map((chip) => chip.width)).toEqual([90, 300])
})

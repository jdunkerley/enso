/** @file The body lines of a frame are stacked in code order, unless they have a saved place. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        net = gross - 1
        gross.round
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        gross = item * 2
        net = gross - 1
        gross.round`),
  gross: rangeOf('item * 2'),
  net: rangeOf('gross - 1'),
  round: rangeOf('gross.round'),
} satisfies Record<string, SourceRange>

const LINES = ['gross', 'net', 'round'] as const

function layoutWith(
  saved: Partial<Record<(typeof LINES)[number], { x: number; y: number; inFrame?: true }>>,
) {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 }, (mod, id) => {
    for (const name of LINES) {
      const meta = mod.get(id(name)).mutableNodeMetadata()
      // What \`nodeMetadataToFile\` writes for a node with a visualization and no position.
      meta.set('visualization', { identifier: null, visible: true, width: null, height: null })
      const position = saved[name]
      if (position) meta.set('position', position)
    }
  })
  const { store, nodeId } = ctx
  store.nodeBareSizes.set(nodeId('host'), new Vec2(160, 32))
  store.db.nodeIdToNode.get(nodeId('host'))!.position = new Vec2(0, 100)
  for (const name of LINES) store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  return { ...ctx, body: () => store.openFrames.get(nodeId('host'))!.layout.body }
}

test('lines with a saved position of (0, 0) are stacked, not piled on one spot', async () => {
  const { body } = layoutWith({ gross: { x: 0, y: 0 }, net: { x: 0, y: 0 }, round: { x: 0, y: 0 } })
  await nextTick()
  const [first, second, third] = body()
  expect(second!.y).toBeGreaterThan(first!.y + 32)
  expect(third!.y).toBeGreaterThan(second!.y + 32)
})

test('a saved place puts its line there, relative to the frame; (0, 0) is no place', async () => {
  const none = layoutWith({})
  const saved = layoutWith({
    net: { x: 400, y: 300, inFrame: true },
    round: { x: 0, y: 0 },
    // A scene position (saved while the line was a node of the method) is no place either.
    gross: { x: 900, y: 700 },
  })
  await nextTick()
  const origin = saved.store.openFrames.get(saved.nodeId('host'))!.layout.contentOrigin
  const [gross, net, round] = saved.body()
  expect(net).toEqual(origin.add(new Vec2(400, 300)))
  // The lines with no place (and the file's (0, 0)) are stacked, below the placed one.
  expect(gross!.x).toBe(none.body()[0]!.x)
  expect(gross!.y).toBeGreaterThan(net!.y + 32)
  expect(round!.y).toBeGreaterThan(gross!.y + 32)
})

test('a saved (0, 0) arriving later (the file’s placeholder) does not move a line', async () => {
  const { store, nodeId, id, mod, body } = layoutWith({})
  await nextTick()
  const before = body()
  const meta = mod.get(id('net')).mutableNodeMetadata()
  meta.set('position', { x: 0, y: 0 })
  store.db.updateMetadata(id('net'), mod.get(id('net')).nodeMetadata)
  await nextTick()
  expect(body()).toEqual(before)
  expect(store.db.nodeIdToNode.get(nodeId('net'))!.position.equals(before[1]!)).toBe(true)
})

test('a real place arriving later (another client, or a redo) moves the line there', async () => {
  const { store, nodeId, id, mod, body } = layoutWith({})
  await nextTick()
  const before = body()
  const meta = mod.get(id('net')).mutableNodeMetadata()
  meta.set('position', { x: 400, y: 300, inFrame: true })
  store.db.updateMetadata(id('net'), mod.get(id('net')).nodeMetadata)
  await nextTick()
  const origin = store.openFrames.get(nodeId('host'))!.layout.contentOrigin
  expect(body()[1]).toEqual(origin.add(new Vec2(400, 300)))
  expect(body()[1]).not.toEqual(before[1])
  expect(store.db.nodeIdToNode.get(nodeId('net'))!.position).toEqual(origin.add(new Vec2(400, 300)))
})

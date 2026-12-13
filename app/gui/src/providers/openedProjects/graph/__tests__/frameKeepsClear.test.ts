/**
 * @file An open function frame keeps its area clear, in the graph store over a live module: what a
 * host dropped onto nodes pushes returns when its frame closes, a node dropped onto a frame stays
 * where it was put clear of it, and every step is one exact undo step.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    total = 111
    indexed = 222
    plain = 333
    plain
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
  total: rangeOf('111'),
  indexed: rangeOf('222'),
  plain: rangeOf('333'),
}
const OUTSIDE = ['total', 'indexed', 'plain'] as const
type Name = keyof typeof spans

/** A live store with the frame closed, the host at (0, 0) and the nodes below it in its column. */
async function setup(homes: Record<(typeof OUTSIDE)[number], number>) {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: false, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 0 })
      for (const name of OUTSIDE)
        mod.get(id(name)).mutableNodeMetadata().set('position', { x: 0, y: homes[name] })
    },
    true,
  )
  const { store, nodeId, module } = ctx
  for (const name of ['host', 'grossExpr', 'roundExpr', ...OUTSIDE] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await settle()
  // As the app's: every local user action is tracked, each its own step here.
  const undo = new Y.UndoManager([module.doc.getMap('nodes')], {
    captureTimeout: 0,
    trackedOrigins: new Set(localUserActionOrigins),
  })
  const metadataOf = (name: Name) => {
    const astId = store.db.idFromExternal(nodeId(name))
    assert(astId != null)
    return ctx.mod.get(astId).nodeMetadata
  }
  /** Every outside node's saved position and `displaced` field. */
  const saved = () =>
    Object.fromEntries(
      (['host', ...OUTSIDE] as const).map((name) => [
        name,
        {
          position: metadataOf(name).get('position'),
          displaced: metadataOf(name).get('displaced'),
        },
      ]),
    )
  const y = (name: Name) => store.db.nodeIdToNode.get(nodeId(name))!.position.y
  return { ...ctx, undo, saved, y }
}

async function settle() {
  await nextTick()
  await nextTick()
}

test('a host dropped down onto nodes: closing the frame sends home every node the closed host does not cover', async () => {
  const { store, nodeId, undo, saved, y } = await setup({ total: 100, indexed: 164, plain: 520 })
  const initial = saved()
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  await settle()
  const frame = store.openFrames.get(nodeId('host'))!.layout.rect
  expect(y('total')).toBe(frame.bottom + 32)
  const opened = saved()
  // 400 down: `total` and `indexed` are left behind, free of it; `plain` is under its box.
  store.setNodePositions([[nodeId('host'), new Vec2(0, 400)]])
  await settle()
  expect([y('total'), y('indexed')]).toEqual([100, 164])
  expect(y('plain')).toBe(400 + frame.height + 32)
  const dropped = saved()
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  await settle()
  // The closed host (400 to 432) covers none of their homes.
  expect([y('total'), y('indexed'), y('plain')]).toEqual([100, 164, 520])
  for (const name of OUTSIDE) expect(saved()[name]!.displaced).toBeUndefined()
  const closed = saved()
  // One exact step each way.
  for (const expected of [dropped, opened, initial]) {
    undo.undo()
    await settle()
    expect(saved()).toEqual(expected)
  }
  for (const expected of [opened, dropped, closed]) {
    undo.redo()
    await settle()
    expect(saved()).toEqual(expected)
  }
})

test('a node the closed host covers stays pushed below it; the others return', async () => {
  const { store, nodeId, saved, y } = await setup({ total: 100, indexed: 420, plain: 520 })
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  await settle()
  store.setNodePositions([[nodeId('host'), new Vec2(0, 400)]])
  await settle()
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  await settle()
  expect(y('total')).toBe(100)
  // `indexed`'s home (420 to 452) is under the closed host (400 to 432).
  expect(y('indexed')).toBe(432 + 32)
  expect(saved().indexed!.displaced?.home).toEqual({ x: 0, y: 420 })
  // `plain`'s home is clear of the host; `indexed`, still pushed, reaches it, so it keeps its gap.
  expect(y('plain')).toBeGreaterThanOrEqual(464 + 32)
  expect(saved().plain!.displaced?.by).toHaveLength(1)
})

test('a node dropped onto an open frame stays where it was put clear of it when the frame closes', async () => {
  const { store, nodeId, undo, saved, y } = await setup({ total: 600, indexed: 700, plain: 800 })
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  await settle()
  const frame = store.openFrames.get(nodeId('host'))!.layout.rect
  const opened = saved()
  store.setNodePositions([[nodeId('plain'), new Vec2(20, 80)]])
  await settle()
  expect(y('plain')).toBe(frame.bottom + 32)
  expect(saved().plain!.displaced).toBeUndefined()
  const dropped = saved()
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  await settle()
  // Nothing returns into the frame's place, so nothing is reshuffled.
  expect(saved().plain).toEqual(dropped.plain)
  expect([y('total'), y('indexed')]).toEqual([600, 700])
  undo.undo()
  await settle()
  expect(saved()).toEqual(dropped)
  undo.undo()
  await settle()
  expect(saved()).toEqual(opened)
})

test('a frame only opened and closed leaves every node’s metadata as it was', async () => {
  const { store, nodeId, saved } = await setup({ total: 100, indexed: 164, plain: 520 })
  const initial = saved()
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  await settle()
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  await settle()
  expect(saved()).toEqual({ ...initial, host: saved().host })
  expect(saved().host!.position).toEqual(initial.host!.position)
  expect(saved().host!.displaced).toBeUndefined()
})

/** @file A line of a function frame with its arguments in rows: the room its edges' lanes need. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { PortViewInstance } from '$/providers/openedProjects/graph/graph'
import type { ArgumentRow } from '@/providers/argumentRow'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'
import { nextTick, ref, shallowRef } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        first = prices.join item
        second = first.take 5
        second
    result
`
function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  host: rangeOf(`prices.map item->
        first = prices.join item
        second = first.take 5
        second`),
  first: rangeOf('prices.join item'),
  second: rangeOf('first.take 5'),
} satisfies Record<string, SourceRange>

/** The frame open, its first line saved close to the frame's left edge. */
async function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 0 })
      const place = (name: 'first' | 'second', x: number, y: number) => {
        const metadata = mod.get(id(name)).mutableNodeMetadata()
        metadata.set('position', { x, y, inFrame: true })
        metadata.set('argumentRows', true)
      }
      place('first', 2, 60)
      place('second', 2, 140)
    },
    true,
  )
  const { store, nodeId, mod, id } = ctx
  for (const name of ['host', 'first', 'second'] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  let item: Ast.AstId | undefined
  Ast.visitRecursive(mod.get(id('first')), (ast) => {
    if (ast instanceof Ast.Ident && ast.code() === 'item') item = ast.id
  })
  assert(item != null)
  const port = item
  /** What the widgets report of the `item` argument, on a line of its own. */
  const row = ref<ArgumentRow | undefined>({ id: port, entryY: 44 })
  store.addPortInstance(
    port,
    new PortViewInstance(
      shallowRef(new Rect(Vec2.Zero, new Vec2(20, 24))),
      ref(undefined),
      nodeId('first'),
      () => Ok(),
      row,
    ),
  )
  await nextTick()
  const x = (name: 'first' | 'second') =>
    store.db.nodeIdToNode.get(nodeId(name))!.position.x -
    store.openFrames.get(nodeId('host'))!.layout.contentOrigin.x
  const saved = (name: 'first' | 'second') => mod.get(id(name)).nodeMetadata.get('position')?.x
  return { ...ctx, row, x, saved }
}

test('a line with a connected row stands clear of the frame’s edge while it is in rows', async () => {
  const { store, nodeId, row, x, saved } = await setup()
  expect(x('first')).toBe(26)
  expect(x('second')).toBe(2)
  expect(saved('first')).toBe(2)
  expect(store.rowLane(nodeId('first'), row.value!.id)).toBe(0)
  // On one line again, its edge comes from above.
  row.value = undefined
  await nextTick()
  expect(x('first')).toBe(2)
  expect(saved('first')).toBe(2)
})

test('an edge dragged over a row has its lane, and moves nothing until it is dropped', async () => {
  const { store, nodeId, mod, id, x } = await setup()
  let literal: Ast.AstId | undefined
  Ast.visitRecursive(mod.get(id('second')), (ast) => {
    if (ast instanceof Ast.NumericLiteral) literal = ast.id
  })
  assert(literal != null)
  store.addPortInstance(
    literal,
    new PortViewInstance(
      shallowRef(new Rect(Vec2.Zero, new Vec2(20, 24))),
      ref(undefined),
      nodeId('second'),
      () => Ok(),
      ref<ArgumentRow | undefined>({ id: literal, entryY: 44 }),
    ),
  )
  await nextTick()
  expect(x('second')).toBe(2)
  store.draggedOverPort = literal
  await nextTick()
  expect(store.rowLane(nodeId('second'), literal)).toBe(0)
  expect(x('second')).toBe(2)
})

test('a drag of a shifted line starts where it is drawn and saves where it is dropped', async () => {
  const { store, nodeId, x, saved } = await setup()
  const first = nodeId('first')
  const position = () => store.db.nodeIdToNode.get(first)!.position
  const start = position()
  // Dragged nowhere: nothing is written.
  store.startNodesDrag([first])
  await nextTick()
  expect(position()).toEqual(start)
  store.endNodesDrag([])
  await nextTick()
  expect(saved('first')).toBe(2)
  // Dragged left, into the room of the lanes: under the pointer until it is dropped.
  store.startNodesDrag([first])
  const dropped = start.add(new Vec2(-20, 30))
  store.dragNodePositions([[first, dropped]])
  await nextTick()
  expect(position()).toEqual(dropped)
  store.endNodesDrag([[first, dropped]])
  await nextTick()
  expect(saved('first')).toBe(6)
  expect(x('first')).toBe(26)
})

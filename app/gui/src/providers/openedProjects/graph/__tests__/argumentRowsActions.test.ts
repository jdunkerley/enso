/** @file Opening and closing argument rows: which nodes, what is written, and undo. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { ARGUMENT_ROWS_KEY } from '$/providers/openedProjects/graph/argumentRows'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import type { Identifier } from '@/util/qualifiedName'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item.scale 2
        gross.round 1
    joined = prices.join (prices.take 3) 'left'
    other = prices.take 5
    plain = 42
    plain
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  host: rangeOf(`prices.map item->
        gross = item.scale 2
        gross.round 1`),
  gross: rangeOf('item.scale 2'),
  round: rangeOf('gross.round 1'),
  joined: rangeOf("prices.join (prices.take 3) 'left'"),
  nested: rangeOf('prices.take 3'),
  other: rangeOf('prices.take 5'),
  plain: rangeOf('42'),
} satisfies Record<string, SourceRange>
type Name = keyof typeof spans

function setup(frameOpen = false) {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: frameOpen, call: 1 },
    (mod, id) => {
      for (const [index, name] of (['host', 'joined', 'other', 'plain'] as const).entries())
        mod
          .get(id(name))
          .mutableNodeMetadata()
          .set('position', { x: 0, y: 400 * index })
    },
    true,
  )
  const { store, nodeId, module, mod } = ctx
  assert('doc' in module)
  const undo = module.undoManager.manager
  // What the widgets report: which calls show an argument.
  for (const name of ['host', 'gross', 'round', 'joined', 'other'] as const)
    store.nodeShowsArguments.set(nodeId(name), true)
  for (const name of Object.keys(spans) as Name[])
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  const isOpen = (name: Name) => store.db.nodeIdToNode.get(nodeId(name))?.argumentRows
  const ids = (...names: Name[]): NodeId[] => names.map((name) => nodeId(name))
  const callMetadata = () => mod.get(ctx.id('nested')).widgetsMetadata()
  return { ...ctx, undo, isOpen, ids, callMetadata }
}

test('only a node that shows an argument, with no function frame hanging from it, can open', async () => {
  const closedFrame = setup()
  const { store, nodeId } = closedFrame
  expect(store.canOpenRows(nodeId('joined'))).toBe(true)
  expect(store.canOpenRows(nodeId('plain'))).toBe(false)
  expect(store.canOpenRows(nodeId('host'))).toBe(true)
  const openFrame = setup(true)
  await nextTick()
  expect(openFrame.store.canOpenRows(openFrame.nodeId('host'))).toBe(false)
  // A line of the frame can.
  expect(openFrame.store.canOpenRows(openFrame.nodeId('gross'))).toBe(true)
})

test('an open node can close though its call shows no argument any more', async () => {
  const { store, nodeId, ids, isOpen } = setup()
  store.setArgumentRows(ids('joined'), true)
  await nextTick()
  store.nodeShowsArguments.set(nodeId('joined'), false)
  expect(store.canOpenRows(nodeId('joined'))).toBe(true)
  store.setArgumentRows(ids('joined'), false)
  await nextTick()
  expect(isOpen('joined')).toBe(false)
})

test('of mixed nodes all open, then all close; the others are left alone', async () => {
  const { store, ids, isOpen } = setup()
  store.setArgumentRows(ids('joined'), true)
  await nextTick()
  const selected = ids('joined', 'other', 'plain')
  store.toggleArgumentRows(selected)
  await nextTick()
  expect([isOpen('joined'), isOpen('other'), isOpen('plain')]).toEqual([true, true, false])
  store.toggleArgumentRows(selected)
  await nextTick()
  expect([isOpen('joined'), isOpen('other'), isOpen('plain')]).toEqual([false, false, false])
})

test('one undo takes back opening several nodes, and closing leaves no key behind', async () => {
  const { store, undo, ids, id, mod, isOpen } = setup()
  store.setArgumentRows(ids('joined', 'other'), true)
  await nextTick()
  expect([isOpen('joined'), isOpen('other')]).toEqual([true, true])
  undo.undo()
  await nextTick()
  expect([isOpen('joined'), isOpen('other')]).toEqual([false, false])
  undo.redo()
  await nextTick()
  store.setArgumentRows(ids('joined', 'other'), false)
  await nextTick()
  expect(mod.get(id('joined')).nodeMetadata.get('argumentRows')).toBeUndefined()
})

test('opening a node that is open writes nothing', async () => {
  const { store, undo, ids } = setup()
  store.setArgumentRows(ids('joined'), true)
  await nextTick()
  const steps = undo.undoStack.length
  undo.stopCapturing()
  store.setArgumentRows(ids('joined'), true)
  store.setArgumentRows(ids('plain'), true)
  await nextTick()
  expect(undo.undoStack).toHaveLength(steps)
})

test('a nested call saves its state once it was opened, and undo brings each back', async () => {
  const { store, undo, nodeId, id, callMetadata } = setup()
  store.setCallRows(nodeId('joined'), id('nested'), true)
  await nextTick()
  expect(callMetadata().get(ARGUMENT_ROWS_KEY)).toEqual({ open: true })
  undo.stopCapturing()
  store.setCallRows(nodeId('joined'), id('nested'), false)
  await nextTick()
  expect(callMetadata().get(ARGUMENT_ROWS_KEY)).toEqual({ open: false })
  undo.undo()
  await nextTick()
  expect(callMetadata().get(ARGUMENT_ROWS_KEY)).toEqual({ open: true })
  undo.undo()
  await nextTick()
  expect(callMetadata().has(ARGUMENT_ROWS_KEY)).toBe(false)
})

test('a nested call keeps its state when an argument is written into it', async () => {
  const { store, module, mod, nodeId, id } = setup()
  store.setCallRows(nodeId('joined'), id('nested'), true)
  await nextTick()
  module.edit((edit: Ast.MutableModule) => {
    edit
      .get(id('nested'))
      .updateValue((call) =>
        Ast.App.new(
          edit,
          call as Ast.Owned<Ast.MutableExpression>,
          'on' as Identifier,
          Ast.parseExpression('1', edit)!,
        ),
      )
    return { ok: true, value: undefined }
  })
  await nextTick()
  let open = 0
  Ast.visitRecursive(mod.root()!, (ast) => {
    if (ast.code() === 'prices.take 3 on=1' && ast.widgetMetadata(ARGUMENT_ROWS_KEY)) open++
  })
  expect(open).toBe(1)
})

test('a line of a frame with no saved place is drawn where it was, and saved there', async () => {
  const { store, nodeId, ids, isOpen, mod, id } = setup(true)
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await nextTick()
  const at = (name: Name) => store.db.nodeIdToNode.get(nodeId(name))!.position
  const before = { gross: at('gross'), round: at('round') }
  store.setArgumentRows(ids('gross'), true)
  await nextTick()
  expect(isOpen('gross')).toBe(true)
  expect(at('gross')).toEqual(before.gross)
  expect(at('round')).toEqual(before.round)
  // The file keeps a node's metadata only with its position.
  expect(mod.get(id('gross')).nodeMetadata.get('position')?.inFrame).toBe(true)
})

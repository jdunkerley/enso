/** @file The saved state of a node's argument rows, as the graph database shows it. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import type { Identifier } from '@/util/qualifiedName'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const EXPRESSION = 'orders.join customers'

function setup(prepare?: (metadata: Ast.MutableNodeMetadata) => void) {
  const code = `main =\n    orders = 1\n    customers = 2\n    joined = ${EXPRESSION}\n    joined\n`
  const from = code.indexOf(EXPRESSION)
  const spans = { call: SourceRange.unsafeFromBounds(from, from + EXPRESSION.length) }
  const ctx = setupFrameStore(
    code,
    spans,
    'call',
    undefined,
    (mod, id) => {
      const metadata = mod.get(id('call')).mutableNodeMetadata()
      metadata.set('position', { x: 0, y: 100 })
      prepare?.(metadata)
    },
    true,
  )
  assert('doc' in ctx.module)
  const undo = new Y.UndoManager([ctx.module.doc.getMap('nodes')])
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  const node = () => {
    const found = [...ctx.store.db.nodeIdToNode.values()].find(
      (node) => node.pattern?.code() === 'joined',
    )
    assert(found != null)
    return found
  }
  const setRows = (open: true | undefined) => {
    ctx.module.batchEdits(() => {
      ctx.module.mutableNodeMetadata(node().rootExpr.id)!.set('argumentRows', open)
    })
    return nextTick()
  }
  return { ...ctx, undo, node, setRows }
}

test('a node is on one line unless its metadata says otherwise', async () => {
  expect(setup().node().argumentRows).toBe(false)
  expect(setup((metadata) => metadata.set('argumentRows', true)).node().argumentRows).toBe(true)
})

test('writing the key shows on the node, and undoing the first write clears it', async () => {
  const { undo, node, setRows } = setup()
  await setRows(true)
  expect(node().argumentRows).toBe(true)
  undo.undo()
  await nextTick()
  expect(node().argumentRows).toBe(false)
  undo.redo()
  await nextTick()
  expect(node().argumentRows).toBe(true)
  await setRows(undefined)
  expect(node().argumentRows).toBe(false)
})

test('one undo of an argument written and the node opened closes the node again', async () => {
  const { module, undo, node, setRows } = setup()
  // Both within one undo step: the undo brings the old root expression back, and reports no change
  // of its metadata, since nothing was written to it.
  module.edit((edit: Ast.MutableModule) => {
    edit
      .getVersion(node().rootExpr)
      .updateValue((call) =>
        Ast.App.new(edit, call, 'on' as Identifier, Ast.parseExpression("'id'", edit)!),
      )
    return Ok()
  })
  await nextTick()
  await setRows(true)
  expect(node().argumentRows).toBe(true)
  undo.undo()
  await nextTick()
  expect(node().rootExpr.code()).toBe(EXPRESSION)
  expect(node().rootExpr.nodeMetadata.get('argumentRows')).toBeUndefined()
  expect(node().argumentRows).toBe(false)
})

test('an open node stays open when an argument is written into its call', async () => {
  const { module, node, setRows } = setup()
  await setRows(true)
  module.edit((edit: Ast.MutableModule) => {
    edit
      .getVersion(node().rootExpr)
      .updateValue((call) =>
        Ast.App.new(edit, call, 'on' as Identifier, Ast.parseExpression("'id'", edit)!),
      )
    return Ok()
  })
  await nextTick()
  expect(node().argumentRows).toBe(true)
})

/**
 * @file An edge whose end was lifted to open the component browser: it is disconnected when the
 * browser is done only while it is still the connection that was lifted.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const HOST = `prices.map item->
        gross = item * 2
        gross.round`
const CODE = `main =
    prices = [1, 2]
    a = 111
    ab = 222
    b = a + 1
    result = ${HOST}
    result

other =
    c = 1
    c
`

function spanOf(text: string) {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

/** A live store over {@link CODE}, its frame open, with the edges into `b` and into the returned line. */
async function setup() {
  const ctx = setupFrameStore(
    CODE,
    { host: spanOf(HOST), a: spanOf('111'), b: spanOf('a + 1'), round: spanOf('gross.round') },
    'host',
    { open: true, call: 1 },
    undefined,
    true,
  )
  await nextTick()
  const { store, mod, module } = ctx
  /** The connected edge into the port of `node` whose code is `code`. */
  const edgeInto = (node: NodeId, code: string) => {
    const edges = store.connectedEdges.filter(
      (edge) =>
        store.getPortNodeId(edge.target) === node &&
        mod.tryGet(edge.target as Ast.AstId)?.code() === code,
    )
    return edges.length === 1 ? edges[0] : undefined
  }
  /** Another edit of the module, as the code editor makes one: the text changes, ids are kept. */
  const typed = async (from: string, to: string) => {
    module.edit((edit: Ast.MutableModule) => {
      const root = edit.root()!
      root.syncToCode(root.code().replace(from, to))
      return Ok()
    })
    await nextTick()
  }
  /** What the component browser does when it is done: commit and cancel disconnect alike. */
  const done = () => {
    const lifted = store.takeLiftedEdge()
    if (lifted == null) return 'none'
    let disconnected = false
    module.edit((edit: Ast.MutableModule) => {
      disconnected = store.disconnectLiftedEdgeIn(lifted, edit)
      return Ok()
    })
    return disconnected ? 'disconnected' : 'skipped'
  }
  const code = () => mod.root()!.code()
  return { ...ctx, edgeInto, typed, done, code }
}

test('a lifted edge is not drawn, and is disconnected when the browser is done', async () => {
  const { store, nodeId, edgeInto, done, code } = await setup()
  const edge = edgeInto(nodeId('b'), 'a')
  assert(edge != null)
  store.liftEdge(edge)
  expect(edgeInto(nodeId('b'), 'a')).toBeUndefined()
  expect(done()).toBe('disconnected')
  expect(code()).toContain('    b = _ + 1\n')
  expect(store.liftedEdge).toBeUndefined()
})

test('a port whose code was changed since the drop is not disconnected: the new value stays', async () => {
  const { store, mod, nodeId, edgeInto, typed, done, code } = await setup()
  const edge = edgeInto(nodeId('b'), 'a')
  assert(edge != null)
  store.liftEdge(edge)
  // In the code editor: the identifier keeps its id, its code is another.
  await typed('b = a + 1', 'b = ab + 1')
  expect(mod.tryGet(edge.target as Ast.AstId)?.code()).toBe('ab')
  expect(done()).not.toBe('disconnected')
  expect(code()).toContain('    b = ab + 1\n')
})

test('a port that reads another value of the same name since the drop is not disconnected', async () => {
  const { store, mod, nodeId, edgeInto, typed, done, code } = await setup()
  const edge = edgeInto(nodeId('b'), 'a')
  assert(edge != null)
  store.liftEdge(edge)
  await typed('    b = a + 1', '    a = 222\n    b = a + 1')
  expect(mod.tryGet(edge.target as Ast.AstId)?.code()).toBe('a')
  expect(done()).not.toBe('disconnected')
  expect(code()).toContain('    b = a + 1\n')
})

test('a newer connection into the port is drawn while the browser is open', async () => {
  const { store, nodeId, edgeInto, typed } = await setup()
  const edge = edgeInto(nodeId('b'), 'a')
  assert(edge != null)
  store.liftEdge(edge)
  await typed('b = a + 1', 'b = ab + 1')
  expect(edgeInto(nodeId('b'), 'ab')).toBeDefined()
})

test('the lifted edge is dropped when its node is deleted: a later browser disconnects nothing', async () => {
  const { store, nodeId, edgeInto, done, code } = await setup()
  const edge = edgeInto(nodeId('b'), 'a')
  assert(edge != null)
  store.liftEdge(edge)
  await store.deleteNodes([nodeId('b')])
  await nextTick()
  expect(store.liftedEdge).toBeUndefined()
  const before = code()
  expect(done()).toBe('none')
  expect(code()).toBe(before)
})

test('the lifted edge of a frame’s line is dropped when the frame is closed', async () => {
  const { store, nodeId, edgeInto, done, code } = await setup()
  const edge = edgeInto(nodeId('round'), 'gross')
  assert(edge != null)
  store.liftEdge(edge)
  expect(store.liftedEdge).toBeDefined()
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  await nextTick()
  await nextTick()
  expect(store.liftedEdge).toBeUndefined()
  const before = code()
  expect(done()).toBe('none')
  expect(code()).toBe(before)
})

test('a lifted edge of a frame’s line is disconnected like any when the browser is done', async () => {
  const { store, nodeId, edgeInto, done, code } = await setup()
  const edge = edgeInto(nodeId('round'), 'gross')
  assert(edge != null)
  store.liftEdge(edge)
  expect(done()).toBe('disconnected')
  expect(code()).toContain('        _.round\n')
})

test('the lifted edge is dropped when the method is left', async () => {
  const { store, nodeId, edgeInto, executionContext, done } = await setup()
  const edge = edgeInto(nodeId('b'), 'a')
  assert(edge != null)
  store.liftEdge(edge)
  const top = executionContext.getStackTop()
  executionContext.getStackTop = () => ({
    ...top,
    methodPointer: { ...top.methodPointer, name: 'other' as never },
  })
  await nextTick()
  await nextTick()
  expect(store.liftedEdge).toBeUndefined()
  expect(done()).toBe('none')
})

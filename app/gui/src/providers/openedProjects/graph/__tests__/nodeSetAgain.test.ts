/**
 * @file The trees of a graph node when another client sets one of them again under its id, as the
 * GUI and the ydoc server do when both repair a merged module at once (Note [One Owner For Each
 * Node] in `ydoc-shared/src/ast/ownership.ts`). The module has another `Y.Map` for it then: an `Ast`
 * from before reads the old one, which no later edit changes.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { Node } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { computed, nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import * as Y from 'yjs'

const CODE = `main =
    price = 1
    result = prices.map item->
        gross = item * 2
        gross.round
    result
`
const CALL = CODE.slice(CODE.indexOf('prices.map'), CODE.indexOf('round') + 'round'.length)

function setup() {
  const from = CODE.indexOf(CALL)
  const spans = { host: SourceRange.unsafeFromBounds(from, from + CALL.length) }
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 }, undefined, true)
  const { module, mod, store } = ctx
  assert('doc' in module)
  const { doc } = module
  /** The node whose line starts with `name`: a line of the method, or of the frame's body. */
  const node = (name: string): Node => {
    const found = [...store.db.nodeIdToNode.values()].find(
      ({ pattern }) => pattern?.code() === name,
    )
    assert(found != null)
    return found
  }
  /**
   * Another client sets the tree again, with the same content. What refers to it is not set again:
   * where both clients did that, a later edit of one of them has replaced it.
   */
  const setAgain = async (id: Ast.AstId) => {
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const nodes = other.getMap<Y.Map<unknown>>('nodes')
    nodes.set(id, nodes.get(id)!.clone())
    const before = doc.getMap('nodes').get(id)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'provider')
    expect(doc.getMap('nodes').get(id)).not.toBe(before)
    await nextTick()
  }
  const typeCode = async (from: string, to: string) => {
    module.edit((edit: Ast.MutableModule) => edit.syncToCode(edit.root()!.code().replace(from, to)))
    await nextTick()
    expect(mod.root()!.code()).toContain(to)
  }
  return { node, setAgain, typeCode, store }
}

test.each(['outerAst', 'pattern', 'rootExpr', 'innerExpr'] as const)(
  'the %s of a node follows the edits made after it was set again',
  async (field) => {
    for (const { name, from, to } of [
      { name: 'price', from: 'price = 1', to: 'price = 7' },
      { name: 'gross', from: 'item * 2', to: 'item * 8' },
      { name: 'result', from: 'gross.round', to: 'gross.floor' },
    ]) {
      const { node, setAgain, typeCode } = setup()
      const codeOf = (tree: 'outerAst' | 'innerExpr') =>
        computed(() => node(name)[tree].code()).value
      const code = node(name).outerAst.code()
      await setAgain(node(name)[field]!.id)
      expect(node(name).outerAst.code()).toBe(code)
      expect(node(name)[field]!.id).toBeDefined()
      await typeCode(from, to)
      expect(codeOf('outerAst')).toContain(to.split(' = ').at(-1))
      expect(codeOf('innerExpr')).toContain(to.split(' = ').at(-1))
    }
  },
)

test('the frame of a node is there after its function was set again, and follows its edits', async () => {
  const { node, setAgain, typeCode, store } = setup()
  const frame = () =>
    [...store.db.nodeIds()].map((id) => store.db.getNodeFrame(id)).find((found) => found != null)
  expect(frame()?.body.map(({ expression }) => expression.code())).toEqual([
    'item * 2',
    'gross.round',
  ])
  await setAgain(frame()!.lambda.id)
  await setAgain(node('result').innerExpr.id)
  await typeCode('gross.round', 'gross.floor')
  expect(frame()?.body.map(({ expression }) => expression.code())).toEqual([
    'item * 2',
    'gross.floor',
  ])
})

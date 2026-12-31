/**
 * @file What a graph store lets go of: itself, when its scope is stopped (a project closed), and the nodes
 * that are removed while it is open.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import type { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterAll, expect, onTestFinished, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

setFlagsFromString('--expose-gc')
const collectGarbage: () => void = runInNewContext('gc')
afterAll(() => setFlagsFromString('--no-expose-gc'))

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
  host: rangeOf('prices.map item->\n        gross = item * 2\n        gross.round'),
  gross: rangeOf('item * 2'),
  after: rangeOf('42'),
}
function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: false, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 100 })
      mod.get(id('after')).mutableNodeMetadata().set('position', { x: 0, y: 300 })
    },
    true,
  )
  for (const name of ['host', 'gross', 'after'] as const)
    ctx.store.nodeBareSizes.set(ctx.nodeId(name), new Vec2(160, 32))
  return ctx
}
type Ctx = ReturnType<typeof setup>

const write = ({ mod }: Ctx, code: string) =>
  mod.transact(() => (mod.root() as Ast.MutableBodyBlock).syncToCode(code))
const valueOf = (ctx: Ctx, name: keyof typeof spans, type: 'Pending' | 'Value') =>
  ctx.registry.db.set(ctx.eid(name), {
    typeInfo: undefined,
    methodCall: undefined,
    payload: { type },
    profilingInfo: [],
    evaluationId: 1,
  })

const BEFORE_CLOSING: Record<string, (ctx: Ctx) => unknown> = {
  'as it was opened': () => {},
  'with a function frame open': (ctx) =>
    ctx.store.setNodeFrame(ctx.nodeId('host'), { open: true, call: 1 }),
  'with a node added': (ctx) => write(ctx, CODE.replace('after = 42', 'added = 7\n    after = 42')),
  'with a node removed': (ctx) =>
    write(ctx, CODE.replace('    after = 42\n    after\n', '    result\n')),
  'in a method that is gone': (ctx) => write(ctx, 'x = 1\n'),
  'while the engine answers': (ctx) => valueOf(ctx, 'after', 'Pending'),
}

test.each(Object.entries(BEFORE_CLOSING))('a store closed %s is let go', async (_, act) => {
  // The document, the registry and the rest of the project outlive the store here.
  const kept: unknown[] = []
  async function openAndClose() {
    const ctx = setup()
    await nextTick()
    await act(ctx)
    await nextTick()
    ctx.scope.stop()
    // What is still on its way.
    valueOf(ctx, 'after', 'Value')
    write(ctx, CODE.replace('42', '43'))
    await nextTick()
    kept.push(ctx.registry, ctx.mod, ctx.module)
    return new WeakRef(ctx.store.db)
  }
  const stores = []
  for (let i = 0; i < 3; i++) stores.push(await openAndClose())
  // The window keeps the last store, for the browser tests (`_mockExpressionUpdate`).
  setup().scope.stop()
  // Mocks keep what they were called with.
  vi.clearAllMocks()
  await new Promise((resolve) => setTimeout(resolve))
  collectGarbage()
  expect(stores.map((store) => store.deref() != null)).toEqual([false, false, false])
  expect(kept).toHaveLength(9)
})

test('nodes that are removed are let go while the store is open', async () => {
  const ctx = setup()
  onTestFinished(() => ctx.scope.stop())
  const { db } = ctx.store
  await nextTick()
  const removed: WeakRef<object>[] = []
  /** Read what is worked out for each node, and forget it. */
  const note = (name: string) => {
    const id = db.getIdentDefiningNode(name)
    assert(id != null)
    db.getNodeFrame(id)
    db.nodeDependents.lookup(id)
    db.connections.lookup(db.getNodeFirstOutputPort(id) as Ast.AstId)
    removed.push(new WeakRef(db.nodeIdToNode.getUntracked(id)!))
  }
  for (let i = 0; i < 3; i++) {
    write(ctx, CODE.replace('after = 42', `added${i} = ${i}\n    after = 42`))
    await nextTick()
    note(`added${i}`)
  }
  // One that was there from the start.
  note('after')
  write(ctx, CODE.replace('    after = 42\n    after\n', '    result\n'))
  await nextTick()
  vi.clearAllMocks()
  await new Promise((resolve) => setTimeout(resolve))
  collectGarbage()
  expect(removed.map((node) => node.deref() != null)).toEqual([false, false, false, false])
})

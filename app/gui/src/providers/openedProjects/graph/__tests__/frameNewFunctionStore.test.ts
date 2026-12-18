/**
 * @file `createNodeFrame`: the lambda written into a node's call and its frame, open, are one edit
 * and one undo step, and the frame's state is not dropped as that of a node without a lambda.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { FRAME_METADATA_SETTLE_MS } from '$/providers/openedProjects/graph/staleFrameMetadata'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map
    result
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = { host: rangeOf('prices.map') } satisfies Record<string, SourceRange>

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    undefined,
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 100 }),
    true,
  )
  // The host is drawn: it has a size, so its frame can be laid out.
  ctx.store.nodeBareSizes.set(ctx.nodeId('host'), new Vec2(160, 32))
  assert('doc' in ctx.module)
  // The app's undo manager: the module's `nodes` map, the user's actions (`ModuleStore`).
  const undo = new Y.UndoManager([ctx.module.doc.getMap('nodes')])
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  /** The node of the line `result = …`, whatever its expression is now. */
  const host = () => {
    const nodes = [...ctx.store.db.nodeIdToNode.entries()].filter(
      ([, node]) => node.pattern?.code() === 'result',
    )
    expect(nodes).toHaveLength(1)
    return { id: nodes[0]![0], node: nodes[0]![1] }
  }
  const code = () => host().node.innerExpr.code()
  /** Write `item-> item` as the argument of the host's call, as a widget's update does. */
  const create = () =>
    ctx.store.createNodeFrame(host().id, (edit) => {
      edit
        .getVersion(host().node.innerExpr)
        .updateValue((call) =>
          Ast.App.new(edit, call, undefined, Ast.parseExpression('item-> item', edit)!),
        )
      return Ok()
    })
  return { ...ctx, undo, host, code, create }
}

test('the function and its open frame are written together, and one undo removes both', async () => {
  const { store, undo, host, code, create } = setup()
  await nextTick()
  expect(code()).toBe('prices.map')
  expect(host().node.frame).toBeUndefined()
  undo.stopCapturing()

  expect(create()).toEqual(Ok())
  await nextTick()
  expect(code()).toBe('prices.map item-> item')
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(store.db.getOpenNodeFrame(host().id)?.inputs.map((input) => input.name)).toEqual(['item'])
  expect(store.openFrames.has(host().id)).toBe(true)

  undo.undo()
  await nextTick()
  expect(code()).toBe('prices.map')
  expect(host().node.frame).toBeUndefined()
  expect(store.openFrames.size).toBe(0)

  undo.redo()
  await nextTick()
  expect(code()).toBe('prices.map item-> item')
  expect(host().node.frame).toEqual({ open: true, call: 1 })
})

test('the new frame is not cleared as the state of a node without a lambda', async () => {
  const { host, create } = setup()
  await nextTick()
  create()
  await nextTick()
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  await vi.advanceTimersByTimeAsync(FRAME_METADATA_SETTLE_MS * 3)
  await nextTick()
  expect(host().node.frame).toEqual({ open: true, call: 1 })
})

test('a write that fails leaves no frame and no function', async () => {
  const { store, host, code } = setup()
  await nextTick()
  const result = store.createNodeFrame(host().id, () => Err('refused'))
  expect(result).toMatchObject({ ok: false })
  await nextTick()
  expect(code()).toBe('prices.map')
  expect(host().node.frame).toBeUndefined()
})

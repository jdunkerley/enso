/**
 * @file A node's frame when its root expression is replaced: by a widget's write (the call becomes
 * the function of a new application), by an edit of the text (parentheses added or removed, an
 * argument deleted) and by an undo. The frame's state is the line's, whichever expression is its
 * root: an expression that was the root earlier must not bring back the state it had then.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import type { Identifier } from '@/util/qualifiedName'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function setup(expression: string, frame?: { open: boolean; call: number }) {
  const code = `main =\n    prices = [12.5, 8, 20]\n    result = ${expression}\n    result\n`
  const from = code.indexOf(expression)
  const spans = { host: SourceRange.unsafeFromBounds(from, from + expression.length) }
  const ctx = setupFrameStore(
    code,
    spans,
    'host',
    frame,
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 100 }),
    true,
  )
  assert('doc' in ctx.module)
  const undo = new NodesUndoManager(ctx.module.doc.getMap('nodes'))
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  /** The node of the line `result = …`, whatever its expression is now. */
  const host = () => {
    const nodes = [...ctx.store.db.nodeIdToNode.entries()].filter(
      ([, node]) => node.pattern?.code() === 'result',
    )
    expect(nodes).toHaveLength(1)
    return { id: nodes[0]![0], node: nodes[0]![1] }
  }
  ctx.store.nodeBareSizes.set(host().id, new Vec2(160, 32))
  /** The line's expression is retyped in the code editor (`CodeEditor/sync.ts`). */
  const typeExpression = async (text: string) => {
    ctx.module.edit(
      (edit: Ast.MutableModule) => {
        const now = edit.root()!.code()
        edit.syncToCode(now.replace(/result = .*\n/, `result = ${text}\n`))
        return Ok()
      },
      { origin: 'local:userAction:CodeEditor' },
    )
    await nextTick()
    expect(host().node.rootExpr.code()).toBe(text)
  }
  /** An argument is written after the call's arguments, as a widget's update writes it. */
  const writeArgument = async (name: string, value: string) => {
    ctx.module.edit((edit: Ast.MutableModule) => {
      edit
        .getVersion(host().node.rootExpr)
        .updateValue((call) =>
          Ast.App.new(edit, call, name as Identifier, Ast.parseExpression(value, edit)!),
        )
      return Ok()
    })
    await nextTick()
  }
  /** What the file holds for the line: the metadata of its root expression. */
  const saved = () => {
    const metadata = host().node.rootExpr.nodeMetadata
    return {
      frame: metadata.get('frame'),
      frameCall: metadata.get('frameCall'),
      frameSize: metadata.get('frameSize'),
    }
  }
  return { ...ctx, undo, host, typeExpression, writeArgument, saved }
}

test('a closed frame stays closed when the parentheses typed around its call are removed', async () => {
  const { store, host, typeExpression } = setup('prices.map item-> item', { open: true, call: 1 })
  await nextTick()
  expect(host().node.frame).toEqual({ open: true, call: 1 })

  await typeExpression('(prices.map item-> item)')
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  store.setNodeFrame(host().id, { open: false, call: 1 })
  await nextTick()
  expect(host().node.frame).toEqual({ open: false, call: 1 })

  // The call is the root again: it was open when it last was.
  await typeExpression('prices.map item-> item')
  expect(host().node.frame).toEqual({ open: false, call: 1 })
  expect(store.openFrames.size).toBe(0)
})

test('an open frame stays open when an argument written by a widget is deleted in the text', async () => {
  const { store, host, typeExpression, writeArgument, saved } = setup('prices.map (x-> x)', {
    open: false,
    call: 1,
  })
  await nextTick()
  await writeArgument('on_problems', '..Ignore')
  expect(host().node.rootExpr.code()).toBe('prices.map (x-> x) on_problems=..Ignore')
  // A widget's write on a node with a closed frame keeps it closed.
  expect(host().node.frame).toEqual({ open: false, call: 1 })
  expect(saved().frame?.open).toBe(false)

  store.setNodeFrame(host().id, { open: true, call: 1 })
  await nextTick()
  expect(host().node.frame).toEqual({ open: true, call: 1 })

  // The call without the argument is the root again: it was closed when it last was.
  await typeExpression('prices.map (x-> x)')
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(store.openFrames.has(host().id)).toBe(true)
})

test('a size the frame no longer has does not come back with a reused expression', async () => {
  const { store, host, typeExpression, saved } = setup('prices.map item-> item', {
    open: true,
    call: 1,
  })
  await nextTick()
  store.setNodeFrameSize(host().id, { width: 500, height: 400 })
  await nextTick()
  await typeExpression('(prices.map item-> item)')
  expect(host().node.frameSize).toEqual({ width: 500, height: 400 })
  store.setNodeFrameSize(host().id, undefined)
  await nextTick()
  expect(host().node.frameSize).toBeUndefined()

  await typeExpression('prices.map item-> item')
  expect(saved().frameSize).toBeUndefined()
  expect(host().node.frameSize).toBeUndefined()
})

test('an undo that brings an older root back gives the node every frame field of that root', async () => {
  const { store, undo, host, writeArgument, saved } = setup('prices.map (x-> x)', {
    open: true,
    call: 1,
  })
  await nextTick()
  undo.stopCapturing()
  await writeArgument('on_problems', '..Ignore')
  undo.stopCapturing()
  // A step through the calls is view state: it is not on the undo stack.
  store.setNodeFrame(host().id, { open: true, call: 3 })
  await nextTick()
  expect(host().node.frame).toEqual({ open: true, call: 3 })
  expect(host().node.frameCall).toBe(3)

  // The root without the argument comes back: it never had a `frameCall`.
  undo.undo()
  await nextTick()
  expect(host().node.rootExpr.code()).toBe('prices.map (x-> x)')
  expect(saved().frame?.open).toBe(true)
  expect(saved().frameCall).toBeUndefined()
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(host().node.frameCall).toBeUndefined()

  // The call the node holds is the one a later change of the open flag is read with.
  store.setNodeFrame(host().id, { open: false, call: 1 })
  await nextTick()
  expect(host().node.frame).toEqual({ open: false, call: 1 })
})

test('an undo that brings an older root back gives the node the frame size of that root', async () => {
  const { store, undo, host, writeArgument } = setup('prices.map (x-> x)', { open: true, call: 1 })
  await nextTick()
  undo.stopCapturing()
  await writeArgument('on_problems', '..Ignore')
  undo.stopCapturing()
  // The size given by resizing while the argument is there: saved on the root with the argument.
  store.setNodeFrameSize(host().id, { width: 500, height: 400 })
  await nextTick()
  expect(host().node.frameSize).toEqual({ width: 500, height: 400 })
  undo.undo()
  await nextTick()
  undo.undo()
  await nextTick()
  expect(host().node.rootExpr.code()).toBe('prices.map (x-> x)')
  expect(host().node.frameSize).toBeUndefined()
})

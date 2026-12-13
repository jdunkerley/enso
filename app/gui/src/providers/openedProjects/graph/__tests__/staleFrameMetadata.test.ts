/** @file The `frame` metadata of a node is dropped once the node has held no lambda for a while. */
import type { GraphDb, NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import { hasSyntaxError } from '@/util/ast/syntax'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowReactive } from 'vue'
import { FRAME_METADATA_SETTLE_MS, useStaleFrameMetadata } from '../staleFrameMetadata'

const HOST = 'host' as NodeId

/** A graph database of one node, `HOST`, whose lambda (and so its frame) the test adds and removes. */
function setup(
  code: string,
  meta: {
    frame?: { open: boolean; call: number }
    frameCall?: number
    frameSize?: { width: number; height: number }
  } = {
    frame: { open: true, call: 3 },
  },
) {
  const outerAst = Ast.parseExpression(code)!
  const node = shallowReactive({
    frame: meta.frame as { open: boolean; call: number } | undefined,
    frameCall: meta.frameCall as number | undefined,
    frameSize: meta.frameSize,
    frameHost: undefined,
    outerAst,
  })
  const nodeIdToNode = reactive(new Map([[HOST, node]]))
  const frames = reactive(new Set<NodeId>([HOST]))
  const unreadable = reactive(new Set<NodeId>())
  const db = {
    nodeIdToNode,
    getNodeFrame: (id: NodeId) => (frames.has(id) ? ({} as never) : undefined),
    isNodeFrameStale: (id: NodeId) => unreadable.has(id),
  } as unknown as Pick<GraphDb, 'nodeIdToNode' | 'getNodeFrame' | 'isNodeFrameStale'>
  const clear = vi.fn()
  const scope = effectScope()
  scope.run(() => useStaleFrameMetadata(db, clear))
  /** The node's code changes to `text`, which holds a lambda or not. */
  const edit = async (text: string, lambda: boolean) => {
    node.outerAst = Ast.parseExpression(text)!
    if (lambda) frames.add(HOST)
    else frames.delete(HOST)
    await nextTick()
  }
  /** The node's frame cannot be read (or can again). */
  const setUnreadable = async (value: boolean) => {
    if (value) unreadable.add(HOST)
    else unreadable.delete(HOST)
    await nextTick()
  }
  return { clear, edit, scope, setUnreadable }
}

describe('useStaleFrameMetadata', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  test('clears the metadata once the node has held no lambda for a while', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map item', false)
    await vi.advanceTimersByTimeAsync(FRAME_METADATA_SETTLE_MS - 100)
    expect(clear).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(clear).toHaveBeenCalledExactlyOnceWith([HOST])
  })

  test('never clears while the frame cannot be read, and clears once it reads fine and holds no lambda', async () => {
    const { clear, edit, setUnreadable } = setup('prices.map item-> item * 2')
    await edit('prices.map item', false)
    await setUnreadable(true)
    await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
    expect(clear).not.toHaveBeenCalled()
    await setUnreadable(false)
    await vi.advanceTimersByTimeAsync(2 * FRAME_METADATA_SETTLE_MS)
    expect(clear).toHaveBeenCalledOnce()
  })

  test('clears a saved call that undo left without its open flag', async () => {
    // Undo removed `frame` and left `frameCall`, which is off the undo stack.
    const { clear, edit } = setup('prices.map item-> item * 2', { frameCall: 3 })
    await edit('prices.map item', false)
    await vi.advanceTimersByTimeAsync(2 * FRAME_METADATA_SETTLE_MS)
    expect(clear).toHaveBeenCalledExactlyOnceWith([HOST])
  })

  test('clears the size the user gave a frame with the lambda it was given for', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2', {
      frameSize: { width: 400, height: 300 },
    })
    await edit('prices.map item', false)
    await vi.advanceTimersByTimeAsync(2 * FRAME_METADATA_SETTLE_MS)
    expect(clear).toHaveBeenCalledExactlyOnceWith([HOST])
  })

  test('keeps it when the lambda is removed and typed back within the delay', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map item', false)
    await vi.advanceTimersByTimeAsync(300)
    await edit('prices.map item-> item * 2', true)
    await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
    expect(clear).not.toHaveBeenCalled()
  })

  test('counts the delay from the last change', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map item', false)
    await vi.advanceTimersByTimeAsync(FRAME_METADATA_SETTLE_MS - 100)
    await edit('prices.map ite', false)
    await vi.advanceTimersByTimeAsync(FRAME_METADATA_SETTLE_MS - 100)
    expect(clear).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(clear).toHaveBeenCalledOnce()
  })

  test('keeps it while the lambda has lost only its parameter (a rename), and the frame is back with it', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map -> item * 2', false)
    await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
    expect(clear).not.toHaveBeenCalled()
    await edit('prices.map element-> item * 2', true)
    await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
    expect(clear).not.toHaveBeenCalled()
  })

  test('a lambda deeper in a different argument is no lambda argument: the frame metadata is cleared', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map (others.map (x -> x))', false)
    await vi.advanceTimersByTimeAsync(2 * FRAME_METADATA_SETTLE_MS)
    expect(clear).toHaveBeenCalledExactlyOnceWith([HOST])
  })

  test('a "->" inside a text literal is no lambda: the frame metadata is cleared', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map "->"', false)
    await vi.advanceTimersByTimeAsync(2 * FRAME_METADATA_SETTLE_MS)
    expect(clear).toHaveBeenCalledExactlyOnceWith([HOST])
  })

  test('keeps it while the expression has a syntax error, and clears it once that is fixed', async () => {
    const { clear, edit } = setup('prices.map item-> item * 2')
    await edit('prices.map (item', false)
    expect(hasSyntaxError(Ast.parseExpression('prices.map (item')!)).toBe(true)
    await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
    expect(clear).not.toHaveBeenCalled()
    await edit('prices.map item', false)
    await vi.advanceTimersByTimeAsync(2 * FRAME_METADATA_SETTLE_MS)
    expect(clear).toHaveBeenCalledOnce()
  })

  test('does not clear after the scope is stopped', async () => {
    const { clear, edit, scope } = setup('prices.map item-> item * 2')
    await edit('prices.map item', false)
    scope.stop()
    await vi.advanceTimersByTimeAsync(10 * FRAME_METADATA_SETTLE_MS)
    expect(clear).not.toHaveBeenCalled()
  })
})

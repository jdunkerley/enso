/** @file The `frame` metadata of a node is dropped once the node has held no lambda for a while. */
import type { GraphDb, NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import { hasSyntaxError } from '@/util/ast/syntax'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowReactive } from 'vue'
import { FRAME_METADATA_SETTLE_MS, useStaleFrameMetadata } from '../staleFrameMetadata'

const HOST = 'host' as NodeId

/** A graph database of one node, `HOST`, whose lambda (and so its frame) the test adds and removes. */
function setup(code: string) {
  const outerAst = Ast.parseExpression(code)!
  const node = shallowReactive({
    frame: { open: true, call: 3 } as { open: boolean; call: number } | undefined,
    frameHost: undefined,
    outerAst,
  })
  const nodeIdToNode = reactive(new Map([[HOST, node]]))
  const frames = reactive(new Set<NodeId>([HOST]))
  const db = {
    nodeIdToNode,
    getNodeFrame: (id: NodeId) => (frames.has(id) ? ({} as never) : undefined),
  } as unknown as Pick<GraphDb, 'nodeIdToNode' | 'getNodeFrame'>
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
  return { clear, edit, scope }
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

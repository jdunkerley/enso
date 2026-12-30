/** @file When a frame that leaves the layout and comes back is laid out again as growth. */
import { useFrameRelayout } from '$/providers/openedProjects/graph/frameRelayout'
import { asNodeId, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, expect, test, vi } from 'vitest'
import { effectScope, nextTick, shallowReactive, type EffectScope } from 'vue'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const HOST = asNodeId('host' as ExternalId)
const SIZE = new Vec2(300, 200)

let scope: EffectScope | undefined
afterEach(() => scope?.stop())

/** One host whose frame was laid out (adopted), then left the open frames. */
async function releasedFrame({ closed, moved = false }: { closed: boolean; moved?: boolean }) {
  const open = shallowReactive(new Set<NodeId>([HOST]))
  const state = shallowReactive({ closed, size: SIZE })
  const layOut = vi.fn((sizes: ReadonlyMap<NodeId, Vec2 | undefined>) => {
    for (const [id, size] of sizes) relayout.record(id, size)
    return moved
  })
  scope = effectScope()
  const relayout = scope.run(() =>
    useFrameRelayout({
      openHosts: () => {
        // As `openFrames`: read again when the host is closed, though it is in no open frame.
        void state.closed
        return open
      },
      isMeasured: () => true,
      isClosed: () => state.closed,
      frameSize: () => state.size,
      layOut,
    }),
  )!
  open.delete(HOST)
  await nextTick()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, undefined]]))
  layOut.mockClear()
  const reopen = async () => {
    open.add(HOST)
    await nextTick()
  }
  return { layOut, relayout, state, reopen }
}

test('a frame that was closed and is open again (undo, redo) is adopted as it stands', async () => {
  const { layOut, relayout, reopen } = await releasedFrame({ closed: true })
  await reopen()
  expect(layOut).not.toHaveBeenCalled()
  expect(relayout.laidOutSize(HOST)).toEqual(SIZE)
})

test('a frame open again is laid out only for what it grew since', async () => {
  const { layOut, relayout, state, reopen } = await releasedFrame({ closed: true })
  // Its widgets are still settling: smaller than it was, then as it was.
  state.size = new Vec2(200, 100)
  await reopen()
  expect(relayout.laidOutSize(HOST)).toEqual(SIZE)
  state.size = SIZE
  await nextTick()
  expect(layOut).not.toHaveBeenCalled()
  state.size = new Vec2(300, 260)
  await nextTick()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, state.size]]))
})

test('a frame whose closing moved nodes here, not by the undo, pushes them again', async () => {
  const { layOut, reopen } = await releasedFrame({ closed: true, moved: true })
  await reopen()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, SIZE]]))
})

test('a frame gone while its host or function was half-edited is laid out as growth', async () => {
  const { layOut, reopen } = await releasedFrame({ closed: false })
  await reopen()
  expect(layOut).toHaveBeenCalledOnce()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, SIZE]]))
})

test('a frame closed while it was away is not laid out when it is open again', async () => {
  const { layOut, state, reopen } = await releasedFrame({ closed: false, moved: true })
  state.closed = true
  await nextTick()
  state.closed = false
  await reopen()
  expect(layOut).not.toHaveBeenCalled()
})

/** @file When a frame that leaves the layout and comes back is laid out again as growth. */
import { useFrameRelayout, type LaidOut } from '$/providers/openedProjects/graph/frameRelayout'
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
async function releasedFrame({ closed }: { closed: boolean }) {
  const open = shallowReactive(new Set<NodeId>([HOST]))
  const state = shallowReactive({
    closed,
    size: SIZE,
    saved: undefined as LaidOut | undefined,
  })
  const layOut = vi.fn((sizes: ReadonlyMap<NodeId, Vec2 | undefined>) => {
    for (const [id, size] of sizes) relayout.record(id, size)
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
      saved: () => state.saved,
      layOut,
    }),
  )!
  open.delete(HOST)
  await nextTick()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, undefined]]))
  layOut.mockClear()
  const reopen = async (saved?: LaidOut) => {
    state.saved = saved
    open.add(HOST)
    await nextTick()
  }
  return { layOut, relayout, state, reopen }
}

test('a frame opened elsewhere is adopted as it stands', async () => {
  const { layOut, relayout, reopen } = await releasedFrame({ closed: true })
  await reopen()
  expect(layOut).not.toHaveBeenCalled()
  expect(relayout.laidOutSize(HOST)).toEqual(SIZE)
})

test('a frame back by undo or redo is laid out only for what differs from what is saved', async () => {
  const { layOut, relayout, state, reopen } = await releasedFrame({ closed: true })
  // Its widgets are still settling: smaller than what the nodes around it make room for.
  state.size = new Vec2(200, 100)
  await reopen({ size: SIZE })
  expect(relayout.laidOutSize(HOST)).toEqual(SIZE)
  state.size = SIZE
  await nextTick()
  expect(layOut).not.toHaveBeenCalled()
  state.size = new Vec2(300, 260)
  await nextTick()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, state.size]]))
  // Another undo restores what is saved, with the positions: what was noted here is void.
  state.saved = { size: new Vec2(100, 100) }
  expect(relayout.laidOutSize(HOST)).toEqual(new Vec2(100, 100))
})

test('a frame whose neighbours are laid out for a closed one makes room when it is open', async () => {
  const { layOut, reopen } = await releasedFrame({ closed: true })
  await reopen({ size: undefined })
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, SIZE]]))
})

test('a frame gone while its host or function was half-edited is laid out as growth', async () => {
  const { layOut, reopen } = await releasedFrame({ closed: false })
  await reopen({ size: SIZE })
  expect(layOut).toHaveBeenCalledOnce()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, SIZE]]))
})

test('a frame closed while it was away is not laid out when it is opened elsewhere', async () => {
  const { layOut, state, reopen } = await releasedFrame({ closed: false })
  state.closed = true
  await nextTick()
  state.closed = false
  await reopen()
  expect(layOut).not.toHaveBeenCalled()
})

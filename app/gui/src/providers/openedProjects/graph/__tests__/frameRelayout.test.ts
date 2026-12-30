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

/** One host whose frame was laid out (adopted), then left the open frames; `closed` says why. */
async function releasedFrame(closed: boolean) {
  const open = shallowReactive(new Set<NodeId>([HOST]))
  const layOut = vi.fn((sizes: ReadonlyMap<NodeId, Vec2 | undefined>) => {
    for (const [id, size] of sizes) relayout.record(id, size)
  })
  scope = effectScope()
  const relayout = scope.run(() =>
    useFrameRelayout({
      openHosts: () => open,
      isMeasured: () => true,
      isClosed: () => closed,
      frameSize: () => SIZE,
      layOut,
    }),
  )!
  open.delete(HOST)
  await nextTick()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, undefined]]))
  layOut.mockClear()
  open.add(HOST)
  await nextTick()
  return { layOut, relayout }
}

test('a frame that was closed and is open again (undo) is adopted as it stands', async () => {
  const { layOut, relayout } = await releasedFrame(true)
  expect(layOut).not.toHaveBeenCalled()
  expect(relayout.laidOutSize(HOST)).toEqual(SIZE)
})

test('a frame gone while its host or function was half-edited is laid out as growth', async () => {
  const { layOut } = await releasedFrame(false)
  expect(layOut).toHaveBeenCalledOnce()
  expect(layOut.mock.lastCall?.[0]).toEqual(new Map([[HOST, SIZE]]))
})

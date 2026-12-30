/** @file What a drag of a frame's edge saves: the side that is dragged, the other one as saved. */
import { useFrameResize } from '@/components/GraphEditor/frameResize'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'

type Size = { width: number; height: number }
const HOST = 'host' as never
const CONTENT = new Vec2(200, 100)

const mocks = vi.hoisted(() => ({ graph: undefined as unknown, release: vi.fn() }))
vi.mock('$/components/WithCurrentProject.vue', () => ({
  useGraphStore: () => mocks.graph,
  useCurrentProject: () => ({
    module: { value: { undoManager: { holdStep: () => mocks.release } } },
  }),
}))

let scope: EffectScope
let host: { frameSize: Size | undefined }
let draft: Size | undefined
let content: Vec2
const save = vi.fn((_host: unknown, size: Size | undefined) => {
  draft = undefined
  host.frameSize = size
})

beforeEach(() => {
  scope = effectScope()
  host = { frameSize: undefined }
  draft = undefined
  content = CONTENT
  save.mockClear()
  mocks.release.mockClear()
  mocks.graph = {
    db: { nodeIdToNode: new Map([[HOST, host]]) },
    openFrames: {
      get: () => {
        const size = draft ?? host.frameSize
        const drawn = new Vec2(
          Math.max(content.x, size?.width ?? 0),
          Math.max(content.y, size?.height ?? 0),
        )
        return {
          layout: {
            contentSize: content,
            rect: { size: drawn, width: drawn.x, height: drawn.y },
          },
        }
      },
    },
    setFrameDraftSize: (_host: unknown, size: Size | undefined) => (draft = size),
    setNodeFrameSize: save,
  }
})
afterEach(() => scope.stop())

const startResize = () => {
  const resize = scope.run(() => useFrameResize(HOST))!
  resize.begin()
  return resize
}

test('a width drag keeps the height another client saved during it', () => {
  host.frameSize = { width: 300, height: 150 }
  const resize = startResize()
  resize.step({ width: 320 })
  host.frameSize = { width: 300, height: 400 }
  resize.step({ width: 350 })
  expect(draft).toEqual({ width: 350, height: 400 })
  // Also when it is saved after the last step.
  host.frameSize = { width: 300, height: 420 }
  resize.end()
  expect(save.mock.calls).toEqual([[HOST, { width: 350, height: 420 }]])
  expect(mocks.release).toHaveBeenCalledOnce()
})

test('a height drag keeps the width another client saved during it', () => {
  host.frameSize = { width: 300, height: 150 }
  const resize = startResize()
  resize.step({ height: 180 })
  host.frameSize = { width: 500, height: 150 }
  resize.end()
  expect(save.mock.calls).toEqual([[HOST, { width: 500, height: 180 }]])
})

test('a side that is not dragged keeps its saved size though the content is larger now', () => {
  host.frameSize = { width: 300, height: 50 }
  const resize = startResize()
  resize.step({ width: 350 })
  resize.end()
  expect(save.mock.calls).toEqual([[HOST, { width: 350, height: 50 }]])
})

test('the corner saves both sides', () => {
  const resize = startResize()
  resize.step({ width: 260, height: 170 })
  resize.end()
  expect(save.mock.calls).toEqual([[HOST, { width: 260, height: 170 }]])
})

test('a drag stops at the content, and the frame is automatic there', () => {
  host.frameSize = { width: 300, height: 100 }
  const resize = startResize()
  resize.step({ width: 20 })
  expect(draft).toEqual({ width: 200, height: 100 })
  resize.end()
  expect(save.mock.calls).toEqual([[HOST, undefined]])
})

test('a side dragged to the content does not clear the other, saved smaller than the content', () => {
  host.frameSize = { width: 300, height: 60 }
  const resize = startResize()
  resize.step({ width: 20 })
  resize.end()
  expect(save.mock.calls).toEqual([[HOST, { width: 200, height: 60 }]])
})

test('a drag that ends where it began saves nothing', () => {
  host.frameSize = { width: 300, height: 150 }
  const resize = startResize()
  resize.step({ width: 350 })
  // The other side is changed elsewhere meanwhile: this drag is still back where it began.
  host.frameSize = { width: 300, height: 400 }
  resize.step({ width: 300 })
  resize.end()
  expect(save).not.toHaveBeenCalled()
  expect(draft).toBeUndefined()
  expect(mocks.release).toHaveBeenCalledOnce()
})

// A cancelled drag is reported by the handles as a step back to the size at the press, then the end.
test('a cancelled drag saves nothing', () => {
  host.frameSize = { width: 300, height: 150 }
  const resize = startResize()
  resize.step({ width: 350, height: 260 })
  resize.step({ width: 300, height: 150 })
  resize.end()
  expect(save).not.toHaveBeenCalled()
  expect(host.frameSize).toEqual({ width: 300, height: 150 })
  expect(draft).toBeUndefined()
  expect(mocks.release).toHaveBeenCalledOnce()
})

test('nor does one of a side whose other side the content outgrew meanwhile', () => {
  host.frameSize = { width: 300, height: 150 }
  const resize = startResize()
  resize.step({ width: 350 })
  content = new Vec2(200, 400)
  resize.step({ width: 300 })
  resize.end()
  expect(save).not.toHaveBeenCalled()
  expect(host.frameSize).toEqual({ width: 300, height: 150 })
})

test('an aborted drag saves nothing', () => {
  const resize = startResize()
  resize.step({ width: 350 })
  resize.abort()
  resize.end()
  expect(save).not.toHaveBeenCalled()
  expect(draft).toBeUndefined()
  expect(mocks.release).toHaveBeenCalledOnce()
})

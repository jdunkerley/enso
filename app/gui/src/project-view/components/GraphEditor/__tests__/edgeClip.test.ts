import { edgeClipPaths } from '@/components/GraphEditor/edgeClip'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'

const bounds = new Rect(new Vec2(0, 0), new Vec2(100, 100)).asSvgPath()

test('every mask has a clip path of its own, with the bounds, so overlapping masks stay hidden', () => {
  const a = { rect: new Rect(new Vec2(10, 10), new Vec2(40, 40)), radius: 4 }
  const b = { rect: new Rect(new Vec2(30, 30), new Vec2(40, 40)), radius: 4 }
  const clips = edgeClipPaths(bounds, [a, b])
  expect(clips).toHaveLength(2)
  // Two shapes each (the bounds and the mask), never two masks in one path: where they overlap, an
  // even-odd fill would turn the edge back on.
  for (const [i, mask] of [a, b].entries()) {
    expect(clips[i]).toContain(bounds)
    expect(clips[i]).toContain(mask.rect.asSvgPath(mask.radius))
  }
  expect(clips[0]).not.toContain(b.rect.asSvgPath(b.radius))
  expect(edgeClipPaths(bounds, [])).toEqual([])
})

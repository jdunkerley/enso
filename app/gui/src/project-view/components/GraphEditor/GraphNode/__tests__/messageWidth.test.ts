/** @file The width a node's message reserves is kept while its values are hidden (a step is awaited). */
import { expect, test, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useNodeMessageWidth } from '../messageWidth'

const size = vi.hoisted(() => ({ ref: undefined as undefined | { value: unknown } }))
vi.mock('@/composables/events', async () => {
  const { shallowRef } = await import('vue')
  const { Vec2 } = await import('@/util/data/vec2')
  size.ref = shallowRef(new Vec2(200, 20))
  return { useResizeObserver: () => size.ref }
})

test('a pending step keeps the width, and an accepted sample without a message releases it', async () => {
  // true: the message is shown; undefined: its values are hidden (a step is awaited); false: none.
  const shown = ref<boolean | undefined>(true)
  const reported: (number | undefined)[] = []
  effectScope().run(() =>
    useNodeMessageWidth({
      target: () => undefined,
      scale: () => 1,
      shown: () => shown.value,
      report: (width) => reported.push(width),
    }),
  )
  expect(reported.at(-1)).toBe(200)
  shown.value = undefined
  await nextTick()
  // Nothing was reported: the frame keeps the width it was laid out with.
  expect(reported).toEqual([200])
  shown.value = true
  await nextTick()
  shown.value = undefined
  await nextTick()
  shown.value = false
  await nextTick()
  expect(reported.at(-1)).toBeUndefined()
})

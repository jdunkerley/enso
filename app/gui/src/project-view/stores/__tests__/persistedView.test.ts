/* eslint-disable vue/one-component-per-file -- the provider, and what is under it */
/** @file When the view of a graph is restored, or first fitted: once every node has a size. */
import { provideVisibility } from '@/providers/visibility'
import { providePersisted, SIZES_TIMEOUT_MS } from '@/stores/persisted'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import type { MethodPointer } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { mount } from '@vue/test-utils'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, reactive, ref } from 'vue'

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
})
afterEach(() => void vi.useRealTimers())

const SAVED = { pos: new Vec2(700, 300), scale: 0.5 }

function open(areSizesKnown: boolean) {
  const graph = reactive({
    areSizesKnown,
    currentMethod: { pointer: Err('none') as Result<MethodPointer> },
    db: { nodeIdToNode: new Map([['a', {}]]) },
    openFrames: new Map(),
    visibleNodeAreas: [new Rect(Vec2.Zero, new Vec2(10, 10))],
  })
  const navigator = reactive({
    targetLeftTop: Vec2.Zero as Vec2,
    targetScale: 1,
    setPosAndScale(pos: Vec2, scale: number) {
      navigator.targetLeftTop = pos
      navigator.targetScale = scale
    },
  })
  const onRestore = vi.fn()
  const Editor = defineComponent({
    setup() {
      providePersisted('project', graph as never, navigator as never, onRestore)
      return () => null
    },
  })
  const wrapper = mount(
    defineComponent({
      setup() {
        provideVisibility(ref(true))
        return () => h(Editor)
      },
    }),
  )
  onTestFinished(() => wrapper.unmount())
  const view = () => ({ pos: navigator.targetLeftTop, scale: navigator.targetScale })
  return { graph, navigator, onRestore, wrapper, view }
}
const settle = async () => {
  await vi.advanceTimersByTimeAsync(300)
  await nextTick()
}
/** Leaves a saved view behind. */
async function saveView() {
  const { navigator, wrapper } = open(true)
  await settle()
  navigator.setPosAndScale(SAVED.pos, SAVED.scale)
  await settle()
  wrapper.unmount()
}

test('a saved view is there at once when every size is known', async () => {
  await saveView()
  expect(open(true).view()).toEqual(SAVED)
})

test('a saved view waits for the sizes, and is not saved over meanwhile', async () => {
  await saveView()
  const { graph, view, wrapper } = open(false)
  await settle()
  expect(view()).toEqual({ pos: Vec2.Zero, scale: 1 })
  wrapper.unmount()
  const again = open(false)
  await settle()
  again.graph.areSizesKnown = true
  graph.areSizesKnown = true
  await settle()
  expect(again.view()).toEqual(SAVED)
  expect(view()).toEqual({ pos: Vec2.Zero, scale: 1 })
})

test.each<[string, Vec2, number]>([
  ['moved', new Vec2(40, 0), 1],
  ['zoomed', Vec2.Zero, 1.25],
])('a view that the user %s meanwhile stays, and is saved', async (_, pos, scale) => {
  await saveView()
  const { graph, navigator, view, wrapper } = open(false)
  await settle()
  navigator.setPosAndScale(pos, scale)
  await settle()
  expect(graph.areSizesKnown).toBe(false)
  graph.areSizesKnown = true
  await settle()
  expect(view()).toEqual({ pos, scale })
  wrapper.unmount()
  expect(open(true).view()).toEqual({ pos, scale })
})

test('moved while the sizes are not known, the view is saved at once', async () => {
  await saveView()
  const { navigator, wrapper } = open(false)
  await settle()
  navigator.targetLeftTop = new Vec2(40, 0)
  await settle()
  wrapper.unmount()
  expect(open(true).view()).toEqual({ pos: new Vec2(40, 0), scale: 1 })
})

test('whether the sizes are known is not worked out while a change is applied', async () => {
  await saveView()
  let isApplying = false
  const known = ref(false)
  const { graph, view } = open(false)
  const readings: boolean[] = []
  graph.areSizesKnown = computed(() => {
    readings.push(isApplying)
    return known.value
  }) as never
  await settle()
  isApplying = true
  known.value = true
  isApplying = false
  await settle()
  expect(view()).toEqual(SAVED)
  expect(readings.length).toBeGreaterThan(1)
  expect(readings).not.toContain(true)
})

test('sizes that never come hold neither a saved view nor the first fit for long', async () => {
  const { onRestore, wrapper } = open(false)
  await vi.advanceTimersByTimeAsync(SIZES_TIMEOUT_MS - 1)
  expect(onRestore).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await settle()
  expect(onRestore).toHaveBeenCalledOnce()
  wrapper.unmount()
  await saveView()
  const { view } = open(false)
  await vi.advanceTimersByTimeAsync(SIZES_TIMEOUT_MS - 1)
  expect(view()).toEqual({ pos: Vec2.Zero, scale: 1 })
  await vi.advanceTimersByTimeAsync(1)
  expect(view()).toEqual(SAVED)
})

test('a view that was waited for in another method is not shown in this one', async () => {
  await saveView()
  const { graph, view, onRestore } = open(false)
  await settle()
  graph.currentMethod.pointer = Ok({
    module: stdPath('Standard.Base.Main'),
    definedOnType: stdPath('Standard.Base.Main'),
    name: 'other' as Identifier,
  })
  await settle()
  graph.areSizesKnown = true
  await settle()
  expect(onRestore).toHaveBeenCalledOnce()
  expect(view()).toEqual({ pos: Vec2.Zero, scale: 1 })
})

test('the first fit waits for the sizes', async () => {
  const { graph, onRestore } = open(false)
  await settle()
  expect(onRestore).not.toHaveBeenCalled()
  graph.areSizesKnown = true
  await settle()
  expect(onRestore).toHaveBeenCalledOnce()
})

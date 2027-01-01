/** @file How many items the lists on one line draw in a node that the user made wider. */
import { ITEMS_ON_ONE_LINE, itemsDrawn } from '$/providers/openedProjects/graph/argumentRows'
import { useLineRoom, type FittedWidths, type LineList } from '@/providers/lineRoom'
import { expect, onTestFinished, test } from 'vitest'
import { effectScope, nextTick, reactive, ref, shallowRef } from 'vue'

const [HEAD, COUNT, SEPARATOR, BUTTONS] = [50, 40, 10, 20]

/** A node whose line is what `HEAD` stands for, and lists with items of these widths. */
function setup(...lists: number[][]) {
  const state = reactive({ width: undefined as number | undefined, selected: false, extra: 0 })
  const models = lists.map((list) => ({ widths: shallowRef(list), limit: ref(ITEMS_ON_ONE_LINE) }))
  const fitted = shallowRef<FittedWidths>()
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  let measured = 0
  const parts = models.map(({ widths, limit }) => {
    const ids = () => widths.value.map((_, i) => `${i}`)
    const drawn = () => itemsDrawn(widths.value.length, limit.value)
    const list: LineList = {
      ids,
      limit,
      keyOf: (i) => `${i} ${widths.value[i]}`,
      element: () => undefined,
      measure: () => {
        return {
          items: widths.value.slice(0, drawn()),
          separator: SEPARATOR,
          count: drawn() < widths.value.length ? COUNT : undefined,
          // On a node with a width they are drawn over the line.
          buttons: state.selected && state.width == null ? BUTTONS * drawn() : 0,
        }
      },
    }
    return { list, drawn }
  })
  const measure = () => {
    measured++
    let width = HEAD + (state.selected ? state.extra : 0)
    for (const { list } of parts) {
      const { items, separator, count, buttons } = list.measure()!
      for (const item of items) width += item
      width += separator * (items.length - 1) + (count ?? 0) + buttons
    }
    return width
  }
  const room = scope.run(() => {
    const room = useLineRoom({
      width: () => state.width,
      measure,
      measured: () => undefined,
      isSelected: () => state.selected,
      onFitted: (widths) => (fitted.value = widths),
    })
    for (const { list } of parts) room.add(list)
    return room
  })!
  const settle = async () => {
    await nextTick()
    await room.settled()
    return parts.map(({ drawn }) => drawn())
  }
  return {
    state,
    models,
    fitted,
    room,
    settle,
    give: (width: number | undefined) => ((state.width = width), settle()),
    /** What the node needs for what it draws. */
    measure,
    timesMeasured: () => measured,
  }
}
const even = (count: number, width = 50) => Array.from({ length: count }, () => width)

test('as many items as fit, and the count of the others', async () => {
  const { give, measure, fitted, room } = setup(even(20))
  const line = measure()
  expect(await give(undefined)).toEqual([3])
  for (const width of [500, 800, 1100, 640]) {
    const [shown] = await give(width)
    expect(measure()).toBeLessThanOrEqual(width)
    // There is no room for another.
    expect(measure() + 50 + SEPARATOR).toBeGreaterThan(width)
    expect(shown).toBeGreaterThan(3)
    expect(fitted.value).toEqual({ given: width, content: measure(), line })
  }
  expect(room.canShowMore.value).toBe(true)
  expect(await give(undefined)).toEqual([3])
  expect(fitted.value).toBeUndefined()
})

test('all of them, when there is room', async () => {
  const { give } = setup(even(20))
  expect(await give(5000)).toEqual([20])
})

test('one that would be the only one missing is drawn', async () => {
  const { give, measure } = setup(even(9))
  const shown = new Set<number>()
  for (let width = 200; width < 900; width += 5) {
    const [count] = await give(width)
    shown.add(count!)
    // By no more than that one, without the count that it would need.
    expect(measure()).toBeLessThanOrEqual(Math.max(width, 260) + 50 + SEPARATOR - COUNT + 1)
  }
  expect([...shown]).toEqual([3, 4, 5, 6, 7, 9])
})

test('a width too small for what the node always draws takes nothing away', async () => {
  const { give, fitted, measure } = setup(even(20))
  expect(await give(100)).toEqual([3])
  expect(fitted.value).toEqual({ given: 100, content: measure(), line: measure() })
})

test('items of different widths, as they come', async () => {
  const { give } = setup([40, 40, 40, 300, 40, 40, 40, 40])
  expect(await give(500)).toEqual([3])
  expect(await give(560)).toEqual([4])
})

test('what selecting the node adds takes no item away, also after another width was given', async () => {
  const { state, give, settle } = setup(even(20))
  state.extra = 80
  const [shown] = await give(800)
  state.selected = true
  expect(await settle()).toEqual([shown])
  const [more] = await give(1000)
  state.selected = false
  expect(await settle()).toEqual([more])
  expect(await give(800)).toEqual([shown])
})

test('a width that goes and comes back right after the node was selected', async () => {
  const { state, give } = setup(even(20))
  const [shown] = await give(800)
  state.selected = true
  expect(await give(undefined)).toEqual([3])
  expect(await give(800)).toEqual([shown])
})

test('the first list gets the room, then the next', async () => {
  const { give } = setup(even(6), even(6))
  expect(await give(640)).toEqual([6, 3])
  expect(await give(5000)).toEqual([6, 6])
  expect(await give(undefined)).toEqual([3, 3])
})

test('items that are added and removed', async () => {
  const { models, give, settle, room } = setup(even(4))
  expect(room.canShowMore.value).toBe(false)
  expect(await give(600)).toEqual([4])
  models[0]!.widths.value = even(20)
  const [shown] = await settle()
  expect(shown).toBeGreaterThan(4)
  expect(shown).toBeLessThan(9)
  models[0]!.widths.value = even(5)
  expect(await settle()).toEqual([5])
})

test('an item known to have no room is not drawn to find that out again', async () => {
  const { give, timesMeasured } = setup(even(1000))
  await give(900)
  const before = timesMeasured()
  await give(901)
  expect(timesMeasured() - before).toBe(1)
})

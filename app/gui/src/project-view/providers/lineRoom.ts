/**
 * @file What is cut on the line of a node, when the user made the node wider: how many items each list
 * draws, and how much of a long text shows. What is first on the line gets the room first, then the
 * next; a text that comes after a list, or is in one, gets what the lists leave.
 */
import { ITEMS_ON_ONE_LINE, itemsDrawn } from '$/providers/openedProjects/graph/argumentRows'
import { SELECTION_SETTLE_MS } from '$/providers/openedProjects/graph/sizesWithoutSelection'
import { createContextStore } from '@/providers'
import { computed, nextTick, onScopeDispose, shallowReactive, watch, type Ref } from 'vue'

/** The widths of a list that is drawn on one line, in scene pixels. */
export interface ListWidths {
  /** Of each item that is drawn, without its separator and its buttons. */
  items: number[]
  separator: number
  /** Of the count of the items that are not drawn, when there is one. */
  count: number | undefined
  /** Of the buttons of all items, as far as they take room on the line. */
  buttons: number
  /** Count the item that holds this element, if one does, as narrower: a text in it has more room. */
  withoutText?: (element: Node | null | undefined, width: number) => void
}

export interface LineList {
  /** All of its items, by id. */
  ids: () => readonly string[]
  /** What tells an item from the others, and from what it was before it was changed. */
  keyOf: (index: number) => string
  /** How many items there is room for. */
  limit: Ref<number>
  /** `undefined` while it cannot be measured: an item in it is being dragged. */
  measure: () => ListWidths | undefined
  /** Where it is, to find which is first on the line. */
  element: () => Node | null | undefined
}

/** A text on the line that is cut where it is long. */
export interface LineText {
  /** How wide it is drawn without more room; `full` where that is less. */
  atLeast: number
  /** How wide all of it is. */
  full: Readonly<Ref<number>>
  /** How wide it may be drawn: `undefined` when there is no more room than `atLeast`. */
  limit: Ref<number | undefined>
  /** How wide it is drawn now: while it is edited, more than its limit. */
  measure: () => number
  element: () => Node | null | undefined
}

/** The widths of a node that the user gave a width. */
export interface FittedWidths {
  /** The width given. */
  given: number
  /** What the node is as wide as, by its content: more than `given` when that is too narrow. */
  content: number
  /** What it would be as wide as without the width given. */
  line: number
}

interface LineRoomOptions {
  /** The width the user gave the node, unless it is not drawn on one line. */
  width: () => number | undefined
  /** The width of the node by its content, as it is drawn at this moment. */
  measure: () => number | undefined
  /** When this changes, the content has another size. */
  measured: () => unknown
  /** Whether the node shows what only the one selected node does. */
  isSelected: () => boolean
  /** The items are drawn that there is room for. `undefined`: no width is given. */
  onFitted: (widths: FittedWidths | undefined) => void
}

/** Measured widths are fractional, and some are rounded. */
const EPS = 1
/** The width of a count that was not drawn yet. */
const COUNT_WIDTH = 45
const MAX_STEPS = 30
const MAX_ADDED_AT_ONCE = 40

/** See the file comment. The lists of the node register themselves with `add`. */
export function useLineRoom(options: LineRoomOptions) {
  const lists = shallowReactive(new Set<LineList>())
  const texts = shallowReactive(new Set<LineText>())
  /** The widths of items that had no room, to not try them again and again. */
  const known = new WeakMap<LineList, Map<string, number>>()
  const countWidths = new WeakMap<LineList, number>()
  const selection = useSelectionWidth(options.isSelected, () => void fit())

  const drawn = (list: LineList) => itemsDrawn(list.ids().length, list.limit.value)

  function inOrder<T extends LineList | LineText>(parts: Iterable<T>): T[] {
    return [...parts].sort((a, b) => {
      const [one, other] = [a.element(), b.element()]
      if (!one || !other) return 0
      return one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    })
  }
  const shortest = (text: LineText) => Math.min(text.atLeast, text.full.value)
  /** Whether a text comes before every list, and so gets the room before them. */
  function isBeforeLists(text: LineText): boolean {
    const element = text.element()
    return [...lists].every((list) => {
      const other = list.element()
      return (
        !element ||
        !other ||
        (element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      )
    })
  }
  /** Divide `room` among the texts, and return what is left of it. */
  function giveTexts(texts: LineText[], room: number, limits: Map<LineText, number>): number {
    for (const text of texts) {
      const more = Math.floor(Math.min(text.full.value - shortest(text), room))
      if (more <= 0) continue
      // (All of a text has a fraction of a pixel that must not be cut.)
      const isAll = text.full.value - shortest(text) - more < 1
      limits.set(text, isAll ? Math.ceil(text.full.value) : shortest(text) + more)
      room -= more
    }
    return room
  }

  interface Measured {
    /**
     * What the node needs for the items it draws now, and for the texts before the lists; the other
     * texts are counted as they are without more room.
     */
    needed: number
    line: number
    lists: { list: LineList; widths: ListWidths }[]
    /** What the texts are given so far. */
    limits: Map<LineText, number>
  }

  /** `isOwn`: what changed since the last time are the limits set here. */
  function measureAll(isOwn: boolean, given?: number): Measured | undefined {
    const width = options.measure()
    const measured = inOrder(lists).map((list) => ({ list, widths: list.measure() }))
    let addedByTexts = 0
    for (const text of texts) {
      const more = text.measure() - shortest(text)
      addedByTexts += more
      for (const { widths } of measured) widths?.withoutText?.(text.element(), more)
    }
    const usable = measured.flatMap(({ list, widths }) =>
      widths && widths.items.length === drawn(list) ? [{ list, widths }] : [],
    )
    if (width == null || usable.length < measured.length) return undefined
    let [buttons, added] = [0, 0]
    for (const { list, widths } of usable) {
      buttons += widths.buttons
      if (widths.count != null) countWidths.set(list, widths.count)
      const atLeast = itemsDrawn(list.ids().length, ITEMS_ON_ONE_LINE)
      if (drawn(list) <= atLeast) continue
      added += sum(widths.items.slice(atLeast).map((width) => width + widths.separator))
      if (widths.count == null) added -= countWidths.get(list) ?? COUNT_WIDTH
    }
    // (The buttons come with the selection, or are drawn over the line: see `DraggableList`.)
    const without = selection.without(width - buttons - addedByTexts, isOwn)
    const line = without - added
    const limits = new Map<LineText, number>()
    const room = given == null ? 0 : Math.max(0, given - line)
    const rest = giveTexts(inOrder([...texts].filter(isBeforeLists)), room, limits)
    return { needed: without + room - rest, line, lists: usable, limits }
  }

  /** The most items with which the node is no wider than `width`; no fewer than it always draws. */
  function fitting({ list, widths }: Measured['lists'][number], needed: number, width: number) {
    const { items, separator, count } = widths
    let rest = needed
    for (let n = items.length; n > ITEMS_ON_ONE_LINE; n--) {
      const countWidth =
        n < items.length && count == null ? (countWidths.get(list) ?? COUNT_WIDTH) : 0
      if (rest + countWidth <= width + EPS) return n
      rest -= items[n - 1]! + separator
    }
    return ITEMS_ON_ONE_LINE
  }

  /** Take items from the last list that can spare some, so that the node fits. */
  function takeAway({ needed, lists }: Measured, width: number): LineList | undefined {
    for (const measured of lists.reverse()) {
      const { list, widths } = measured
      const limit = fitting(measured, needed, width)
      // (One that would be the only one missing is drawn.)
      if (itemsDrawn(list.ids().length, limit) === drawn(list)) continue
      const gone = widths.items.flatMap((width, i) =>
        i >= limit ? [[list.keyOf(i), width + widths.separator] as const] : [],
      )
      known.set(list, new Map(gone))
      list.limit.value = limit
      return list
    }
    return undefined
  }

  function addMore({ needed, lists }: Measured, width: number, full: Set<LineList>): boolean {
    const room = width + EPS - needed
    for (const { list, widths } of lists) {
      const now = drawn(list)
      if (full.has(list) || now >= list.ids().length || now === 0) continue
      const next = known.get(list)?.get(list.keyOf(now))
      if (room <= 0 || (next != null && next > room)) continue
      const average = sum(widths.items) / now + widths.separator
      const more = Math.floor(room / Math.max(average, 1))
      const added = Math.min(Math.max(more, 1), MAX_ADDED_AT_ONCE)
      list.limit.value = now + added
      return true
    }
    return false
  }

  async function fitOnce() {
    const full = new Set<LineList>()
    let last: Measured | undefined
    const width = options.width()
    const isChanged = width !== lastWidth
    lastWidth = width
    if (width == null) {
      for (const list of lists) list.limit.value = ITEMS_ON_ONE_LINE
      for (const text of texts) text.limit.value = undefined
      await nextTick()
      // Only to know what the selection adds, for when it is given one.
      if (lists.size + texts.size > 0) measureAll(isChanged)
    } else
      for (let step = 0; step < MAX_STEPS; step++) {
        // Drawn and measured before the browser paints any of it.
        await nextTick()
        last = measureAll(isChanged || step > 0, width)
        if (!last) return
        if (last.needed > width + EPS) {
          const list = takeAway(last, width)
          if (!list) break
          full.add(list)
        } else if (!addMore(last, width, full)) break
      }
    if (options.width() !== width) return
    if (last && width != null) {
      const { limits } = last
      const others = inOrder([...texts].filter((text) => !limits.has(text)))
      const room = Math.max(0, width - last.needed)
      last.needed += room - giveTexts(others, room, limits)
      for (const text of texts) text.limit.value = limits.get(text)
      // Drawn so before the browser paints, as the items are.
      await nextTick()
    }
    // A node that never had a width has nothing to report.
    if (width == null && !isFitted) return
    isFitted = last != null
    options.onFitted(
      last && width != null ? { given: width, content: last.needed, line: last.line } : undefined,
    )
  }

  let isFitted = false
  let lastWidth: number | undefined
  let running: Promise<void> | undefined
  let isStale = false
  let isGone = false
  onScopeDispose(() => (isGone = true))
  function fit(): Promise<void> {
    isStale = true
    running ??= (async () => {
      try {
        while (isStale && !isGone) {
          isStale = false
          await fitOnce()
        }
      } finally {
        running = undefined
      }
    })()
    return running
  }

  watch(
    () => [
      options.width(),
      options.measured(),
      options.isSelected(),
      ...Array.from(lists, (list) => list.ids().join()),
      ...Array.from(texts, (text) => text.full.value),
    ],
    () => void fit(),
    { flush: 'post', immediate: true },
  )

  return {
    /** Whether the user gave the node a width, which then is its width, selected or not. */
    hasWidth: computed(() => options.width() != null),
    /** Draw the list on the line of this node, until the function returned is called. */
    add(list: LineList) {
      lists.add(list)
      return () => void lists.delete(list)
    },
    /** The same for a text that is cut where it is long. */
    addText(text: LineText) {
      texts.add(text)
      return () => {
        texts.delete(text)
        text.limit.value = undefined
      }
    },
    /** Whether more could be seen on a wider node. */
    canShowMore: computed(
      () =>
        Array.from(lists).some((list) => {
          const count = list.ids().length
          return count > itemsDrawn(count, ITEMS_ON_ONE_LINE)
        }) || Array.from(texts).some((text) => text.full.value > text.atLeast + EPS),
    ),
    /** The items are drawn that there is room for. */
    settled: async () => void (await running),
  }
}

/**
 * What only selecting the node adds to its line, for which no item has to go: what changes in it right
 * after it is selected, or no longer is (as `useSizesWithoutSelection` has it).
 */
function useSelectionWidth(isSelected: () => boolean, onSettled: () => void) {
  let extra = 0
  let last: number | undefined
  let wasSelected = isSelected()
  let settlesAt = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(timer))
  return {
    /** The width without it. `isOwn`: what changed since the last time is not for the selection. */
    without(width: number, isOwn: boolean): number {
      const selected = isSelected()
      if (selected !== wasSelected) {
        wasSelected = selected
        settlesAt = Date.now() + SELECTION_SETTLE_MS
        clearTimeout(timer)
        timer = setTimeout(onSettled, SELECTION_SETTLE_MS + 1)
      }
      if (Date.now() <= settlesAt) {
        if (!isOwn && last != null) extra += width - last
      } else if (!selected) extra = 0
      last = width
      return width - extra
    },
  }
}

const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0)

export const [provideLineRoom, injectLineRoom] = createContextStore('Line room', useLineRoom)

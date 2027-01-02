/**
 * @file Which rows of a long list its pop-up draws: those in sight, and some around them. What is not
 * drawn is left free, so the list scrolls as if all of it was there. Each row costs the widgets in it,
 * and a list may have thousands.
 */
import {
  computed,
  nextTick,
  onScopeDispose,
  shallowRef,
  watch,
  type Ref,
  type ShallowRef,
} from 'vue'

/** A list of no more rows is drawn whole. */
export const MAX_WHOLE = 60
/** How many rows are drawn before and after those in sight, at least: what a fast scroll passes. */
const AROUND = 8
/** The rows drawn change in steps of this many, not with each row that is scrolled by. */
const STEP = 4
/** Of a row that was not drawn yet: that of the widgets on one line. */
const ROW_HEIGHT = 24
const GAP = 4
const ROWS_IN_SIGHT = 8

/** The attribute of the element of a row that holds its index in the list. */
export const ROW_INDEX_ATTRIBUTE = 'data-list-index'

export interface ListWindow {
  /** The indexes of the rows that are drawn, in order. */
  rows: readonly number[]
  /** The height of the rows left out before this one, which is drawn. */
  spaceBefore: (row: number) => number
  /** The height of those left out after the last one drawn. */
  spaceAfter: number
}

/** Where each of the rows starts, and after them where a next one would. */
export function rowOffsets(ids: readonly string[], heights: ReadonlyMap<string, number>) {
  const offsets = new Float64Array(ids.length + 1)
  for (let i = 0; i < ids.length; i++)
    offsets[i + 1] = offsets[i]! + (heights.get(ids[i]!) ?? ROW_HEIGHT) + GAP
  return offsets
}

/** The row at `y`: of the gap between two, the one before. */
export function rowAt(offsets: Float64Array, y: number): number {
  let [low, high] = [0, Math.max(0, offsets.length - 2)]
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (offsets[middle]! <= y) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * The rows to draw where `top` to `bottom` is in sight, and `kept` with the rows beside it: the one that
 * is being used, which is not taken away when it is scrolled out of sight.
 */
export function rowsToDraw(offsets: Float64Array, top: number, bottom: number, kept?: number) {
  const count = offsets.length - 1
  if (count <= MAX_WHOLE) return range(0, count)
  const first = Math.max(0, Math.floor((rowAt(offsets, top) - AROUND) / STEP) * STEP)
  const end = Math.min(count, Math.ceil((rowAt(offsets, bottom) + 1 + AROUND) / STEP) * STEP)
  if (kept == null || kept >= count) return range(first, end)
  const [keptFirst, keptEnd] = [Math.max(0, kept - 1), Math.min(count, kept + 2)]
  return [
    ...range(keptFirst, Math.min(keptEnd, first)),
    ...range(first, end),
    ...range(Math.max(keptFirst, end), keptEnd),
  ]
}

const range = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)

interface ListWindowOptions {
  /** All items of the list. */
  ids: () => readonly string[]
  /** What scrolls. Its rows are its children with a {@link ROW_INDEX_ATTRIBUTE}. */
  scroller: Readonly<Ref<HTMLElement | null | undefined>>
  /** The row to start at. */
  startAt: number
}

/** The rows of a list that are drawn as it is scrolled. See the file comment. */
export function useListWindow({ ids, scroller, startAt }: ListWindowOptions) {
  // By the item, as rows come, go and move.
  const heights: ShallowRef<ReadonlyMap<string, number>> = shallowRef(new Map())
  const offsets = computed(() => rowOffsets(ids(), heights.value))
  const top = shallowRef(offsets.value[Math.min(startAt, ids().length)] ?? 0)
  const height = shallowRef(ROWS_IN_SIGHT * (ROW_HEIGHT + GAP))
  const kept = shallowRef<{ id: string | undefined; row: number }>()
  const keptRow = computed(() => {
    if (!kept.value) return undefined
    const { id, row } = kept.value
    const index = id == null ? -1 : ids().indexOf(id)
    // An edit may put another item in its place.
    return index < 0 ? row : index
  })

  const rows = computed((old: readonly number[] | undefined) => {
    const next = rowsToDraw(offsets.value, top.value, top.value + height.value, keptRow.value)
    const isSame = old?.length === next.length && old.every((row, i) => row === next[i])
    return isSame ? old : next
  })
  const drawn = computed<ListWindow>(() => {
    const [at, drawn] = [offsets.value, rows.value]
    const previous = new Map(drawn.map((row, i) => [row, i > 0 ? drawn[i - 1]! + 1 : 0]))
    return {
      rows: drawn,
      spaceBefore: (row) => at[row]! - at[previous.get(row) ?? row]!,
      spaceAfter: at[at.length - 1]! - at[(drawn.at(-1) ?? -1) + 1]!,
    }
  })

  function scrolled() {
    const element = scroller.value
    if (!element) return
    top.value = element.scrollTop
    height.value = element.clientHeight
  }
  // Where rows before those in sight come, go or get another height, the browser keeps what is in sight
  // in its place (`overflow-anchor`), also in the middle of a smooth scroll, which setting `scrollTop`
  // would end. It says so with a `scroll` event, if it had to scroll for it.
  watch(offsets, scrolled, { flush: 'post' })

  const rowElements = () => [
    ...(scroller.value?.querySelectorAll<HTMLElement>(`:scope > [${ROW_INDEX_ATTRIBUTE}]`) ?? []),
  ]
  const elementOf = (row: number) =>
    rowElements().find((element) => element.getAttribute(ROW_INDEX_ATTRIBUTE) === `${row}`)

  function measured(elements: Iterable<HTMLElement>) {
    let changed: Map<string, number> | undefined
    for (const element of elements) {
      const id = ids()[Number(element.getAttribute(ROW_INDEX_ATTRIBUTE))]
      const { offsetHeight } = element
      if (id == null || offsetHeight === 0) continue
      if ((changed ?? heights.value).get(id) === offsetHeight) continue
      changed ??= new Map(heights.value)
      changed.set(id, offsetHeight)
    }
    if (changed) heights.value = changed
  }
  const observer = new ResizeObserver((entries) => {
    const targets = entries.map(({ target }) => target as HTMLElement)
    if (scroller.value && targets.includes(scroller.value)) scrolled()
    measured(targets.filter((target) => target !== scroller.value && target.isConnected))
  })
  onScopeDispose(() => observer.disconnect())
  let observed = new Set<HTMLElement>()
  watch(
    [scroller, rows, ids],
    () => {
      const now = new Set(scroller.value ? [scroller.value, ...rowElements()] : [])
      for (const element of observed) if (!now.has(element)) observer.unobserve(element)
      for (const element of now) if (!observed.has(element)) observer.observe(element)
      observed = now
    },
    { flush: 'post', immediate: true },
  )

  /**
   * Scroll to a row: to the upper or the lower edge, or, where it is in sight already, not at all. Once
   * it is drawn, its height and those of the others in sight are known, and it is put right.
   */
  async function show(row: number, edge: 'top' | 'bottom' | 'nearest') {
    for (let attempt = 0; attempt < 3; attempt++) {
      const element = scroller.value
      if (!element || row < 0 || row >= ids().length) return
      const [from, to] = [offsets.value[row]!, offsets.value[row + 1]! - GAP]
      const atBottom = to - element.clientHeight + 2 * GAP
      const { scrollTop } = element
      const wanted =
        edge === 'top' ? from
        : edge === 'bottom' || scrollTop < to - element.clientHeight ? atBottom
        : Math.min(scrollTop, from)
      element.scrollTop = wanted
      const isThere = Math.abs(element.scrollTop - scrollTop) < 0.5
      scrolled()
      await nextTick()
      const before = offsets.value
      measured(rowElements())
      await nextTick()
      if (isThere && before === offsets.value) return
    }
  }

  return {
    drawn,
    /** To be called when the list is scrolled. */
    scrolled,
    show,
    elementOf,
    /** Keep this row drawn, wherever the list is scrolled to, until it is called with another. */
    keep: (row: number) => void (kept.value = { id: ids()[row], row }),
    /** The first row that is wholly in sight. */
    firstInSight: () => {
      const row = rowAt(offsets.value, top.value)
      return Math.min(offsets.value[row]! < top.value - 1 ? row + 1 : row, ids().length - 1)
    },
    /** How far the next row is from the last. */
    rowPitch: ROW_HEIGHT + GAP,
  }
}

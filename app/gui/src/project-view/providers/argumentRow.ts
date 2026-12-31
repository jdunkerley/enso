/** @file What a call or list that is in rows, and each of its rows, tell the widgets inside. */
import { createContextStore } from '@/providers'
import type { PortId } from '@/providers/portInfo'
import type { AstId } from '@/util/ast/abstract'
import type { Opt } from '@/util/data/opt'
import {
  computed,
  nextTick,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'

/** One visual line of an open node. The node's first line has none. */
export interface ArgumentRow {
  /** The port id of the argument the line belongs to: unique within the node. */
  readonly id: PortId
  /** The middle of the line, in scene px from the node's top. */
  readonly entryY: number | undefined
}

interface ArgumentRowContext {
  /** The line the widgets inside are on; `undefined` on one line, and on a node's first line. */
  row: Readonly<Ref<ArgumentRow | undefined>>
  /** The box of the row's value, once its name is drawn: what a drop-down opens under. */
  valueElement: ShallowRef<HTMLElement | undefined>
  /** The next argument name drawn inside is the row's own, and not that of an argument in its value. */
  awaitsName: Readonly<Ref<boolean>>
}

/** The innermost row around a widget. */
export const [provideArgumentRow, injectArgumentRow] = createContextStore(
  'Argument row',
  (context: ArgumentRowContext) => context,
)

/** What a call tells the calls and lists that are its arguments, and a list those that are items. */
interface CallRowsContext {
  /** The call's (or list's) own expression. */
  callId: Readonly<Ref<AstId | undefined>>
  /** The called function, as it is written, without what it is called on. */
  name: Readonly<Ref<string>>
  /** Whether its arguments (or items) are in rows. */
  rows: Readonly<Ref<boolean>>
  /** The call is the node's outermost. */
  outermost: Readonly<Ref<boolean>>
  /** Put its arguments in rows, or back on one line. */
  toggle(): void
  /** Where the rows of the whole node are. */
  layout: RowsLayout
}

export const [provideCallRows, injectCallRows] = createContextStore(
  'Call rows',
  (context: CallRowsContext) => context,
)

/**
 * Keeps the keyboard focus on the arrow of a call or list, which is drawn in another place once it is
 * pressed. `keepsArrow` says that the arrow has to stay while it has the focus, though it would not
 * show otherwise.
 */
export function useArrowFocus(root: Readonly<Ref<HTMLElement | null | undefined>>, testId: string) {
  const selector = `[data-testid="${testId}"]`
  const keepsArrow = ref(false)
  return {
    keepsArrow,
    /** Do `change`, which opens or closes the rows. */
    pressed(open: boolean, change: () => void) {
      const active = document.activeElement
      const focused = !!active?.matches(selector) && !!root.value?.contains(active)
      keepsArrow.value = !open && focused
      change()
      // The first inside is its own: on its first line when it is in rows; on one line it is the only
      // one.
      if (focused) void nextTick(() => focusArrow())
    },
    focusArrow,
  }
  function focusArrow() {
    root.value?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
  }
}

/** The attribute each row carries on its element: its {@link ArgumentRow.id}. */
export const ARGUMENT_ROW_ATTRIBUTE = 'data-argument-row'

/** The height of a line: a port's (`--node-port-height`). */
const LINE_HEIGHT = 24

/** Where the rows of one node are. */
export interface RowsLayout {
  entryY(id: PortId): number | undefined
  /** Counts the measurements: a port moves without changing its size when a row above it grows. */
  measured: Readonly<Ref<number>>
  /** Measure again once the current changes are drawn: a row came, went or changed its argument. */
  requestMeasure(): void
}

/**
 * Measure the rows inside `container` while `active`, all of them whenever the container or any of
 * them changes size: with one observer, since a row's place depends on every row above it.
 */
export function useRowsLayout(
  container: Readonly<Ref<Opt<HTMLElement>>>,
  nodeRoot: () => Opt<HTMLElement>,
  active: () => boolean,
): RowsLayout {
  const entries = shallowRef<ReadonlyMap<string, number>>(new Map())
  const measured = ref(0)
  const observed = new Set<Element>()
  /** Made when the first row is: most calls never have any. */
  let observer: ResizeObserver | undefined

  function observe(elements: ReadonlySet<Element>) {
    for (const element of [...observed]) {
      if (elements.has(element)) continue
      observer?.unobserve(element)
      observed.delete(element)
    }
    for (const element of elements) {
      if (observed.has(element)) continue
      if (typeof ResizeObserver !== 'undefined') observer ??= new ResizeObserver(() => measure())
      observer?.observe(element)
      observed.add(element)
    }
  }

  function measure() {
    const element = active() ? container.value : undefined
    const root = nodeRoot()
    if (!element || !root) {
      if (observed.size === 0) return
      observe(new Set())
      entries.value = new Map()
      measured.value++
      return
    }
    const rows = [...element.querySelectorAll<HTMLElement>(`[${ARGUMENT_ROW_ATTRIBUTE}]`)]
    observe(new Set([element, ...rows]))
    const rootRect = root.getBoundingClientRect()
    // The scale the node is drawn at now, rather than the navigator's, which may be ahead of it.
    // (`offsetWidth` is rounded to a whole pixel, which is too coarse here.)
    const scale = rootRect.width / parseFloat(getComputedStyle(root).width)
    if (!(scale > 0) || !Number.isFinite(scale)) return
    const found = new Map<string, number>()
    for (const row of rows) {
      const top = (row.getBoundingClientRect().top - rootRect.top) / scale
      // To a hundredth: what is left over is the rounding of the zoom.
      const entryY = Math.round((top + LINE_HEIGHT / 2) * 100) / 100
      found.set(row.getAttribute(ARGUMENT_ROW_ATTRIBUTE)!, entryY)
    }
    // Closer than this it is another zoom's rounding, not a move.
    const same =
      found.size === entries.value.size &&
      [...found].every(([id, y]) => Math.abs((entries.value.get(id) ?? NaN) - y) < 0.1)
    if (!same) entries.value = found
    measured.value++
  }

  let requested = false
  function requestMeasure() {
    if (requested) return
    requested = true
    void nextTick(() => {
      requested = false
      measure()
    })
  }

  watch([container, active], measure, { flush: 'post', immediate: true })
  onScopeDispose(() => observer?.disconnect())
  return { entryY: (id) => entries.value.get(id), measured, requestMeasure }
}

/**
 * What a widget's drop-down opens under: in a row, the row's value (the widget may be drawn around
 * the argument's name too); elsewhere what `otherwise` says.
 */
export function useRowAnchor(
  widgetRoot: Readonly<Ref<Opt<HTMLElement>>>,
  otherwise: () => Opt<HTMLElement>,
): ComputedRef<Opt<HTMLElement>> {
  const context = injectArgumentRow(true)
  return computed(() => {
    if (context?.row.value == null) return otherwise()
    const value = context.valueElement.value
    return value != null && widgetRoot.value?.contains(value) ? value : widgetRoot.value
  })
}

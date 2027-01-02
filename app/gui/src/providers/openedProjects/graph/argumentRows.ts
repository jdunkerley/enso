/** @file Which calls and lists of a node are drawn in rows: an argument, or an item, to a line. */
import type { ArgumentRow } from '@/providers/argumentRow'
import type { PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'

/** The key of the widget metadata holding whether a nested call, or a list, is in rows. */
export const ARGUMENT_ROWS_KEY = 'ArgumentRows'

/**
 * The items of a list drawn while it is on one line, unless the user made the node wider; how many more
 * there are is written after them.
 */
export const ITEMS_ON_ONE_LINE = 3
/** The items of a list drawn in rows in the node. The others are in the pop-up. */
export const MAX_ITEM_ROWS = 16
/** The items that the pop-up of a list draws at a time. */
export const POPUP_PAGE = 200

/**
 * How many of `count` items are drawn where there is place for `limit`. Never all but one: that one takes
 * no more room than saying that it is missing.
 */
export function itemsDrawn(count: number, limit: number): number {
  return count <= limit + 1 ? count : limit
}

/** What decides whether a call's arguments, or a list's items, are in rows. */
export interface RowContext {
  /** The node's saved state. */
  nodeOpen: boolean
  /** Whether a function frame hangs from the node: it is then drawn on one line. */
  frameOpen: boolean
  /** Whether the call or list that holds this one is in rows. Unused at depth 0. */
  parentInRows: boolean
  /** Its own saved choice, if there is one. */
  saved: boolean | undefined
  /** What it is without a saved choice: a call is closed, a list of several items open. */
  opensByDefault?: boolean
  /** 0 for the node's outermost call or list. */
  depth: number
  inOperatorChain: boolean
}

/**
 * Whether a call's arguments are drawn in rows: only where what holds the call is in rows too. The
 * saved choices are kept while they do not show.
 */
export function inRows(context: RowContext): boolean {
  const { nodeOpen, frameOpen, parentInRows, saved, depth, inOperatorChain } = context
  if (!nodeOpen || frameOpen || inOperatorChain) return false
  return depth === 0 || (parentInRows && (saved ?? context.opensByDefault ?? false))
}

/** The user's choice for this nested call or list. Anything malformed is none. */
export function savedOpen(ast: Ast.Ast): boolean | undefined {
  const state = ast.widgetMetadata(ARGUMENT_ROWS_KEY)
  if (typeof state !== 'object' || state == null || !('open' in state)) return undefined
  return typeof state.open === 'boolean' ? state.open : undefined
}

/**
 * The call that `inner` is an argument of, or the list it is an item of, written there directly
 * (parentheses and a type annotation aside): the expression of the whole call or list. `undefined`
 * for anything held by something else: an operator, another call's `self`. Those are drawn on one
 * line, and so is what they hold.
 */
export function holderOf(inner: Ast.Ast): Ast.AstId | undefined {
  let held = inner
  let holder = held.parent()
  while (
    holder instanceof Ast.Group ||
    (holder instanceof Ast.TypeAnnotated && holder.expression.id === held.id)
  ) {
    held = holder
    holder = holder.parent()
  }
  if (holder instanceof Ast.Vector) return holder.id
  if (!(holder instanceof Ast.App) || holder.argument.id !== held.id) return undefined
  let whole: Ast.App = holder
  for (;;) {
    const outer = whole.parent()
    if (!(outer instanceof Ast.App) || outer.function.id !== whole.id) return whole.id
    whole = outer
  }
}

// === Lanes ===

/** The most lanes beside a node: the rows below the one with the last lane share it. */
export const MAX_LANES = 4
/** From a node's left edge to its nearest lane. */
export const FIRST_LANE = 20
/** Between two lanes. */
export const LANE_GAP = 14

/**
 * The lane of each connected row: 0 is nearest the node. The highest row has it and each lower row
 * the next one out, so that edges from above do not cross at the node.
 */
export function assignLanes(rows: Iterable<ArgumentRow>): Map<PortId, number> {
  const heights = new Map<PortId, number>()
  for (const { id, entryY } of rows) if (entryY != null) heights.set(id, entryY)
  const fromTheTop = [...heights].sort(([, a], [, b]) => a - b)
  return new Map(fromTheTop.map(([id], index) => [id, Math.min(index, MAX_LANES - 1)]))
}

/** The room beside a node for `lanes` lanes, the outermost one clear of what is left of it. */
export function lanesWidth(lanes: number): number {
  return lanes > 0 ? laneOffset(lanes - 1) + LANE_MARGIN : 0
}
/** Kept free left of the outermost lane. */
const LANE_MARGIN = 6

/** How far a lane is from the node's left edge. */
export function laneOffset(lane: number): number {
  return FIRST_LANE + LANE_GAP * lane
}

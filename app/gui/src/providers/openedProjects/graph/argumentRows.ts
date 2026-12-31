/** @file Which calls of a node are drawn with their arguments in rows. */
import type { ArgumentRow } from '@/providers/argumentRow'
import type { PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'

/** The key of the widget metadata holding whether a nested call is in rows. */
export const ARGUMENT_ROWS_KEY = 'ArgumentRows'

/** What decides whether a call's arguments are in rows. */
export interface RowContext {
  /** The node's saved state. */
  nodeOpen: boolean
  /** Whether a function frame hangs from the node: it is then drawn on one line. */
  frameOpen: boolean
  /** Whether the call this one is an argument of is in rows. Unused at depth 0. */
  parentInRows: boolean
  /** The call's own saved choice, if it is not the default. */
  saved: boolean | undefined
  /** 0 for the node's outermost call. */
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
  return depth === 0 || (parentInRows && saved === true)
}

/** Whether the user opened this nested call. Anything malformed is the default: closed. */
export function savedCallOpen(ast: Ast.Ast): boolean {
  const state = ast.widgetMetadata(ARGUMENT_ROWS_KEY)
  return typeof state === 'object' && state != null && 'open' in state && state.open === true
}

/**
 * The call that `call` is an argument of, written there directly (parentheses and a type annotation
 * aside): the expression of the whole call. `undefined` for anything held by something else: a
 * list, an operator, another call's `self`. Those are drawn on one line, and so is what they hold.
 */
export function holdingCall(call: Ast.Ast): Ast.AstId | undefined {
  let held = call
  let holder = held.parent()
  while (
    holder instanceof Ast.Group ||
    (holder instanceof Ast.TypeAnnotated && holder.expression.id === held.id)
  ) {
    held = holder
    holder = holder.parent()
  }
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

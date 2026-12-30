/** @file Which calls of a node are drawn with their arguments in rows. */
import type { Ast } from '@/util/ast'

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

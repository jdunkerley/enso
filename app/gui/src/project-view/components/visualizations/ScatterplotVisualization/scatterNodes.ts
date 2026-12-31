/**
 * @file The nodes the scatter plot creates, from the actions its value offers: a filter to the
 * brushed ranges (`brush_filter`) and a point's row (`open_row`). Snapshotted by
 * `../__tests__/vizNodeTextSnapshot.test.ts`.
 */
import type { Pattern } from '@/util/ast/match'
import { actionPattern, chainPattern, type ActionScalar, type VizAction } from '../vizActions'

/** A series' column, with the least and the greatest of its values to keep. */
export type SeriesRange = readonly [column: string, min: number, max: number]

/**
 * The node filtering the x column to `minX..maxX` and each series to its own range: the
 * `brush_filter` action once per column, chained in one node. `undefined` when a bound cannot be
 * written.
 */
export function brushFilterPattern(
  action: VizAction,
  xColName: string,
  [minX, maxX]: readonly [ActionScalar, ActionScalar],
  series: readonly SeriesRange[],
): Pattern | undefined {
  return chainPattern([
    { template: action.template, values: { column: xColName, min: minX, max: maxX } },
    ...series.map(([column, min, max]) => ({
      template: action.template,
      values: { column, min, max },
    })),
  ])
}

/** The node of one point's row: the `open_row` action at its row number. */
export function rowPattern(action: VizAction, rowNumber: number): Pattern | undefined {
  return actionPattern(action, { index: rowNumber })
}

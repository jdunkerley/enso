/** @file Which items of a visualization's toolbar fit in its row. */

/**
 * How many of the items, from the first, the row shows: all of them if they fit in `available`,
 * else those that fit whole beside the button of the overflow menu.
 */
export function itemsThatFit(
  widths: readonly number[],
  available: number,
  { gap, more }: { gap: number; more: number },
): number {
  let used = 0
  let besideMore = 0
  for (let i = 0; i < widths.length; i++) {
    used += widths[i]! + (i > 0 ? gap : 0)
    if (used > available) return besideMore
    if (used + gap + more <= available) besideMore = i + 1
  }
  return widths.length
}

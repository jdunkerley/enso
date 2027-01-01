/** @file Which ticks of a horizontal axis are labelled, so that no label crowds another. */

/** The least room between two labels, in pixels. */
const LABEL_GAP = 8

/**
 * The indices of the ticks whose labels fit, each centred on its position, within `[min, max]` and
 * clear of each other. `positions` ascend. The later of two crowding labels is kept: of the uneven
 * ticks of a time axis that is the start of the month after the day before it.
 */
export function fittingLabels(
  positions: readonly number[],
  width: (index: number) => number,
  [min, max]: readonly [number, number],
): Set<number> {
  const fitting = new Set<number>()
  let end = max
  for (let i = positions.length - 1; i >= 0; i--) {
    const half = width(i) / 2
    // A tick without text (some of a logarithmic axis) takes no room.
    if (half === 0) continue
    const position = positions[i]!
    if (position + half > end || position - half < min) continue
    fitting.add(i)
    end = position - half - LABEL_GAP
  }
  return fitting
}

/**
 * The number of ticks to ask the scale for: `wanted`, or fewer until most neighbouring labels have
 * room, so that `fittingLabels` drops only the odd one and the labelled ticks stay evenly spread.
 */
export function tickCount(
  wanted: number,
  positions: (count: number) => readonly number[],
  widths: (count: number) => (index: number) => number,
): number {
  let count = Math.floor(wanted)
  for (; count > 1; count--) {
    const at = positions(count)
    const width = widths(count)
    let crowded = 0
    for (let i = 1; i < at.length; i++) {
      if (at[i]! - at[i - 1]! < (width(i) + width(i - 1)) / 2 + LABEL_GAP) crowded++
    }
    if (crowded * 2 < at.length) break
  }
  return count
}

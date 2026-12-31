/** @file Merges a change of a file with edits that did not reach the Language Server. */

/**
 * More pairs of lines than this are not compared: the lines between those that the texts start and
 * end with alike count as replaced.
 */
const MAX_PAIRS = 4_000_000

/**
 * The text with the changes of both `theirs` and `ours` to `base`: a line of `base` stays unless one
 * side removed it, and every line that a side added is there, those of `theirs` first, what both
 * added in common once.
 *
 * The same merge as `OutsideChange.scala` in the Language Server, which has the reasons (Note
 * [Merging An Outside Change]). The two share the cases in
 * `engine/language-server/src/test/resources/org/enso/languageserver/text/outside-change-cases.json`.
 */
export function mergeOutsideChange(base: string, theirs: string, ours: string): string {
  if (ours === base || ours === theirs) return theirs
  if (theirs === base) return ours
  const baseLines = base.split('\n')
  const theirDiff = diffLines(baseLines, theirs.split('\n'))
  const ourDiff = diffLines(baseLines, ours.split('\n'))
  const merged: string[] = []
  for (let i = 0; i <= baseLines.length; i++) {
    merged.push(...union(theirDiff.added.get(i) ?? [], ourDiff.added.get(i) ?? []))
    if (i < baseLines.length && !theirDiff.removed.has(i) && !ourDiff.removed.has(i))
      merged.push(baseLines[i]!)
  }
  return merged.join('\n')
}

/** Both, one after the other, with what they start and end with alike once. */
function union(first: string[], second: string[]): string[] {
  const start = commonPrefix(first, second)
  const firstRest = first.slice(start)
  const secondRest = second.slice(start)
  const end = commonPrefix(firstRest.toReversed(), secondRest.toReversed())
  return [
    ...first.slice(0, first.length - end),
    ...secondRest.slice(0, secondRest.length - end),
    ...firstRest.slice(firstRest.length - end),
  ]
}

function commonPrefix(a: string[], b: string[]): number {
  let length = 0
  while (length < a.length && length < b.length && a[length] === b[length]) length++
  return length
}

interface LineDiff {
  /** The lines added before each line of the base, and at its end. */
  added: Map<number, string[]>
  /** The lines of the base that were removed. */
  removed: Set<number>
}

function diffLines(base: string[], other: string[]): LineDiff {
  const start = commonPrefix(base, other)
  const end = commonPrefix(base.slice(start).toReversed(), other.slice(start).toReversed())
  const a = base.slice(start, base.length - end)
  const b = other.slice(start, other.length - end)
  const added = new Map<number, string[]>()
  const removed = new Set<number>()
  if (a.length * b.length > MAX_PAIRS) {
    if (b.length > 0) added.set(start, b)
    a.forEach((_, i) => removed.add(start + i))
    return { added, removed }
  }
  // common[i][j]: the length of the longest common subsequence of `a` from i and `b` from j
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i]![j] =
        a[i] === b[j] ?
          common[i + 1]![j + 1]! + 1
        : Math.max(common[i + 1]![j]!, common[i]![j + 1]!)
  let i = 0
  let j = 0
  let addedAt = 0
  let newLines: string[] = []
  const endChange = () => {
    if (newLines.length > 0) added.set(start + addedAt, newLines)
    newLines = []
  }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      endChange()
      i++
      j++
      addedAt = i
    } else if (j >= b.length || (i < a.length && common[i + 1]![j]! >= common[i]![j + 1]!)) {
      removed.add(start + i)
      i++
    } else {
      newLines.push(b[j]!)
      j++
    }
  }
  endChange()
  return { added, removed }
}

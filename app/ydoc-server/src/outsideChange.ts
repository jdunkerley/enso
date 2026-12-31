/** @file Merges a change of a file with edits that did not reach the Language Server. */
import * as encoding from 'lib0/encoding'
import * as Ast from 'ydoc-shared/ast'
import { LOWEST_EDIT_CLIENT_ID } from 'ydoc-shared/clientIds'
import * as Y from 'yjs'

/** Up to so many pairs of lines are compared in full; see {@link matchLines}. */
const MAX_PAIRS = 4_000_000

/**
 * The text with the changes of both `theirs` and `ours` to `base`: a line of `base` stays unless one
 * side removed it, and every line that a side added is there, those of `theirs` first, what both
 * added in common once. All line ends of the result are `\n`; that they differ is no change.
 *
 * The same merge as `OutsideChange.scala` in the Language Server, which has the reasons (Note
 * [Merging An Outside Change]). The two share the cases in
 * `engine/language-server/src/test/resources/org/enso/languageserver/text/outside-change-cases.json`.
 */
export function mergeOutsideChange(
  base: string,
  theirs: string,
  ours: string,
  maxPairs = MAX_PAIRS,
): string {
  base = withUnixLineEnds(base)
  theirs = withUnixLineEnds(theirs)
  ours = withUnixLineEnds(ours)
  if (ours === base || ours === theirs) return theirs
  if (theirs === base) return ours
  const baseLines = base.split('\n')
  const theirDiff = diffLines(baseLines, theirs.split('\n'), maxPairs)
  const ourDiff = diffLines(baseLines, ours.split('\n'), maxPairs)
  const merged: string[] = []
  for (let i = 0; i <= baseLines.length; i++) {
    for (const line of union(theirDiff.added.get(i) ?? [], ourDiff.added.get(i) ?? []))
      merged.push(line)
    if (i < baseLines.length && !theirDiff.removed.has(i) && !ourDiff.removed.has(i))
      merged.push(baseLines[i]!)
  }
  return merged.join('\n')
}

/** As the Language Server gives the contents of a file, whatever its line ends are. */
export function withUnixLineEnds(text: string): string {
  return text.replaceAll('\r\n', '\n')
}

/** Both, one after the other, with what they start and end with alike once. */
function union(first: string[], second: string[]): string[] {
  const start = commonPrefix(first, second)
  const firstRest = first.slice(start)
  const secondRest = second.slice(start)
  const end = commonSuffix(firstRest, secondRest)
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

function commonSuffix(a: string[], b: string[]): number {
  let length = 0
  while (length < a.length && length < b.length && a.at(-1 - length) === b.at(-1 - length)) length++
  return length
}

interface LineDiff {
  /** The lines added before each line of the base, and at its end. */
  added: Map<number, string[]>
  /** The lines of the base that were removed. */
  removed: Set<number>
}

function diffLines(base: string[], other: string[], maxPairs: number): LineDiff {
  const matches: Match[] = []
  matchLines(base, 0, base.length, other, 0, other.length, maxPairs, matches)
  const added = new Map<number, string[]>()
  const removed = new Set<number>()
  let a = 0
  let b = 0
  for (const [matchA, matchB] of [...matches, [base.length, other.length] as const]) {
    if (b < matchB) added.set(a, other.slice(b, matchB))
    for (; a < matchA; a++) removed.add(a)
    a = matchA + 1
    b = matchB + 1
  }
  return { added, removed }
}

type Match = readonly [a: number, b: number]

/**
 * Add to `matches`, in order, the lines that `a` from `aStart` to `aEnd` and `b` from `bStart` to
 * `bEnd` have in common: as many as there can be, if there are not too many pairs to compare them
 * all. Otherwise the lines that are there once on both sides are matched first, and then what is
 * between them (as patience diff does). A part without such lines is compared piece by piece, which
 * may miss some.
 */
function matchLines(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  maxPairs: number,
  matches: Match[],
) {
  while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart])
    matches.push([aStart++, bStart++])
  let end = 0
  while (aStart < aEnd && bStart < bEnd && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--
    bEnd--
    end++
  }
  if ((aEnd - aStart) * (bEnd - bStart) <= maxPairs) {
    longestCommonSubsequence(a, aStart, aEnd, b, bStart, bEnd, matches)
  } else {
    const anchors = uniqueCommonLines(a, aStart, aEnd, b, bStart, bEnd)
    for (const [anchorA, anchorB] of anchors) {
      matchLines(a, aStart, anchorA, b, bStart, anchorB, maxPairs, matches)
      matches.push([anchorA, anchorB])
      aStart = anchorA + 1
      bStart = anchorB + 1
    }
    if (anchors.length > 0) matchLines(a, aStart, aEnd, b, bStart, bEnd, maxPairs, matches)
    else matchPiece(a, aStart, aEnd, b, bStart, bEnd, maxPairs, matches)
  }
  for (let i = 0; i < end; i++) matches.push([aEnd + i, bEnd + i])
}

/** Compare the starts of two long parts in full, and then the rest. */
function matchPiece(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  maxPairs: number,
  matches: Match[],
) {
  const rows = aEnd - aStart
  const columns = bEnd - bStart
  const side = Math.max(1, Math.floor(Math.sqrt(maxPairs)))
  const aPiece = Math.min(rows, Math.max(side, Math.floor(maxPairs / columns)))
  const bPiece = Math.min(columns, Math.max(side, Math.floor(maxPairs / rows)))
  matchLines(a, aStart, aStart + aPiece, b, bStart, bStart + bPiece, maxPairs, matches)
  // On from the last common line, unless that is a small step.
  const [lastA, lastB] = matches.at(-1) ?? [-1, -1]
  const isFar = lastA + 1 - aStart > aPiece / 2 && lastB + 1 - bStart > bPiece / 2
  const [nextA, nextB] = isFar ? [lastA + 1, lastB + 1] : [aStart + aPiece, bStart + bPiece]
  matchLines(a, nextA, aEnd, b, nextB, bEnd, maxPairs, matches)
}

function longestCommonSubsequence(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  matches: Match[],
) {
  const rows = aEnd - aStart
  const columns = bEnd - bStart
  if (rows === 0 || columns === 0) return
  // common[i][j]: the length of the longest common subsequence of `a` from i and `b` from j
  const common = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1))
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      common[i]![j] =
        a[aStart + i] === b[bStart + j] ?
          common[i + 1]![j + 1]! + 1
        : Math.max(common[i + 1]![j]!, common[i]![j + 1]!)
  let i = 0
  let j = 0
  while (i < rows && j < columns) {
    if (a[aStart + i] === b[bStart + j]) matches.push([aStart + i++, bStart + j++])
    else if (common[i + 1]![j]! >= common[i]![j + 1]!) i++
    else j++
  }
}

/** The most of the lines that are once in each part which are in the same order in both. */
function uniqueCommonLines(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
): Match[] {
  const inA = uniqueLines(a, aStart, aEnd)
  const inB = uniqueLines(b, bStart, bEnd)
  // The longest increasing subsequence of the places in `b`: `ends[n]` ends the one of n + 1 lines
  // whose last place is the lowest.
  interface Link {
    readonly match: Match
    readonly before: Link | undefined
  }
  const ends: Link[] = []
  for (const [line, i] of inA) {
    const j = inB.get(line)
    if (i < 0 || j == null || j < 0) continue
    let low = 0
    let high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (ends[middle]!.match[1] < j) low = middle + 1
      else high = middle
    }
    ends[low] = { match: [i, j], before: ends[low - 1] }
  }
  const result: Match[] = []
  for (let link = ends.at(-1); link != null; link = link.before) result.push(link.match)
  return result.reverse()
}

/** Where each line is, in the order of their first places, or -1 for one that is there twice. */
function uniqueLines(lines: string[], start: number, end: number): Map<string, number> {
  const places = new Map<string, number>()
  for (let i = start; i < end; i++) places.set(lines[i]!, places.has(lines[i]!) ? -1 : i)
  return places
}

/**
 * How long a change may take to get to the GUI, and an edit made meanwhile back; and how much longer
 * for each line of the module, since both sides are slower with a long one. Not longer than that: an
 * edit does not always tell that the GUI had the change, and one of a line that the change had
 * edited would then give a second version of the line.
 */
const UNSEEN_MS = 5_000
const UNSEEN_MS_PER_LINE = 5

/**
 * A module as the GUI has it while changes made here are on their way to it. Its edits are applied to
 * it as they come, and each of the changes as soon as an edit builds on it: the GUI had it then.
 */
export class GuiState {
  private readonly doc = new Y.Doc()
  /** The changes that the GUI may not have yet, in their order. */
  private readonly unseen: { readonly update: Uint8Array; readonly until: number }[] = []
  /** The code of `doc`, if it is known. */
  private code: string | undefined
  private readonly unseenMs: number

  /** The GUI has all that is in `doc` now. */
  constructor(doc: Y.Doc) {
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(doc))
    this.code = this.print()
    this.unseenMs = UNSEEN_MS + UNSEEN_MS_PER_LINE * (this.code?.split('\n').length ?? 0)
  }

  private print(): string | undefined {
    return new Ast.MutableModule(this.doc).root()?.code()
  }

  /** As the GUI does it: a tree that two concurrent edits broke is repaired. */
  private apply(update: Uint8Array) {
    new Ast.MutableModule(this.doc).applyUpdate(update, 'remote')
  }

  /** A change was made here, and sent to the GUI. */
  addChange(update: Uint8Array) {
    this.dropExpired()
    this.unseen.push({ update, until: Date.now() + this.unseenMs })
  }

  /** Whether the GUI has every change. */
  get isUpToDate() {
    return this.unseen.length === 0
  }

  /** How long until {@link dropExpired} finds that the GUI has every change. */
  get msUntilUpToDate() {
    return Math.max(0, (this.unseen.at(-1)?.until ?? 0) + 1 - Date.now())
  }

  /** The GUI has the changes that were made long enough ago. */
  dropExpired() {
    const now = Date.now()
    while (this.unseen.length > 0 && this.unseen[0]!.until < now) this.seeNext()
  }

  private seeNext() {
    this.apply(this.unseen.shift()!.update)
    this.code = undefined
  }

  /**
   * How many of `updates` the GUI made with the same changes missing: at least one. Those before it
   * must have been given to {@link applyEdits}. A repair is always on its own.
   */
  countMadeTogether(updates: readonly Uint8Array[]): number {
    this.dropExpired()
    while (!this.isUpToDate && buildsOnUnknown(updates[0]!, this.doc)) this.seeNext()
    if (this.isUpToDate) return updates.length
    if (isRepair(updates[0]!)) return 1
    const others = new Map<number, number>()
    const isNext = (update: Uint8Array) =>
      !isRepair(update) && !buildsOnUnknown(update, this.doc, others)
    let count = 0
    while (count < updates.length && (isNext(updates[count]!) || count === 0)) count++
    return count
  }

  /**
   * The text that the GUI made `updates` to, and what it made of it. The two can be equal: Yjs may
   * still give up a change made here for edits that come to nothing.
   */
  applyEdits(
    updates: readonly Uint8Array[],
  ): { readonly base: string; readonly edited: string } | undefined {
    const base = this.code ?? this.print()
    // One by one: what one of them deletes may be what another one wrote.
    for (const update of updates) this.apply(updateForEarlierState(update, this.doc))
    const edited = (this.code = this.print())
    if (base == null || edited == null) return undefined
    // Nobody typed a repair: the text here is to stay as it is.
    return { base: updates.every(isRepair) ? edited : base, edited }
  }
}

/** Whether `update` is a client's repair of its tree after it got a change, not a person's edit. */
function isRepair(update: Uint8Array): boolean {
  const { structs } = Y.decodeUpdate(update)
  return structs.length > 0 && structs.every(({ id }) => id.client < LOWEST_EDIT_CLIENT_ID)
}

/**
 * Whether `update` refers to items that `doc` does not have, so that whoever made it had seen more.
 * `others` are the ends of the items, by their clients, of updates that come before it; those of
 * `update` are added.
 */
function buildsOnUnknown(update: Uint8Array, doc: Y.Doc, others = new Map<number, number>()) {
  const { structs } = Y.decodeUpdate(update)
  const end = (client: number) => Math.max(Y.getState(doc.store, client), others.get(client) ?? 0)
  const ends = new Map<number, number>()
  let isUnknown = false
  for (const { id, length } of structs) {
    if (id.clock > (ends.get(id.client) ?? end(id.client))) isUnknown = true
    ends.set(id.client, Math.max(ends.get(id.client) ?? 0, id.clock + length))
  }
  const isKnown = (id: unknown) =>
    !(id instanceof Y.ID) || id.clock < Math.max(end(id.client), ends.get(id.client) ?? 0)
  for (const struct of structs)
    if (struct instanceof Y.Item)
      isUnknown ||= ![struct.origin, struct.rightOrigin, struct.parent].every(isKnown)
  if (!isUnknown)
    for (const [client, clock] of ends) others.set(client, Math.max(end(client), clock))
  return isUnknown
}

/**
 * `update`, as an `update` event of a doc gave it, made fit for `earlier`, an earlier state of that
 * doc: without the deletions of items that `earlier` does not have.
 *
 * Such an event does not give the update that a client sent, but what merging it changed. Where the
 * client's edit lost against a concurrent one, its items are in the update as deleted, and where it
 * won, those of the other edit are. In the earlier state, where there was no such other edit, neither
 * is.
 */
function updateForEarlierState(update: Uint8Array, earlier: Y.Doc): Uint8Array {
  const { ds } = Y.decodeUpdate(update)
  /** The delete set, with as much of each range as `lengthKept` says. */
  const encode = (lengthKept: (client: number, clock: number, len: number) => number) => {
    const encoder = encoding.createEncoder()
    const kept = Array.from(ds.clients, ([client, items]) => {
      const ranges = items.map(({ clock, len }) => [clock, lengthKept(client, clock, len)] as const)
      return [client, ranges.filter(([, len]) => len > 0)] as const
    }).filter(([, ranges]) => ranges.length > 0)
    encoding.writeVarUint(encoder, kept.length)
    for (const [client, ranges] of kept) {
      encoding.writeVarUint(encoder, client)
      encoding.writeVarUint(encoder, ranges.length)
      for (const [clock, len] of ranges) {
        encoding.writeVarUint(encoder, clock)
        encoding.writeVarUint(encoder, len)
      }
    }
    return encoding.toUint8Array(encoder)
  }
  // An update is its items, and then its delete set.
  const items = update.subarray(0, update.length - encode((_client, _clock, len) => len).length)
  const deletes = encode((client, clock, len) =>
    Math.min(len, Y.getState(earlier.store, client) - clock),
  )
  const result = new Uint8Array(items.length + deletes.length)
  result.set(items)
  result.set(deletes, items.length)
  return result
}

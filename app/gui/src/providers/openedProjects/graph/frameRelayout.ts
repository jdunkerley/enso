/**
 * @file Keeps the nodes around open function frames clear of them while the frames change size by
 * themselves: the first measurement after opening, a body node's widget growing, a body
 * visualization opened by any path, a line added to or removed from the lambda.
 */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Vec2 } from '@/util/data/vec2'
import { computed, onScopeDispose, ref, watch } from 'vue'

/**
 * How long a frame must stay smaller before the nodes it pushed come back. A frame shrinks for a
 * moment while a widget settles; the nodes around it stay put meanwhile.
 * Growing is laid out at once: a frame never overlaps a neighbour.
 */
export const FRAME_SHRINK_SETTLE_MS = 500

/**
 * How long a frame's host may be away (its line edited into something that is not a node, then
 * back) and still count, on its return, as a frame that made room for itself.
 */
export const FRAME_RETURN_MEMORY_MS = 5 * 60_000

/** Sizes closer than this are the same: measurements are fractional. */
const EPS = 0.5

/** A frame not yet measured keeps the size it was last laid out with. */
const UNMEASURED = 'unmeasured'

/** What the nodes around a frame are laid out for: a size, or `undefined` for a closed frame. */
export interface LaidOut {
  size: Vec2 | undefined
}

export interface FrameRelayoutDeps {
  /** The hosts of the open frames. */
  openHosts(): Iterable<NodeId>
  /** Whether every part of the host's frame with a size of its own has been measured. */
  isMeasured(hostId: NodeId): boolean
  /**
   * Whether the host is in the graph with its frame closed. Not so for a host that is away (its
   * line being edited), nor for one whose function is half-typed: its frame is still marked open.
   */
  isClosed(hostId: NodeId): boolean
  /** The size of the box the host's frame adds below it, from its measured parts. */
  frameSize(hostId: NodeId): Vec2 | undefined
  /**
   * What this client saved with the positions of the nodes around the frame (the `frameLaidOut`
   * metadata); `undefined` when the host is away, nothing is saved, or another client laid it out.
   */
  saved(hostId: NodeId): LaidOut | undefined
  /**
   * Lay the graph out for these frames' new sizes (`undefined`: the frame is gone), and
   * {@link FrameRelayout.record record} them. It follows from the measurements: it is no step of
   * its own to undo.
   */
  layOut(sizes: ReadonlyMap<NodeId, Vec2 | undefined>): void
}

function near(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS
}

function same(a: LaidOut | undefined, b: LaidOut | undefined): boolean {
  if (a == null || b == null) return a === b
  return a.size === b.size || (a.size != null && b.size != null && a.size.equals(b.size))
}

/**
 * Tracks the size each open frame was last laid out with, and lays the graph out again when the
 * measured size differs.
 *
 * That size is saved with the positions it is about (`saved`), in the same transaction, so an undo
 * or redo that restores the positions says what they were made for. A layout that moves no node may
 * leave it as it was: it is then only noted here, until what is saved changes or a step is undone.
 *
 * A frame this client has not laid out (open when the project was loaded, or opened by another
 * client, which lays it out itself) takes its first measured size as laid out, moving nothing: the
 * nodes around it are where the user left them. Every layout of a frame's size, by this module or by
 * an action (opening, closing, a body visualization changed), must be recorded with `record`: the
 * layout reads the old size from `laidOutSize`, and a size already laid out is not laid out again.
 *
 * It does not loop: a layout moves the nodes around a frame, never its host's body nodes or chips,
 * and a frame's size does not depend on where its host is.
 */
export function useFrameRelayout(deps: FrameRelayoutDeps) {
  /** What was laid out here and is not saved. It holds while what is saved is still `saved`. */
  const notes = new Map<NodeId, LaidOut & { saved: LaidOut | undefined }>()
  /** The hosts of the frames laid out here: released when their frame is no longer open. */
  const open = new Set<NodeId>()
  /**
   * When each host went away with its frame open (its line being edited). If it comes back, its
   * frame makes room again as one just opened, unless it was closed meanwhile or
   * {@link FRAME_RETURN_MEMORY_MS} have passed.
   */
  const away = new Map<NodeId, number>()
  /** How many undos and redos there were, and how many are laid out. */
  const restorations = ref(0)
  let restorationsLaidOut = 0

  function laidOut(hostId: NodeId): LaidOut | undefined {
    if (away.has(hostId)) return { size: undefined }
    const saved = deps.saved(hostId)
    const note = notes.get(hostId)
    return note && same(note.saved, saved) ? note : saved
  }

  function record(hostId: NodeId, size: Vec2 | undefined) {
    const saved = deps.saved(hostId)
    // A closed frame with nothing saved is one this client has not laid out.
    if (same(saved, { size }) || (size == null && saved == null)) notes.delete(hostId)
    else notes.set(hostId, { size, saved })
    if (size) open.add(hostId)
    else open.delete(hostId)
    away.delete(hostId)
  }

  const liveSizes = computed(() => {
    const sizes = new Map<NodeId, Vec2 | typeof UNMEASURED>()
    for (const hostId of deps.openHosts()) {
      const size = deps.isMeasured(hostId) ? deps.frameSize(hostId) : undefined
      sizes.set(hostId, size ?? UNMEASURED)
    }
    return sizes
  })

  let shrinkTimer: ReturnType<typeof setTimeout> | undefined
  function cancelShrink() {
    if (shrinkTimer != null) clearTimeout(shrinkTimer)
    shrinkTimer = undefined
  }

  /** Lay out the frames whose size changed; shrinks only with `shrinks`, else they wait. */
  function relayout(shrinks: boolean) {
    cancelShrink()
    const sizes = liveSizes.value
    for (const [hostId, since] of away)
      if (Date.now() - since > FRAME_RETURN_MEMORY_MS || deps.isClosed(hostId)) away.delete(hostId)
    // Closed or removed by something that did not lay out: an undo, another client, an edit of the
    // line. An undo that restored the positions leaves nothing to move.
    const released = [...open].filter((hostId) => !sizes.has(hostId))
    if (released.length > 0) {
      const gone = released.filter((hostId) => !deps.isClosed(hostId))
      deps.layOut(new Map(released.map((hostId) => [hostId, undefined])))
      for (const hostId of gone) {
        notes.delete(hostId)
        away.set(hostId, Date.now())
      }
    }
    const changes = new Map<NodeId, Vec2 | undefined>()
    let waiting = false
    for (const [hostId, size] of sizes) {
      // Back by undo or redo: what is saved says what the nodes around it are laid out for.
      if (deps.saved(hostId)?.size) open.add(hostId)
      if (size === UNMEASURED) continue
      const made = laidOut(hostId)
      if (made == null) {
        record(hostId, size)
        continue
      }
      const old = made.size
      if (old && near(old, size)) continue
      const grows = old == null || size.x > old.x + EPS || size.y > old.y + EPS
      if (grows || shrinks) changes.set(hostId, size)
      else waiting = true
    }
    // An undo or redo moves what a frame pushed, but not back what those nodes push in turn if that
    // was not in the step: every frame's pushes are read again. Nothing moves when it was.
    if (restorationsLaidOut !== restorations.value)
      for (const hostId of sizes.keys()) {
        const size = laidOut(hostId)?.size
        if (size && !changes.has(hostId)) changes.set(hostId, size)
      }
    restorationsLaidOut = restorations.value
    if (changes.size > 0) deps.layOut(changes)
    if (waiting) shrinkTimer = setTimeout(() => relayout(true), FRAME_SHRINK_SETTLE_MS)
  }

  watch([liveSizes, restorations], () => relayout(false), { immediate: true })
  onScopeDispose(cancelShrink)

  return {
    /** The size the host's frame was last laid out with; `undefined` when it was not. */
    laidOutSize: (hostId: NodeId): Vec2 | undefined => laidOut(hostId)?.size,
    /** Record that the layout was given this size for the host's frame (`undefined`: closed). */
    record,
    /**
     * To be called after an undo or redo. The nodes are where the restored step had them, for the
     * sizes that are saved: what was noted here since is not about them.
     */
    restored() {
      for (const hostId of [...notes.keys()]) if (deps.saved(hostId)) notes.delete(hostId)
      restorations.value++
    },
    /** The sizes laid out here that are not saved. */
    unsaved: (): [NodeId, Vec2 | undefined][] =>
      [...notes].flatMap(([hostId, note]) =>
        open.has(hostId) && laidOut(hostId) === note ? [[hostId, note.size]] : [],
      ),
  }
}

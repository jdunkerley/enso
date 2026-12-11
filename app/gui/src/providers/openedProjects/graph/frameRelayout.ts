/**
 * @file Keeps the nodes around open function frames clear of them while the frames change size by
 * themselves: the first measurement after opening, a body node's widget growing, a body
 * visualization opened by any path, a line added to or removed from the lambda.
 */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { Vec2 } from '@/util/data/vec2'
import { computed, onScopeDispose, watch } from 'vue'

/**
 * How long a frame must stay smaller before the nodes it pushed come back. A frame shrinks for a
 * moment while a widget settles; the nodes around it stay put meanwhile.
 * Growing is laid out at once: a frame never overlaps a neighbour.
 */
export const FRAME_SHRINK_SETTLE_MS = 500

/** Sizes closer than this are the same: measurements are fractional. */
const EPS = 0.5

/** A frame not yet measured keeps the size it was last laid out with. */
const UNMEASURED = 'unmeasured'

export interface FrameRelayoutDeps {
  /** The hosts of the open frames. */
  openHosts(): Iterable<NodeId>
  /** Whether every part of the host's frame with a size of its own has been measured. */
  isMeasured(hostId: NodeId): boolean
  /** The size of the box the host's frame adds below it, from its measured parts. */
  frameSize(hostId: NodeId): Vec2 | undefined
  /**
   * Lay the graph out for these frames' new sizes (`undefined`: the frame is gone). A layout this
   * module starts is view state: the caller writes it off the undo stack.
   */
  layOut(sizes: ReadonlyMap<NodeId, Vec2 | undefined>): void
}

function near(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS
}

/**
 * Tracks the size each open frame was last laid out with, and lays the graph out again when the
 * measured size differs. A frame this client has not laid out (open when the project was loaded,
 * say) takes its first measured size as laid out, moving nothing: the nodes around it are where
 * the user left them. Every layout of a frame's size, by this module or by an action (opening,
 * closing, a body visualization changed), must be recorded with {@link record}: the layout reads
 * the old size from {@link laidOutSize}, and a size already laid out is not laid out again.
 *
 * It does not loop: a layout moves the nodes around a frame, never its host's body nodes or chips,
 * and a frame's size does not depend on where its host is.
 */
export function useFrameRelayout(deps: FrameRelayoutDeps) {
  const laidOut = new Map<NodeId, Vec2>()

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
    const changes = new Map<NodeId, Vec2 | undefined>()
    let waiting = false
    for (const [hostId, size] of sizes) {
      if (size === UNMEASURED) continue
      const old = laidOut.get(hostId)
      // Not laid out in this session (open when the project was loaded, or opened by another client
      // or by undo, which bring their own layout): its first measurement is where the graph stands.
      if (old == null) {
        laidOut.set(hostId, size)
        continue
      }
      if (near(old, size)) continue
      const grows = size.x > old.x + EPS || size.y > old.y + EPS
      if (grows || shrinks) changes.set(hostId, size)
      else waiting = true
    }
    // Closed or removed by something other than an action that laid it out (undo, another client).
    for (const hostId of laidOut.keys()) if (!sizes.has(hostId)) changes.set(hostId, undefined)
    if (changes.size > 0) deps.layOut(changes)
    if (waiting) shrinkTimer = setTimeout(() => relayout(true), FRAME_SHRINK_SETTLE_MS)
  }

  watch(liveSizes, () => relayout(false), { immediate: true })
  onScopeDispose(cancelShrink)

  return {
    /** The size the host's frame was last laid out with; `undefined` when it was not. */
    laidOutSize(hostId: NodeId): Vec2 | undefined {
      return laidOut.get(hostId)
    },
    /** Record that the layout was given this size for the host's frame (`undefined`: closed). */
    record(hostId: NodeId, size: Vec2 | undefined) {
      if (size) laidOut.set(hostId, size)
      else laidOut.delete(hostId)
    },
  }
}

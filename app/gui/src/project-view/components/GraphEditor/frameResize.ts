/** @file Resizing an open function frame by dragging its edges (or the attached visualization's). */
import { useCurrentProject, useGraphStore } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph'
import { useEvent } from '@/composables/events'
import type { Vec2 } from '@/util/data/vec2'
import { toValue, type MaybeRefOrGetter } from 'vue'

/** Within this of the content-fit size, a size is the automatic one (nothing is saved). */
const MIN_DRAG_EPSILON = 0.5

/**
 * One drag of the frame's size at a time: `begin` when a handle is pressed, `step` for each step
 * (a side not given is not being dragged), `end` on release. While it lasts, the size is a draft
 * (`graph.setFrameDraftSize`), so the frame and what it pushes follow the pointer; on release it is
 * saved (`graph.setNodeFrameSize`). A side that is not dragged is saved as it is saved at that
 * moment, not as it was at the press: another client may have changed it during the drag. The frame
 * is never smaller than its content (which includes the attached visualization's width), and a size
 * equal to the content is not saved: the frame is automatic again. The drag is one undo step of its
 * own, the nodes it pushes included (the manager merges changes within its capture window): held
 * from `begin` to `end` or `abort`. A press that never moves saves nothing, nor does a drag that
 * ends at the size it began at (a cancelled one).
 *
 * The frame's own handles (`GraphFrame`) and the attached visualization's right handle, which is
 * the frame's right edge continued (`GraphNode`), use one each.
 */
export function useFrameResize(hostId: MaybeRefOrGetter<NodeId>) {
  const graph = useGraphStore()
  const { module } = useCurrentProject()
  /** `width` and `height` are the sides dragged so far, where the pointer has them. */
  let drag:
    | {
        host: NodeId
        base: Vec2
        width?: number | undefined
        height?: number | undefined
        release: () => void
        /** Takes back what the drag wrote (the nodes it pushed), with no step left to undo. */
        discard: () => void
      }
    | undefined

  const layoutOf = (host: NodeId) => graph.openFrames.get(host)?.layout

  function begin() {
    abort()
    const host = toValue(hostId)
    const layout = layoutOf(host)
    if (!layout) return
    const { undoManager } = module.value
    drag = {
      host,
      base: layout.rect.size,
      release: undoManager.holdStep(),
      discard: undoManager.discardable(),
    }
  }

  /** The size being given: the dragged sides, and the others as saved (else as the content fits). */
  function draggedSize({ host, width, height }: NonNullable<typeof drag>, content: Vec2) {
    const saved = graph.db.nodeIdToNode.get(host)?.frameSize
    return {
      width: width != null ? Math.max(content.x, width) : (saved?.width ?? content.x),
      height: height != null ? Math.max(content.y, height) : (saved?.height ?? content.y),
    }
  }

  function step(change: { width?: number | undefined; height?: number | undefined }) {
    const layout = drag && layoutOf(drag.host)
    if (!drag || !layout) return
    drag.width = change.width ?? drag.width
    drag.height = change.height ?? drag.height
    graph.setFrameDraftSize(drag.host, draggedSize(drag, layout.contentSize))
  }

  function end() {
    if (!drag) return
    const ended = drag
    const { host, release, discard, base } = ended
    drag = undefined
    const layout = layoutOf(host)
    const moved = ended.width != null || ended.height != null
    // A drag that ends where it began changes nothing: a cancelled one is reported so (the handles
    // replay no movement, then the end), and what is drawn then may not be what is saved (a frame
    // grown by its content), so saving it would turn the content's size into the user's.
    const back =
      layout != null &&
      (ended.width == null || Math.abs(layout.rect.width - base.x) < MIN_DRAG_EPSILON) &&
      (ended.height == null || Math.abs(layout.rect.height - base.y) < MIN_DRAG_EPSILON)
    if (moved && layout && !back) {
      const content = layout.contentSize
      const size = draggedSize(ended, content)
      // Back at the content-fit size: automatic again, rather than a user size equal to it. A side
      // saved smaller than the content is a size the user gave (the content has grown for now).
      const automatic =
        Math.abs(size.width - content.x) < MIN_DRAG_EPSILON &&
        Math.abs(size.height - content.y) < MIN_DRAG_EPSILON
      graph.setNodeFrameSize(host, automatic ? undefined : size)
    } else {
      graph.setFrameDraftSize(host, undefined)
      discard()
    }
    release()
  }

  /** The drag is dropped without saving: the frame closed under it, or its handle went. */
  function abort() {
    if (!drag) return
    const { host, release, discard } = drag
    drag = undefined
    graph.setFrameDraftSize(host, undefined)
    discard()
    release()
  }

  // A drag whose end is never reported (the window loses focus with the button down) must not
  // keep the draft and the undo step open.
  useEvent(window, 'blur', abort)

  return { begin, step, end, abort }
}

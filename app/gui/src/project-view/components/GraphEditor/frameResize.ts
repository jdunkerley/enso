/** @file Resizing an open function frame by dragging its edges (or the attached visualization's). */
import { useCurrentProject, useGraphStore } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph'
import { useEvent } from '@/composables/events'
import type { Vec2 } from '@/util/data/vec2'
import { toValue, type MaybeRefOrGetter } from 'vue'

/** Within this of the content-fit size, a size is the automatic one (nothing is saved). */
const MIN_DRAG_EPSILON = 0.5

/**
 * One drag of the frame's size at a time: `begin` when a handle is pressed, `drag` for each step
 * (a side not given keeps its size at the start), `end` on release. While it lasts, the size is a
 * draft (`graph.setFrameDraftSize`), so the frame and what it pushes follow the pointer; on release
 * it is saved (`graph.setNodeFrameSize`). The frame is never smaller than its content (which
 * includes the attached visualization's width), and a size equal to the content is not saved: the
 * frame is automatic again. The drag is one undo step of its own, the nodes it pushes included (the
 * manager merges changes within its capture window): held from `begin` to `end` or `abort`. A
 * press that never moves saves nothing, nor does a drag that ends at the size it began at (a
 * cancelled one).
 *
 * The frame's own handles (`GraphFrame`) and the attached visualization's right handle, which is
 * the frame's right edge continued (`GraphNode`), use one each.
 */
export function useFrameResize(hostId: MaybeRefOrGetter<NodeId>) {
  const graph = useGraphStore()
  const { module } = useCurrentProject()
  let drag: { host: NodeId; base: Vec2; moved: boolean; release: () => void } | undefined

  const layoutOf = (host: NodeId) => graph.openFrames.get(host)?.layout

  function begin() {
    abort()
    const host = toValue(hostId)
    const layout = layoutOf(host)
    if (!layout) return
    drag = {
      host,
      base: layout.rect.size,
      moved: false,
      release: module.value.undoManager.holdStep(),
    }
  }

  function step(change: { width?: number | undefined; height?: number | undefined }) {
    const layout = drag && layoutOf(drag.host)
    if (!drag || !layout) return
    const content = layout.contentSize
    drag.moved = true
    graph.setFrameDraftSize(drag.host, {
      width: Math.max(content.x, change.width ?? drag.base.x),
      height: Math.max(content.y, change.height ?? drag.base.y),
    })
  }

  function end() {
    if (!drag) return
    const { host, moved, release, base } = drag
    drag = undefined
    const layout = layoutOf(host)
    // A drag that ends where it began changes nothing: a cancelled one is reported so (the handles
    // replay no movement, then the end), and what is drawn then may not be what is saved (a frame
    // grown by its content), so saving it would turn the content's size into the user's.
    const back =
      layout != null &&
      Math.abs(layout.rect.width - base.x) < MIN_DRAG_EPSILON &&
      Math.abs(layout.rect.height - base.y) < MIN_DRAG_EPSILON
    if (moved && layout && !back) {
      const content = layout.contentSize
      const size = layout.rect
      // Back at the content-fit size: automatic again, rather than a user size equal to it.
      const automatic =
        Math.abs(size.width - content.x) < MIN_DRAG_EPSILON &&
        Math.abs(size.height - content.y) < MIN_DRAG_EPSILON
      graph.setNodeFrameSize(
        host,
        automatic ? undefined : { width: size.width, height: size.height },
      )
    } else {
      graph.setFrameDraftSize(host, undefined)
    }
    release()
  }

  /** The drag is dropped without saving: the frame closed under it, or its handle went. */
  function abort() {
    if (!drag) return
    const { host, release } = drag
    drag = undefined
    graph.setFrameDraftSize(host, undefined)
    release()
  }

  // A drag whose end is never reported (the window loses focus with the button down) must not
  // keep the draft and the undo step open.
  useEvent(window, 'blur', abort)

  return { begin, step, end, abort }
}

import { useResizeObserver } from '@/composables/events'
import { Vec2 } from '@/util/data/vec2'
import { ref, shallowRef, watch, type WatchSource } from 'vue'

interface MessageWidthOptions {
  /**
   * The element to measure: the message, where its width matters, else nothing. Derived from the
   * AST (the node's frame), so it is read by an ordinary watcher only.
   */
  target: WatchSource<HTMLElement | undefined>
  /** The scene's scale, read when the size is reported (a change of scale is no resize). */
  scale: () => number
  /**
   * Whether the node shows its message. Derived from the AST and the engine's values. `undefined`:
   * not known for now (the values are hidden while a step is awaited), and the width reported last
   * stays, so that the frame is laid out as it was.
   */
  shown: WatchSource<boolean | undefined>
  /** Report the width in scene px, or `undefined` when there is none to reserve. */
  report: (width: number | undefined) => void
}

/**
 * Report the width of a node's message to the graph store, which lays out function frames around
 * it.
 *
 * Only the scaling of the observed size is synchronous: the scale must be sampled when the resize
 * observer reports (as for the node's own size in `GraphNode.vue`), and that watcher reads nothing
 * else. Whether the message is shown is read by an ordinary watcher. It is derived from the AST
 * (the node's frame, its expression ids): a synchronous watcher of the AST runs while Yjs is still
 * integrating an update, sees the tree half-updated, and a throw from it aborts the integration,
 * leaving the module with only part of the edit (real-engine run 4, R1; see `reactive.ts`).
 */
export function useNodeMessageWidth({ target, scale, shown, report }: MessageWidthOptions) {
  // The measured element is resolved here, by an ordinary watcher: the resize observer's size is
  // read by the synchronous watcher below, and must depend on nothing but the observer and this ref.
  const element = shallowRef<HTMLElement>()
  watch(target, (value) => (element.value = value), { immediate: true })
  const sizeClientPx = useResizeObserver(element, false)
  const size = ref(Vec2.Zero)
  watch(sizeClientPx, (clientPx) => (size.value = clientPx.scale(1 / scale())), {
    immediate: true,
    flush: 'sync',
  })
  watch(
    [size, shown],
    ([size, shown]) => {
      if (shown === undefined) return
      report(shown && !size.isZero() ? size.x : undefined)
    },
    { immediate: true },
  )
}

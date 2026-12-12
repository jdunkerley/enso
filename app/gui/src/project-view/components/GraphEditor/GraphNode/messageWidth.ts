import { Vec2 } from '@/util/data/vec2'
import { type Ref, ref, watch, type WatchSource } from 'vue'

interface MessageWidthOptions {
  /** The message's size as the resize observer reports it, in client px (zero when unmeasured). */
  sizeClientPx: Ref<Vec2>
  /** The scene's scale, read when the size is reported (a change of scale is no resize). */
  scale: () => number
  /** Whether the node shows its message. Derived from the AST and the engine's values. */
  shown: WatchSource<boolean>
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
export function useNodeMessageWidth({ sizeClientPx, scale, shown, report }: MessageWidthOptions) {
  const size = ref(Vec2.Zero)
  watch(sizeClientPx, (clientPx) => (size.value = clientPx.scale(1 / scale())), {
    immediate: true,
    flush: 'sync',
  })
  watch([size, shown], ([size, shown]) => report(shown && !size.isZero() ? size.x : undefined), {
    immediate: true,
  })
}

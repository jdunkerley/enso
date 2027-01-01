import { proxyRefs, type ToValue } from '$/utils/reactivity'
import { useSyncLocalStorage } from '@/composables/syncLocalStorage'
import { createContextStore } from '@/providers'
import type { GraphNavigator } from '@/providers/graphNavigator'
import { injectVisibility } from '@/providers/visibility'
import type { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { encodeMethodPointer, type MethodPointer } from '@/util/methodPointer'
import { until } from '@vueuse/core'
import { Ok, type Result } from 'enso-common/src/utilities/data/result'
import { encoding } from 'lib0'
import { computed, toValue } from 'vue'
import type { GraphStore } from '../../providers/openedProjects/graph'

/**
 * Whether every node, and every open function frame, has its area, and each is placed. The areas
 * of the open frames are listed with those of the nodes.
 */
export function visibleAreasAreReady(
  nodesCount: number,
  openFramesCount: number,
  visibleNodeAreas: readonly Rect[],
): boolean {
  // Nodes without stored metadata.position are registered with `Vec2.Infinity`
  // first and receive a real position one tick later via auto-layout.
  return (
    nodesCount > 0 &&
    visibleNodeAreas.length == nodesCount + openFramesCount &&
    visibleNodeAreas.every((r) => r.pos.isFinite())
  )
}

/** The longest that the view waits for the sizes of the nodes. */
export const SIZES_TIMEOUT_MS = 2500

export type PersistedStore = ReturnType<typeof usePersisted>

export const [providePersisted, usePersisted] = createContextStore(
  'persisted',
  (
    projectId: ToValue<string>,
    graphStore: GraphStore,
    graphNavigator: GraphNavigator,
    onRestore: (signal: AbortSignal) => void,
  ) => {
    /**
     * JSON serializable representation of graph state saved in localStorage. The names of fields here
     * are kept relatively short, because it will be common to store hundreds of them within one big
     * JSON object, and serialize it quite often whenever the state is modified. Shorter keys end up
     * costing less localStorage space and slightly reduce serialization overhead.
     */
    interface GraphStoredState {
      /** Navigator position X */
      x?: number | undefined
      /** Navigator position Y */
      y?: number | undefined
      /** Navigator scale */
      s?: number | undefined
    }

    const visible = injectVisibility()
    const visibleAreasReady = computed(() =>
      visibleAreasAreReady(
        graphStore.db.nodeIdToNode.size,
        graphStore.openFrames.size,
        graphStore.visibleNodeAreas,
      ),
    )

    // Client graph state needs to be stored separately for:
    // - each project
    // - each function within the project
    function encodeKey(enc: encoding.Encoder, methodPointer: Result<MethodPointer>) {
      encoding.writeVarString(enc, toValue(projectId))
      if (methodPointer.ok) encodeMethodPointer(enc, methodPointer.value)
    }

    /**
     * Wait for the sizes that the picture depends on, but not for long, and not once the user moves the
     * view: nothing of it is saved before the view is restored. Returns whether they did.
     */
    async function waitForSizes(): Promise<boolean> {
      const view = () => {
        const { x, y } = graphNavigator.targetLeftTop
        return `${x} ${y} ${graphNavigator.targetScale}`
      }
      const before = view()
      await until(() => graphStore.areSizesKnown || view() !== before).toBe(true, {
        timeout: SIZES_TIMEOUT_MS,
        // Not `sync`: whether they are known reads the AST, which must not happen inside Yjs.
        flush: 'post',
      })
      return view() !== before
    }

    const storageOps = useSyncLocalStorage<GraphStoredState>({
      storageKey: 'enso-graph-state',
      mapKeyEncoder: (enc) => encodeKey(enc, graphStore.currentMethod.pointer),
      debounce: 200,
      captureState() {
        return {
          x: graphNavigator.targetLeftTop.x,
          y: graphNavigator.targetLeftTop.y,
          s: graphNavigator.targetScale,
        } satisfies GraphStoredState
      },
      async restoreState(restored, abort) {
        // Nodes may be drawn elsewhere until then.
        const isMoved = graphStore.areSizesKnown ? false : await waitForSizes()
        // Moved by the user meanwhile, the view stays, and is saved.
        if (abort.aborted || isMoved) return
        if (restored) {
          const pos = new Vec2(restored.x ?? 0, restored.y ?? 0)
          const scale = restored.s ?? 1
          graphNavigator.setPosAndScale(pos, scale)
        } else {
          await until(visibleAreasReady).toBe(true)
          await until(visible).toBe(true)
          if (!abort.aborted) onRestore(abort)
        }
      },
    })

    function handleModifiedMethodPointer(
      oldMethodPointer: MethodPointer,
      newMethodPointer: MethodPointer,
    ) {
      storageOps.moveToNewKey(
        (enc) => encodeKey(enc, Ok(oldMethodPointer)),
        (enc) => encodeKey(enc, Ok(newMethodPointer)),
      )
    }

    return proxyRefs({
      handleModifiedMethodPointer,
    })
  },
)

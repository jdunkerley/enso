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
    const visibleAreasReady = computed(
      () =>
        graphStore.areSizesKnown &&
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
        if (restored) {
          if (!graphStore.areSizesKnown) {
            // Nodes may be drawn elsewhere until then. If the view is moved meanwhile, it stays.
            const { x, y } = graphNavigator.targetLeftTop
            const scale = graphNavigator.targetScale
            await until(() => graphStore.areSizesKnown).toBe(true)
            const now = graphNavigator.targetLeftTop
            const isMoved = now.x !== x || now.y !== y || graphNavigator.targetScale !== scale
            if (abort.aborted || isMoved) return
          }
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

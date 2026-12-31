import { isReactive, markRaw, shallowReactive, toRaw } from 'vue'
import { MutableModule, type AstId } from 'ydoc-shared/ast'
import * as Y from 'yjs'

/** Tell everything that has read an entry of the map to read it again. The map stays as it is. */
function triggerReaders(map: Map<string, unknown>) {
  const raw = toRaw(map)
  for (const [key, value] of [...raw]) {
    map.delete(key)
    raw.set(key, value)
  }
}

/**
 * Make AST structures inside the module reactive (including the node's and widgets' metadata).
 *
 * Note that non-Ast structured fields (e.g. ArgumentDefinition) are not themselves reactive --
 * an access is tracked when obtaining the object from the Ast, not when accessing the inner
 * object's fields.
 *
 * **Important**: avoid watching AST structures synchronously (with `flush: 'sync'` option),
 * because you may be notified with partially updated AST data. There are no consistency
 * guarantees in this case and exceptions are likely to follow.
 */
export function reactiveModule(doc: Y.Doc, onCleanup: (f: () => void) => void): MutableModule {
  const module = markRaw(new MutableModule(doc))
  /** The reactive map of each node's fields. */
  const fieldMaps = new Map<AstId, Map<string, unknown>>()

  const handle = module.observe((update) => {
    // A node set again by another client is an updated one, with new maps: both the GUI and the
    // server may add one node, as they repair a merged tree in the same way.
    const replaced: Map<string, unknown>[] = []
    for (const astId of [...update.nodesAdded, ...update.nodesUpdated]) {
      const fields = module.tryGet(astId)?.fields
      if (!fields || isReactive((fields as any)._map)) continue
      const fieldMap = shallowReactive((fields as any)._map)
      ;(fields as any)._map = fieldMap
      const previous = fieldMaps.get(astId)
      if (previous) replaced.push(previous)
      fieldMaps.set(astId, fieldMap)
      const metadata = fields.get('metadata')
      ;(metadata as any)._map = shallowReactive((metadata as any)._map)
      const widgetsMetadata = metadata.get('widget')
      ;(widgetsMetadata as any)._map = shallowReactive((widgetsMetadata as any)._map)
    }
    // Yjs does not change the map of a node that was set again, and what refers to the node need not
    // have changed either. Whatever has read the old map is told here, or it would go on with it.
    replaced.forEach(triggerReaders)
  })
  onCleanup(() => module.unobserve(handle))
  return module
}

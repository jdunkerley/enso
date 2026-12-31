import { isReactive, markRaw, shallowReactive, toRaw } from 'vue'
import { MutableModule, type AstId } from 'ydoc-shared/ast'
import * as Y from 'yjs'

/** The entries of a `Y.Map`, made reactive. */
type ReactiveEntries = Map<string, Y.Item>

/** Tell what has read these entries of the map to read them again. The map stays as it is. */
function tellReaders(map: ReactiveEntries, entries: Iterable<[string, Y.Item]>) {
  const raw = toRaw(map)
  for (const [key, item] of [...entries]) {
    map.delete(key)
    raw.set(key, item)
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
  const fieldsOfNodes = new Map<AstId, ReactiveEntries>()

  const handle = module.observe((update) => {
    // A node set again by another client is an updated one, with new maps: both the GUI and the
    // server may add one node, as they repair a merged tree in the same way.
    const replaced: ReactiveEntries[] = []
    for (const astId of [...update.nodesAdded, ...update.nodesUpdated]) {
      const fields = module.tryGet(astId)?.fields
      if (!fields || isReactive((fields as any)._map)) continue
      const entries: ReactiveEntries = shallowReactive((fields as any)._map)
      ;(fields as any)._map = entries
      const previous = fieldsOfNodes.get(astId)
      if (previous) replaced.push(previous)
      fieldsOfNodes.set(astId, entries)
      const metadata = fields.get('metadata')
      ;(metadata as any)._map = shallowReactive((metadata as any)._map)
      const widgetsMetadata = metadata.get('widget')
      ;(widgetsMetadata as any)._map = shallowReactive((widgetsMetadata as any)._map)
    }
    // Yjs does not change the map of a node that was set again, and what refers to the node need not
    // have changed either: what has read the old map would go on with it.
    for (const entries of replaced) tellReaders(entries, toRaw(entries))
    // Yjs removes a key by marking its item, which stays in the map: the map does not change, and so
    // tells no reader.
    update.widgetMetadataUpdated.forEach((astId) => {
      const widgets: any = module.tryGet(astId)?.fields.get('metadata').get('widget')
      const entries: ReactiveEntries | undefined = widgets?._map
      if (entries == null) return
      tellReaders(
        entries,
        [...toRaw(entries)].filter(([, item]) => item.deleted),
      )
    })
  })
  onCleanup(() => module.unobserve(handle))
  return module
}

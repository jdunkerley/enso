import { reachable } from '../util/data/graph'
import type { Module } from './mutableModule'
import type { AstId } from './tree'

export { spanMapToIdMap } from './idMap'
export * from './mutableModule'
export * from './parse'
export { printWithSpans } from './print'
export { repair } from './repair'
export * from './text'
export * from './token'
export * from './tree'
export * from './visualizationSettings'

/** Returns the given IDs, and the IDs of all their ancestors. */
export function subtrees(module: Module, ids: Iterable<AstId>) {
  return reachable(ids, (id) => {
    const parent = module.tryGet(id)?.parent()
    return parent ? [id, parent.id] : [id]
  })
}

/** Returns the IDs of the ASTs that are not descendants of any others in the given set. */
export function subtreeRoots(module: Module, ids: Set<AstId>): Set<AstId> {
  const roots = new Set<AstId>()
  for (const id of ids) {
    if (!module.has(id)) continue
    // After a merge or an undo, nodes that are not in the tree may name a parent that was deleted,
    // or name each other.
    const visited = new Set<AstId>([id])
    let ast = module.tryGet(module.tryGet(id)?.parentId)
    let hasParentInSet
    while (ast != null && !visited.has(ast.id)) {
      if (ids.has(ast.id)) {
        hasParentInSet = true
        break
      }
      visited.add(ast.id)
      ast = module.tryGet(ast.parentId)
    }
    if (!hasParentInSet) roots.add(id)
  }
  return roots
}

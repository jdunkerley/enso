/** @file Where the edges into items that a list does not draw end: at the count that stands for them. */
import { portAstId, syntheticPortId, type PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'

/** The port of the count after the items that the list draws. No edge goes into it by itself. */
export function hiddenItemsPort(list: Ast.AstId): PortId {
  return syntheticPortId(list, 'more')
}

/**
 * The port where an edge into `port` is drawn: the port itself, or if it is inside an item that its
 * list does not draw, the count.
 */
export function drawnPort(
  port: PortId,
  module: Ast.Module | null | undefined,
  hasView: (port: PortId) => boolean,
): PortId {
  if (hasView(port)) return port
  const id = portAstId(port)
  let ast = id && module?.tryGet(id)
  while (ast) {
    const parent: Ast.Ast | undefined = ast.parent()
    // An item that is drawn has a port of its own.
    if (parent instanceof Ast.Vector && !hasView(ast.id)) {
      const count = hiddenItemsPort(parent.id)
      if (hasView(count)) return count
    }
    ast = parent
  }
  return port
}

import { createContextStore } from '@/providers'
import { isAstId, type AstId, type TokenId } from '@/util/ast/abstract'
import { identity } from '@vueuse/core'

declare const portIdBrand: unique symbol
/**
 * Port identification. A port represents a fragment of code displayed/modified by the widget;
 * usually Ast nodes, but other ids are also possible (like argument placeholders).
 */
export type PortId = AstId | TokenId | (string & { [portIdBrand]: never })

/**
 * Create a synthetic Port ID derived from an existing parent ID and arbitrary index. Intended for
 * creating stable identities for placeholder ports.
 */
export function syntheticPortId(base: PortId, key: string | number): PortId {
  return `:${base}[${key}]` as PortId
}

/**
 * The AST id a port stands at: the port's own id, or for a synthetic port (see
 * {@link syntheticPortId}), that of the port it is derived from, a placeholder's call. `undefined` for
 * a port that is not derived from an AST id.
 */
export function portAstId(port: PortId): AstId | undefined {
  let id: string = port
  while (id.startsWith(':') && id.endsWith(']')) id = id.slice(1, id.lastIndexOf('['))
  return isAstId(id) ? id : undefined
}

interface PortInfo {
  portId: PortId
  /** Has a persisted connection in the graph database. */
  hasPersistedConnection: boolean
  /** An edge visually points to this port, e.g. when hovering with mouse. */
  isVisualTarget: boolean
}

export const [providePortInfo, injectPortInfo] = createContextStore('Port info', identity<PortInfo>)

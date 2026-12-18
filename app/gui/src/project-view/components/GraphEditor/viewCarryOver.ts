/**
 * @file The graph editor's view state that a replacement of its project's ydoc server session
 * carries over to the view made with the new stores (`reconnectProject` in
 * `$/providers/openedProjects`).
 */
import type { NodeId } from '$/providers/openedProjects/graph'
import {
  METHOD_TARGET,
  type CreationSource,
  type CreationTarget,
} from '$/providers/openedProjects/graph/frameInsertion'
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import type { ComponentBrowserMode } from '@/components/ComponentBrowser/input'
import type { Ast } from '@/util/ast'
import type { Identifier } from '@/util/ast/abstract'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/** The component browser's input, as {@link ViewCarryOver} keeps it. */
export interface CarriedComponentBrowserInput {
  /** The displayed text, without the self argument. */
  readonly text: string
  readonly selection: { readonly from: number; readonly to: number }
  readonly mode: ComponentBrowserMode
  readonly selfArgument: string | undefined
}

/**
 * Where the node being created in the component browser is written and what it is made from
 * (`CreationTarget`), by ids that outlive the session: the stores are made again, and with them
 * every id of the module's tree but the external ones.
 */
export interface CarriedCreationTarget {
  /**
   * The function frame the node is written in: the node whose frame it is, and the frame's
   * function as it was (none when it could not be told: the draft is then dropped). None for the
   * method.
   */
  readonly frame?: { readonly host: NodeId; readonly lambda: ExternalId | undefined } | undefined
  /**
   * The value the node is made from (`CreationSource`): the name the draft reads it by, and the
   * identifier that binds the name. `named` is false for a value with no name yet (the line a
   * function frame returns, `continues.returned`).
   */
  readonly source?:
    | {
        readonly name: Identifier
        readonly named: boolean
        readonly binding: ExternalId | undefined
      }
    | undefined
  /** The result the new node continues (`FrameInsertion`), when it continues one. */
  readonly continues?:
    | { readonly binding: Identifier | undefined; readonly returned: ExternalId | undefined }
    | undefined
}

/**
 * What {@link ViewCarryOver} keeps of `target`; nothing for the method with no source, which needs
 * no keeping.
 */
export function carryCreationTarget(
  target: CreationTarget,
  db: Pick<GraphDb, 'idToExternal' | 'getNodeFrame'>,
): CarriedCreationTarget | undefined {
  const { block, insertion, source } = target
  if (block.kind !== 'frame' && source == null) return undefined
  return {
    frame:
      block.kind === 'frame' ?
        {
          host: block.host,
          // The function the draft continues, when it says so; else the frame's as it is now.
          lambda:
            insertion?.kind === 'continueResult' ?
              db.idToExternal(insertion.lambda)
            : db.getNodeFrame(block.host)?.lambdaId,
        }
      : undefined,
    source:
      source != null ?
        {
          name: source.name,
          named: source.binding != null,
          binding: source.binding != null ? db.idToExternal(source.binding) : undefined,
        }
      : undefined,
    continues:
      insertion?.kind === 'continueResult' ?
        { binding: insertion.binding, returned: db.idToExternal(insertion.returned) }
      : undefined,
  }
}

/**
 * The target `carried` was, in the stores made for the new session: the method for none.
 * `undefined` when any part of it cannot be found again as it was, and the draft is dropped rather
 * than written somewhere else or made from something else:
 * - its frame is gone or closed, or holds another function than the draft was written in (the
 *   session's changes may have taken the host, replaced its function, or closed the frame): the
 *   method is not where the user was writing the node, and a new function is not the one whose
 *   values the draft reads;
 * - the value it is made from is gone, or its identifier no longer binds the name the draft reads
 *   it by;
 * - the result it continues is gone.
 *
 * Whether a result that is found is still the result, and whether the draft's name still means the
 * source where the node is written, is checked when the node is created (`settleInsertion`,
 * `createNodes`).
 */
export function restoreCreationTarget(
  carried: CarriedCreationTarget | undefined,
  db: Pick<GraphDb, 'getOpenNodeFrame' | 'idFromExternal' | 'getOutputPortIdentifier'>,
): CreationTarget | undefined {
  if (carried == null) return METHOD_TARGET
  let block: CreationTarget['block'] = METHOD_TARGET.block
  let lambda: Ast.AstId | undefined
  if (carried.frame != null) {
    const frame = db.getOpenNodeFrame(carried.frame.host)
    if (frame == null || carried.frame.lambda == null || frame.lambdaId !== carried.frame.lambda)
      return undefined
    block = { kind: 'frame', host: carried.frame.host }
    lambda = frame.lambda.id
  }
  let source: CreationSource | undefined
  if (carried.source != null) {
    const { name, named } = carried.source
    const binding = carried.source.binding && db.idFromExternal(carried.source.binding)
    if (named && (binding == null || db.getOutputPortIdentifier(binding) !== name)) return undefined
    source = { name, binding: named ? binding : undefined }
  }
  if (carried.continues == null) return { block, source }
  const returned = carried.continues.returned && db.idFromExternal(carried.continues.returned)
  if (lambda == null || returned == null) return undefined
  return {
    block,
    insertion: { kind: 'continueResult', binding: carried.continues.binding, lambda, returned },
    source,
  }
}

/** An open component browser, as {@link ViewCarryOver} keeps it. */
export interface CarriedComponentBrowser {
  readonly usage:
    | {
        readonly type: 'newNode'
        readonly target?: CarriedCreationTarget | undefined
        /**
         * The port the browser was opened from (`Usage.sourcePort`), when from one: the edge drawn
         * into the browser starts there, and the suggestions are filtered by its type.
         */
        readonly sourcePort?: ExternalId | undefined
      }
    | { readonly type: 'editNode'; readonly node: NodeId }
  readonly position: { readonly x: number; readonly y: number }
  readonly input: CarriedComponentBrowserInput
}

/**
 * The graph editor's view state carried over a session replacement. The node ids are external
 * ids, which the module's carry-over keeps. The right panel and its tab, the bottom dock's tab and
 * the viewport outlive the view already (they are kept above it, or in local storage).
 */
export interface ViewCarryOver {
  readonly selection: readonly NodeId[]
  readonly dockOpen: boolean
  readonly componentBrowser: CarriedComponentBrowser | undefined
}

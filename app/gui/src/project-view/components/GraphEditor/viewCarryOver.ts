/**
 * @file The graph editor's view state that a replacement of its project's ydoc server session
 * carries over to the view made with the new stores (`reconnectProject` in
 * `$/providers/openedProjects`).
 */
import type { NodeId } from '$/providers/openedProjects/graph'
import { METHOD_TARGET, type CreationTarget } from '$/providers/openedProjects/graph/frameInsertion'
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import type { ComponentBrowserMode } from '@/components/ComponentBrowser/input'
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
 * Where the node being created in the component browser is written, when that is a function
 * frame's lambda (`CreationTarget`), by ids that outlive the session: the stores are made again,
 * and with them every id of the module's tree but the external ones.
 */
export interface CarriedCreationTarget {
  /** The node whose frame it is. */
  readonly host: NodeId
  /** The result the new node continues (`FrameInsertion`), when it continues one. */
  readonly continues?:
    | {
        readonly binding: Identifier | undefined
        readonly lambda: ExternalId
        readonly returned: ExternalId
      }
    | undefined
}

/** What {@link ViewCarryOver} keeps of `target`; nothing for the method, which needs no keeping. */
export function carryCreationTarget(
  target: CreationTarget,
  db: Pick<GraphDb, 'idToExternal'>,
): CarriedCreationTarget | undefined {
  if (target.block.kind !== 'frame') return undefined
  const host = target.block.host
  const insertion = target.insertion
  if (insertion?.kind !== 'continueResult') return { host }
  const lambda = db.idToExternal(insertion.lambda)
  const returned = db.idToExternal(insertion.returned)
  if (lambda == null || returned == null) return { host }
  return { host, continues: { binding: insertion.binding, lambda, returned } }
}

/**
 * The target `carried` was, in the stores made for the new session: the method for none.
 * `undefined` when its frame is gone or closed (the session's changes may have taken the host, its
 * function, or the frame's open state): there is nowhere to write the node, and the method is not
 * where the user was writing it. A result that cannot be found again is not continued; whether one
 * that is found is still the result is checked when the node is created (`settleInsertion`).
 */
export function restoreCreationTarget(
  carried: CarriedCreationTarget | undefined,
  db: Pick<GraphDb, 'getOpenNodeFrame' | 'idFromExternal'>,
): CreationTarget | undefined {
  if (carried == null) return METHOD_TARGET
  if (db.getOpenNodeFrame(carried.host) == null) return undefined
  const block = { kind: 'frame', host: carried.host } as const
  const lambda = carried.continues && db.idFromExternal(carried.continues.lambda)
  const returned = carried.continues && db.idFromExternal(carried.continues.returned)
  if (carried.continues == null || lambda == null || returned == null) return { block }
  return {
    block,
    insertion: { kind: 'continueResult', binding: carried.continues.binding, lambda, returned },
  }
}

/** An open component browser, as {@link ViewCarryOver} keeps it. */
export interface CarriedComponentBrowser {
  readonly usage:
    | { readonly type: 'newNode'; readonly target?: CarriedCreationTarget | undefined }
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

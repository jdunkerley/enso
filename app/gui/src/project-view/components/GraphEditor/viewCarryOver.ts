/**
 * @file The graph editor's view state that a replacement of its project's ydoc server session
 * carries over to the view made with the new stores (`reconnectProject` in
 * `$/providers/openedProjects`).
 */
import type { NodeId } from '$/providers/openedProjects/graph'
import {
  METHOD_TARGET,
  returnedExpression,
  type CreationSource,
  type CreationTarget,
} from '$/providers/openedProjects/graph/frameInsertion'
import type { FunctionFrame } from '$/providers/openedProjects/graph/functionFrame'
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
 * (`CreationTarget`), in a form that outlives the session: the stores are made again, and with
 * them every id of the module's tree.
 *
 * An external id is kept over the replacement only for an AST that has node metadata (a node with
 * a saved place, a host with a frame: `module/carryOver.ts`); any other AST of the new session's
 * tree has a new one, unless the file brought its own. A function, an identifier and a line with
 * no saved place are therefore carried by their external id and by what they read as: found again
 * by the id when the new tree has it, else by the code or the name.
 */
export interface CarriedCreationTarget {
  /**
   * The function frame the node is written in: the node whose frame it is, and the frame's
   * function as it was, by its id and by its code. None for the method.
   */
  readonly frame?:
    | {
        readonly host: NodeId
        readonly lambda: ExternalId | undefined
        readonly code: string | undefined
      }
    | undefined
  /**
   * The value the node is made from (`CreationSource`): the name the draft reads it by, and the
   * identifier that binds the name. `named` is false for a value with no name yet (the line a
   * function frame returns, `continues`).
   */
  readonly source?:
    | {
        readonly name: Identifier
        readonly named: boolean
        readonly binding: ExternalId | undefined
      }
    | undefined
  /**
   * The result the new node continues (`FrameInsertion`), when it continues one: the returned
   * expression by its id and by its code.
   */
  readonly continues?:
    | {
        readonly binding: Identifier | undefined
        readonly returned: ExternalId | undefined
        readonly code: string | undefined
      }
    | undefined
}

/** Code compared by what it says: its spacing and line breaks are not part of it. */
function normalized(code: string): string {
  return code.replace(/\s+/g, ' ').trim()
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
  const frame = block.kind === 'frame' ? db.getNodeFrame(block.host) : undefined
  const continued = insertion?.kind === 'continueResult' ? insertion : undefined
  // A draft that continues a result says which function it was written in; any other is written
  // in the function its frame has now. The code is the frame's when that is the same function.
  const lambda = continued?.lambda ?? frame?.lambda.id
  const returned = frame && returnedExpression(frame)
  return {
    frame:
      block.kind === 'frame' ?
        {
          host: block.host,
          lambda: lambda != null ? db.idToExternal(lambda) : undefined,
          code:
            frame != null && frame.lambda.id === lambda ?
              normalized(frame.lambda.code())
            : undefined,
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
      continued != null ?
        {
          binding: continued.binding,
          returned: db.idToExternal(continued.returned),
          code: returned?.id === continued.returned ? normalized(returned.code()) : undefined,
        }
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
 *   values the draft reads. The function is the same when it has the id it had, or, in a tree
 *   whose ids are new, when it reads as the same code;
 * - the value it is made from is gone, or its identifier no longer binds the name the draft reads
 *   it by. In a tree whose ids are new, the value is the one the name means where the lines of the
 *   block read it;
 * - the result it continues is gone: the expression with the id it had, or, in a tree whose ids
 *   are new, the expression the function returns now when it reads as the same code.
 *
 * Whether a result that is found is still the result, and whether the draft's name still means the
 * source where the node is written, is checked when the node is created (`settleInsertion`,
 * `createNodes`).
 */
export function restoreCreationTarget(
  carried: CarriedCreationTarget | undefined,
  db: Pick<
    GraphDb,
    | 'getOpenNodeFrame'
    | 'idFromExternal'
    | 'getOutputPortIdentifier'
    | 'resolveIdentifier'
    | 'getNodeFirstOutputPort'
  >,
): CreationTarget | undefined {
  if (carried == null) return METHOD_TARGET
  let block: CreationTarget['block'] = METHOD_TARGET.block
  let frame: FunctionFrame | undefined
  if (carried.frame != null) {
    frame = db.getOpenNodeFrame(carried.frame.host)
    if (frame == null) return undefined
    const { lambda, code } = carried.frame
    const sameFunction =
      (lambda != null && frame.lambdaId === lambda) ||
      (code != null && normalized(frame.lambda.code()) === code)
    if (!sameFunction) return undefined
    block = { kind: 'frame', host: carried.frame.host }
  }
  let source: CreationSource | undefined
  if (carried.source != null) {
    const { name, named } = carried.source
    let binding = carried.source.binding && db.idFromExternal(carried.source.binding)
    if (named && binding == null) {
      const meant = db.resolveIdentifier(name, block)
      binding =
        meant == null ? undefined
        : 'node' in meant ? db.getNodeFirstOutputPort(meant.node)
        : meant.parameter
    }
    if (named && (binding == null || db.getOutputPortIdentifier(binding) !== name)) return undefined
    source = { name, binding: named ? binding : undefined }
  }
  if (carried.continues == null) return { block, source }
  if (frame == null) return undefined
  let returned = carried.continues.returned && db.idFromExternal(carried.continues.returned)
  if (returned == null && carried.continues.code != null) {
    const now = returnedExpression(frame)
    if (now != null && normalized(now.code()) === carried.continues.code) returned = now.id
  }
  if (returned == null) return undefined
  return {
    block,
    insertion: {
      kind: 'continueResult',
      binding: carried.continues.binding,
      lambda: frame.lambda.id,
      returned,
    },
    source,
  }
}

/**
 * The port a restored browser is made from (`Usage.sourcePort`): the identifier that binds the
 * source's name, or, for a source with no name yet, the returned expression the draft continues.
 */
export function restoredSourcePort(target: CreationTarget): Ast.AstId | undefined {
  if (target.source == null) return undefined
  if (target.source.binding != null) return target.source.binding
  return target.insertion?.kind === 'continueResult' ? target.insertion.returned : undefined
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

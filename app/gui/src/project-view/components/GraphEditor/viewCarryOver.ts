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
import { Ast } from '@/util/ast'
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
 * no saved place are therefore carried by their external id and by what they are: found again by
 * the id when the new tree has it, else by their code ({@link comparableCode}) or their place.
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
   * function frame returns, `fromResult`). `at` says what binds the name, for a tree in which the
   * identifier has a new id: a name alone does not (a line of a function may bind the name of its
   * parameter, and a name may be given to another line while the connection is restarted).
   */
  readonly source?:
    | {
        readonly name: Identifier
        readonly named: boolean
        readonly binding: ExternalId | undefined
        readonly at?: CarriedBinding | undefined
      }
    | undefined
  /**
   * The returned line the new node is made from (`FrameInsertion`'s `fromResult`), when it is made
   * from one: the name chosen for it, and the returned expression by its id and by its code.
   */
  readonly fromResult?:
    | {
        readonly binding: Identifier
        readonly returned: ExternalId | undefined
        readonly code: string | undefined
      }
    | undefined
}

/**
 * What binds a carried source's name: a parameter of the frame's function, by its place among the
 * parameters (`parameter`), or a node of the block, by the code of its expression (`line`).
 */
export type CarriedBinding = { readonly parameter: number } | { readonly line: string }

/**
 * The code of `ast` as it is compared over a session: its tokens in order, whatever the spacing
 * and the line breaks between them, with every text literal as it is written. Spacing between
 * tokens is not part of what code says; inside a literal it is (`"a  b"` is another text than
 * `"a b"`).
 */
export function comparableCode(ast: Ast.Ast): string {
  const parts: string[] = []
  const collect = (ast: Ast.Ast) => {
    if (ast instanceof Ast.TextLiteral) {
      parts.push(ast.code())
      return
    }
    for (const child of ast.children()) {
      if (!Ast.isToken(child)) collect(child)
      else if (child.code().trim() !== '') parts.push(child.code())
    }
  }
  collect(ast)
  return parts.join(' ')
}

/**
 * What {@link ViewCarryOver} keeps of `target`; nothing for the method with no source, which needs
 * no keeping.
 */
export function carryCreationTarget(
  target: CreationTarget,
  db: Pick<
    GraphDb,
    'idToExternal' | 'getNodeFrame' | 'getPatternExpressionNodeId' | 'nodeIdToNode'
  >,
): CarriedCreationTarget | undefined {
  const { block, insertion, source } = target
  if (block.kind !== 'frame' && source == null) return undefined
  const frame = block.kind === 'frame' ? db.getNodeFrame(block.host) : undefined
  const fromResult = insertion?.kind === 'fromResult' ? insertion : undefined
  // A draft made from a returned line says which function it was written in; any other is written
  // in the function its frame has now. The code is the frame's when that is the same function.
  const lambda = fromResult?.lambda ?? frame?.lambda.id
  const returned = frame && returnedExpression(frame)
  return {
    frame:
      block.kind === 'frame' ?
        {
          host: block.host,
          lambda: lambda != null ? db.idToExternal(lambda) : undefined,
          code:
            frame != null && frame.lambda.id === lambda ? comparableCode(frame.lambda) : undefined,
        }
      : undefined,
    source:
      source != null ?
        {
          name: source.name,
          named: source.binding != null,
          binding: source.binding != null ? db.idToExternal(source.binding) : undefined,
          at: source.binding != null ? carriedBinding(source.binding, frame, db) : undefined,
        }
      : undefined,
    fromResult:
      fromResult != null ?
        {
          binding: fromResult.binding,
          returned: db.idToExternal(fromResult.returned),
          code: returned?.id === fromResult.returned ? comparableCode(returned) : undefined,
        }
      : undefined,
  }
}

/** What the identifier `binding` is: see {@link CarriedBinding}. */
function carriedBinding(
  binding: Ast.AstId,
  frame: FunctionFrame | undefined,
  db: Pick<GraphDb, 'getPatternExpressionNodeId' | 'nodeIdToNode'>,
): CarriedBinding | undefined {
  const parameter = frame?.inputs.findIndex((input) => input.source.id === binding) ?? -1
  if (parameter >= 0) return { parameter }
  const node = db.getPatternExpressionNodeId(binding)
  const expression = node != null ? db.nodeIdToNode.get(node)?.innerExpr : undefined
  return expression != null ? { line: comparableCode(expression) } : undefined
}

/**
 * The target `carried` was, in the stores made for the new session: the method for none.
 * `undefined` when any part of it cannot be found again as it was, and the draft is dropped rather
 * than written somewhere else or made from something else:
 * - its frame is gone or closed, or holds another function than the draft was written in (the
 *   session's changes may have taken the host, replaced its function, or closed the frame): the
 *   method is not where the user was writing the node, and a new function is not the one whose
 *   values the draft reads. The function is the same when it has the id it had, or, in a tree
 *   whose ids are new, when it is the same code ({@link comparableCode});
 * - the value it is made from is gone, or its identifier no longer binds the name the draft reads
 *   it by. In a tree whose ids are new, the value is found by what it was (`CarriedBinding`), not
 *   by its name alone: a parameter is the one in the same place of the function, if it still has
 *   the name; a node is the one of the block that binds the name with the same code, if there is
 *   exactly one. A line of the same name with other code is another value (the name was given to
 *   it meanwhile), and two that read the same cannot be told apart;
 * - the returned line it is made from is gone: the expression with the id it had, or, in a tree whose ids
 *   are new, the expression the function returns now when it is the same code.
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
    | 'bindingsIn'
    | 'nodeIdToNode'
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
      (code != null && comparableCode(frame.lambda) === code)
    if (!sameFunction) return undefined
    block = { kind: 'frame', host: carried.frame.host }
  }
  let source: CreationSource | undefined
  if (carried.source != null) {
    const { name, named, at } = carried.source
    let binding = carried.source.binding && db.idFromExternal(carried.source.binding)
    if (named && binding == null) binding = bindingAt(at, name, block, frame, db)
    if (named && (binding == null || db.getOutputPortIdentifier(binding) !== name)) return undefined
    source = { name, binding: named ? binding : undefined }
  }
  if (carried.fromResult == null) return { block, source }
  if (frame == null) return undefined
  let returned = carried.fromResult.returned && db.idFromExternal(carried.fromResult.returned)
  if (returned == null && carried.fromResult.code != null) {
    const now = returnedExpression(frame)
    if (now != null && comparableCode(now) === carried.fromResult.code) returned = now.id
  }
  if (returned == null) return undefined
  return {
    block,
    insertion: {
      kind: 'fromResult',
      binding: carried.fromResult.binding,
      lambda: frame.lambda.id,
      returned,
    },
    source,
  }
}

/** The identifier that binds `name` in `block` as `at` says, in a tree whose ids are new. */
function bindingAt(
  at: CarriedBinding | undefined,
  name: Identifier,
  block: CreationTarget['block'],
  frame: FunctionFrame | undefined,
  db: Pick<GraphDb, 'bindingsIn' | 'nodeIdToNode'>,
): Ast.AstId | undefined {
  if (at == null) return undefined
  if ('parameter' in at) {
    const input = frame?.inputs[at.parameter]
    return input != null && input.source.code() === name ? input.source.id : undefined
  }
  const same = db.bindingsIn(name, block).filter(({ node }) => {
    const expression = db.nodeIdToNode.get(node)?.innerExpr
    return expression != null && comparableCode(expression) === at.line
  })
  return same.length === 1 ? same[0]!.binding : undefined
}

/**
 * The port a restored browser is made from (`Usage.sourcePort`): the identifier that binds the
 * source's name, or, for a source with no name yet, the returned expression the draft is made from.
 */
export function restoredSourcePort(target: CreationTarget): Ast.AstId | undefined {
  if (target.source == null) return undefined
  if (target.source.binding != null) return target.source.binding
  return target.insertion?.kind === 'fromResult' ? target.insertion.returned : undefined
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

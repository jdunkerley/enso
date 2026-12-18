/** @file Writing new lines into the lambda of a function frame. */
import { functionFrameOf, type FunctionFrame } from '$/providers/openedProjects/graph/functionFrame'
import type { NodeBlock } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import type { Identifier, MutableModule } from '@/util/ast/abstract'
import { hasSyntaxError } from '@/util/ast/syntax'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import { spanMapToSpanGetter } from 'ydoc-shared/ast/idMap'

/**
 * Where new lines are asked to go in a function's body, by the rule "the result stays the result":
 * - `beforeResult`: before the returned line, so the function returns what it returned (at the end
 *   of a body that returns nothing);
 * - `continueResult`: the lines are made from the value the function returns and continue it: the
 *   last new line becomes the returned line. A returned line with no name is given `binding` first
 *   (`item * rate` becomes `scaled = item * rate`); a returned bare name gives way to the new line.
 *
 * A continuation is decided where the gesture starts (a component browser may stay open for
 * minutes, and two creations may be asked for in one tick, before the graph has read the first), so
 * it says what it continues: `lambda`, the function, and `returned`, the expression of the line the
 * function returned then. It is a request: {@link settleInsertion} reads the module again when the
 * lines are written, and what no longer is the returned line is not continued.
 */
export type FrameInsertion =
  | { kind: 'beforeResult' }
  | {
      kind: 'continueResult'
      binding: Identifier | undefined
      lambda: Ast.AstId
      returned: Ast.AstId
    }

/**
 * Where new lines are written, read off the module as it is when they are written: see
 * {@link FrameInsertion}, of which this is the part {@link insertFrameStatements} needs.
 */
export type SettledInsertion =
  { kind: 'beforeResult' } | { kind: 'continueResult'; binding: Identifier | undefined }

/**
 * Where new nodes' lines are written: the block, and for a function frame's lambda, where in it
 * (before the returned line when not said).
 */
export interface CreationTarget {
  block: NodeBlock
  insertion?: FrameInsertion | undefined
}

/** New nodes written into the method's body: what creating a node means outside any frame. */
export const METHOD_TARGET: CreationTarget = Object.freeze({
  block: Object.freeze({ kind: 'method' }),
})

const LAMBDA_OPERATOR = '->'

function isLambda(ast: Ast.Ast | undefined): ast is Ast.MutableOprApp {
  if (!(ast instanceof Ast.MutableOprApp) || ast.lhs == null || ast.rhs == null) return false
  const opr = ast.operator
  return opr.ok && opr.value.code() === LAMBDA_OPERATOR
}

/**
 * The block of the frame's lambda in `edit`. A lambda written on the call's line
 * (`item-> item * rate`) is rewritten to block form, its expression becoming the block's one line
 * (keeping its id, so the line's node and its metadata stay).
 *
 * A block cannot be written inside parentheses, nor before another argument, so the lambda is
 * first made the call's last argument, without its parentheses: `map (item-> item * 2)
 * on_problems=..Ignore` becomes `map on_problems=..Ignore item->`. That keeps the call's meaning
 * only when every argument after the lambda is named; with a positional argument after it, or when
 * the call is itself in parentheses, there is no block form and an error is returned. Nor is there
 * one for a body that is continued on the next line already (`item-> item` with `. round` below
 * it): as a line of a block, the continuation would be read as a line of its own. The caller also
 * checks what it wrote with {@link checkFrameBlock}.
 */
export function frameBodyAsBlock(
  edit: MutableModule,
  frame: FunctionFrame,
  hostExpression: Ast.Expression,
): Result<Ast.MutableBodyBlock> {
  if (frame.block) return Ok(edit.getVersion(frame.block))
  if (frame.bodyAst.code().includes('\n'))
    return Err('A function continued on the next line cannot be given more lines.')
  const lambda = edit.getVersion(frame.lambda)
  const moved = makeLastArgument(edit, lambda, hostExpression)
  if (!moved.ok) return moved
  // A lambda of a curried chain written in parentheses (`acc-> (item-> acc + item)`) loses them:
  // the block is the innermost lambda's.
  let innermost: Ast.MutableOprApp = lambda
  for (;;) {
    const rhs: Ast.MutableExpression | undefined = innermost.rhs
    const inner = Ast.unwrapGroups(rhs)
    if (!isLambda(inner)) break
    if (inner.id !== rhs?.id) innermost.setRhs(inner.take())
    innermost = inner
  }
  const body = innermost.rhs
  if (body == null) return Err('The function has no body.')
  if (body instanceof Ast.MutableBodyBlock) return Ok(body)
  const block = Ast.BodyBlock.new([], edit)
  block.push(body.take())
  innermost.setRhsBlock(block)
  return Ok(block)
}

/**
 * Whether the expression reads as one operand wherever it is written, so that it can be a named
 * argument's value with no parentheses (`name=value`). Anything else (an application, an operator
 * expression, a negative number, a lambda) is one only in parentheses.
 */
function isSingleOperand(ast: Ast.Ast): boolean {
  return (
    ast instanceof Ast.Ident ||
    ast instanceof Ast.NumericLiteral ||
    ast instanceof Ast.TextLiteral ||
    ast instanceof Ast.Vector ||
    ast instanceof Ast.Group ||
    ast instanceof Ast.Wildcard ||
    ast instanceof Ast.PropertyAccess ||
    ast instanceof Ast.AutoscopedIdentifier
  )
}

/**
 * Make `lambda` the last argument of the call `hostExpression`, outside parentheses, moving the
 * (named) arguments after it before it. See {@link frameBodyAsBlock}. The call's applications stay
 * and exchange their arguments, so the call is the node it was (its id, its metadata, its open
 * frame), also after an undo.
 *
 * A named argument written in parentheses (`(on_problems = choose_policy 0)`) is moved as
 * `on_problems=(choose_policy 0)`: the parentheses that grouped the whole argument group its value
 * now. Without them the value's own arguments would be the call's (`on_problems=choose_policy 0`
 * passes `0` to the call).
 */
function makeLastArgument(
  edit: MutableModule,
  lambda: Ast.MutableOprApp,
  hostExpression: Ast.Expression,
): Result<void> {
  // The call's applications, outermost first: the last argument's is the first.
  const apps: Ast.MutableApp[] = []
  for (
    let call: Ast.Ast = edit.getVersion(hostExpression);
    call instanceof Ast.MutableApp;
    call = call.function
  )
    apps.push(call)
  const index = apps.findIndex((app) => Ast.unwrapGroups(app.argument).id === lambda.id)
  const own = apps[index]
  if (own == null)
    return Err('A function written in a call in parentheses cannot be given more lines.')
  if (index === 0) {
    // The last argument already: only its parentheses go.
    if (own.argument.id !== lambda.id) own.argument.replace(lambda.take())
    return Ok()
  }
  const after = apps.slice(0, index)
  if (after.some((app) => app.argumentName == null))
    return Err('A function followed by another argument cannot be given more lines.')
  // The arguments in their new order, innermost first: those that were after the lambda, then it.
  const moved = [...after].reverse().map((app) => {
    const value = app.argument.take()
    return {
      name: app.argumentName?.code() as Identifier | undefined,
      value: isSingleOperand(value) ? value : Ast.Group.new(edit, value),
    }
  })
  moved.push({ name: own.argumentName?.code() as Identifier | undefined, value: lambda.take() })
  const slots = apps.slice(0, index + 1).reverse()
  slots.forEach((app, slot) => {
    const { name, value } = moved[slot]!
    app.setNamedArgument(name, value)
  })
  return Ok()
}

/** The expression of the line the frame's function returns, a node's or a bare name's; none when it returns nothing. */
export function returnedExpression(frame: FunctionFrame): Ast.Expression | undefined {
  const result = frame.result
  if (result.kind === 'node') return frame.output?.expression
  if (result.kind !== 'name') return undefined
  const line = result.line
  return line instanceof Ast.ExpressionStatement ? line.expression : (line as Ast.Expression)
}

function readsName(ast: Ast.Ast, name: string): boolean {
  let found = false
  Ast.visitRecursive(ast, (child) => {
    if (child instanceof Ast.Ident && child.code() === name) found = true
    return !found
  })
  return found
}

/**
 * What the insertion asked for means now: `frame` is the function as the module has it when the
 * lines are written, which may not be as it was when the insertion was decided (see
 * {@link FrameInsertion}). The lines continue the result only when
 * - the function is the one the gesture started in, and the line it returns is the line it
 *   returned then (another edit may have changed the result since: the new lines must not replace
 *   or rename a line they were not made from); and
 * - the last new line, `last`, reads the returned value (by the name it has, or is to be given):
 *   the result stays the result unless the new node is made from it. In a component browser opened
 *   from the returned node, the user may have typed something else.
 *
 * Otherwise they go before the returned line, as any other line. When the returned line is given
 * a name, the name must be free still: if `nameTaken` says it is not (another edit took it while
 * the browser was open), the line is given `freshName()`, and `rename` says so: the new lines were
 * written with the old name and must read the new one.
 */
export function settleInsertion(
  frame: FunctionFrame,
  asked: FrameInsertion | undefined,
  last: Ast.Ast | undefined,
  nameTaken: (name: Identifier) => boolean,
  freshName: () => Identifier,
): { insertion: SettledInsertion; rename?: { from: Identifier; to: Identifier } } {
  const before = { insertion: { kind: 'beforeResult' } } as const
  if (asked?.kind !== 'continueResult' || last == null) return before
  if (frame.lambda.id !== asked.lambda) return before
  if (returnedExpression(frame)?.id !== asked.returned) return before
  const result = frame.result
  if (result.kind === 'name') {
    if (!readsName(last, result.name)) return before
    return { insertion: { kind: 'continueResult', binding: undefined } }
  }
  if (result.kind !== 'node' || asked.binding == null) return before
  if (!readsName(last, asked.binding)) return before
  if (!nameTaken(asked.binding))
    return { insertion: { kind: 'continueResult', binding: asked.binding } }
  const to = freshName()
  return {
    insertion: { kind: 'continueResult', binding: to },
    rename: { from: asked.binding, to },
  }
}

/**
 * Insert `statements` into the body of the frame's lambda (see {@link SettledInsertion}), making
 * the body a block first when it is one expression (see {@link frameBodyAsBlock}). With
 * `continueResult`, the last of `statements` must be an expression statement: it becomes the
 * returned line. `frame` and `hostExpression` are read in `edit`: a frame of the graph database
 * may be a tick behind the module.
 */
export function insertFrameStatements(
  edit: MutableModule,
  frame: FunctionFrame,
  hostExpression: Ast.Expression,
  statements: Ast.Owned<Ast.MutableStatement>[],
  insertion: SettledInsertion,
): Result<void> {
  // A one-line function that returns a bare name (`item-> item`), continued by one line, stays on
  // its line: the new expression takes the name's place.
  const only = statements.length === 1 ? statements[0] : undefined
  if (
    !frame.block &&
    insertion.kind === 'continueResult' &&
    insertion.binding == null &&
    only instanceof Ast.MutableExpressionStatement
  ) {
    edit.getVersion(frame.bodyAst).replace(only.expression.take())
    return Ok()
  }
  const intended = intendedCall(edit.getVersion(hostExpression), frame.lambda.id)
  const blockResult = frameBodyAsBlock(edit, frame, hostExpression)
  if (!blockResult.ok) return blockResult
  const block = blockResult.value
  const lines = block.lines
  let lastIndex = lines.length - 1
  while (lastIndex >= 0 && lines[lastIndex]!.statement == null) lastIndex--
  const last = lines[lastIndex]?.statement?.node
  const returnsValue = last instanceof Ast.MutableExpressionStatement
  if (insertion.kind === 'beforeResult' || !returnsValue) {
    // Before the returned line; at the end of a body that returns nothing.
    block.insert(returnsValue ? lastIndex : lastIndex + 1, ...statements)
  } else if (insertion.binding != null) {
    // The returned line is given a name, and stays as the line the new ones continue.
    const documentation = last.mutableDocumentationText().toString() || undefined
    const expression = last.expression.take()
    last.replace(Ast.Assignment.new(insertion.binding, expression, { edit, documentation }))
    block.insert(lastIndex + 1, ...statements)
  } else {
    // The returned line is the bare name of the value continued: the last new line takes its place.
    block.updateLines((lines) => {
      lines.splice(lastIndex, 1)
      return lines
    })
    block.insert(lastIndex, ...statements)
  }
  return checkFrameBlock(edit, hostExpression, intended, block)
}

/** A call as it is meant to read: what it calls, and its arguments in order. */
interface CallShape {
  callee: string
  /** `code` is the value without the parentheses around it; `lambda` marks the frame's function. */
  args: { name: string | undefined; code: string; lambda: boolean }[]
}

/** Code compared by what it says: its spacing and line breaks are not part of it. */
function normalized(code: string): string {
  return code.replace(/\s+/g, ' ').trim()
}

function callShape(call: Ast.Ast, lambda: Ast.AstId | undefined): CallShape {
  const args: CallShape['args'] = []
  let callee: Ast.Ast = Ast.unwrapGroups(call)
  for (; callee instanceof Ast.App; callee = callee.function) {
    const value = Ast.unwrapGroups(callee.argument)
    args.unshift({
      name: callee.argumentName?.code(),
      code: normalized(value.code()),
      lambda: value.id === lambda,
    })
  }
  return { callee: normalized(callee.code()), args }
}

/**
 * The host's call as it must read once the frame's function has a block: its arguments as they are,
 * with the function last (see {@link frameBodyAsBlock}).
 */
function intendedCall(host: Ast.Ast, lambda: Ast.AstId): CallShape {
  const { callee, args } = callShape(host, lambda)
  return {
    callee,
    args: [...args.filter((arg) => !arg.lambda), ...args.filter((arg) => arg.lambda)],
  }
}

/**
 * Check that the host's call, as written in `edit`, reads back as what was meant, and refuse the
 * edit rather than write it otherwise (a form of call or of body this file does not know how to
 * give a block to):
 * - a call with a block lambda and no syntax error;
 * - when `intended` is given, the same call: what it calls, and its arguments by name and value,
 *   with the function last (an argument moved before the function must not be read as two, nor take
 *   the function's place as the frame);
 * - when `block` is given, the function's block as it is in `edit`: the same lines in the same
 *   order (a line printed at another indentation than its neighbours would be read as part of
 *   one of them, or as another block).
 */
export function checkFrameBlock(
  edit: MutableModule,
  hostExpression: Ast.Expression,
  intended?: CallShape,
  block?: Ast.BodyBlock,
): Result<void> {
  const refused = Err('The function cannot be written with more than one line here.')
  const root = edit.root()
  if (root == null) return refused
  // Printed from the module's root: a new line's indentation follows from the lines around it.
  const { code, info } = Ast.printWithSpans(root)
  const span = spanMapToSpanGetter(info.nodes)(hostExpression.id)
  const reparsed = span && Ast.parseExpression(code.slice(span.from, span.to))
  const frame = reparsed && functionFrameOf(reparsed)
  if (reparsed == null || hasSyntaxError(reparsed) || !frame?.isBlock) return refused
  if (intended) {
    const written = callShape(reparsed, frame.lambda.id)
    const same =
      written.callee === intended.callee &&
      written.args.length === intended.args.length &&
      written.args.every((arg, index) => {
        const meant = intended.args[index]!
        if (arg.name !== meant.name || arg.lambda !== meant.lambda) return false
        return arg.lambda ? index === written.args.length - 1 : arg.code === meant.code
      })
    if (!same) return refused
  }
  if (block) {
    const lines = (body: Ast.BodyBlock) =>
      [...body.statements()].map((statement) => normalized(statement.code()))
    const meant = lines(block)
    const written = frame.block ? lines(frame.block) : []
    if (meant.length !== written.length || meant.some((line, i) => line !== written[i]))
      return refused
  }
  return Ok()
}

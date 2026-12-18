/** @file Writing new lines into the lambda of a function frame. */
import { functionFrameOf, type FunctionFrame } from '$/providers/openedProjects/graph/functionFrame'
import type { NodeBlock } from '$/providers/openedProjects/graph/graphDatabase'
import { Ast } from '@/util/ast'
import type { Identifier, MutableModule } from '@/util/ast/abstract'
import { hasSyntaxError } from '@/util/ast/syntax'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import { spanMapToSpanGetter } from 'ydoc-shared/ast/idMap'

/**
 * Where new lines go in a function's body, by the rule "the result stays the result":
 * - `beforeResult`: before the returned line, so the function returns what it returned (at the end
 *   of a body that returns nothing);
 * - `continueResult`: the lines are made from the value the function returns and continue it: the
 *   last new line becomes the returned line. A returned line with no name is given `binding` first
 *   (`item * rate` becomes `scaled = item * rate`); a returned bare name gives way to the new line.
 */
export type FrameInsertion =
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
 * The block of the frame's lambda in `edit`, and the host's call there (`hostExpression`, or what
 * took its place). A lambda written on the call's line (`item-> item * rate`) is rewritten to block
 * form, its expression becoming the block's one line (keeping its id, so the line's node and its
 * metadata stay).
 *
 * A block cannot be written inside parentheses, nor before another argument, so the lambda is
 * first made the call's last argument, without its parentheses: `map (item-> item * 2)
 * on_problems=..Ignore` becomes `map on_problems=..Ignore item->`. That keeps the call's meaning
 * only when every argument after the lambda is named; with a positional argument after it, or when
 * the call is itself in parentheses, there is no block form and an error is returned (the caller
 * also checks what it wrote with {@link checkFrameBlock}).
 */
export function frameBodyAsBlock(
  edit: MutableModule,
  frame: FunctionFrame,
  hostExpression: Ast.Expression,
): Result<{ block: Ast.MutableBodyBlock; host: Ast.Expression }> {
  if (frame.block) return Ok({ block: edit.getVersion(frame.block), host: hostExpression })
  const lambda = edit.getVersion(frame.lambda)
  const moved = makeLastArgument(edit, lambda, hostExpression)
  if (!moved.ok) return moved
  const host = moved.value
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
  if (body instanceof Ast.MutableBodyBlock) return Ok({ block: body, host })
  const block = Ast.BodyBlock.new([], edit)
  block.push(body.take())
  innermost.setRhsBlock(block)
  return Ok({ block, host })
}

/**
 * Make `lambda` the last argument of the call `hostExpression`, outside parentheses, moving the
 * (named) arguments after it before it. See {@link frameBodyAsBlock}. Returns the call: the same
 * expression, or when arguments moved a new one that took its place, with its identity (its
 * external id and metadata: the node it is, and the node's open frame).
 */
function makeLastArgument(
  edit: MutableModule,
  lambda: Ast.MutableOprApp,
  hostExpression: Ast.Expression,
): Result<Ast.Expression> {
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
  const outermost = apps[0]
  if (own == null || outermost == null)
    return Err('A function written in a call in parentheses cannot be given more lines.')
  if (index === 0) {
    // The last argument already: only its parentheses go.
    if (own.argument.id !== lambda.id) own.argument.replace(lambda.take())
    return Ok(outermost)
  }
  const after = apps.slice(0, index)
  if (after.some((app) => app.argumentName == null))
    return Err('A function followed by another argument cannot be given more lines.')
  // The arguments in their new order: those that were after the lambda, then the lambda. The
  // applications are made anew, so that each argument is spaced as its new place needs.
  const moved = [...after].reverse().map((app) => ({
    name: app.argumentName?.code() as Identifier | undefined,
    value: app.argument.take(),
  }))
  moved.push({ name: own.argumentName?.code() as Identifier | undefined, value: lambda.take() })
  let call: Ast.Owned<Ast.MutableExpression> = own.function.take()
  for (const { name, value } of moved) call = Ast.App.new(edit, call, name, value)
  const replacement = call
  outermost.replaceValue(replacement)
  return Ok(replacement)
}

/**
 * Insert `statements` into the body of the frame's lambda (see {@link FrameInsertion}), making the
 * body a block first when it is one expression (see {@link frameBodyAsBlock}). With
 * `continueResult`, the last of `statements` must be an expression statement: it becomes the
 * returned line.
 */
export function insertFrameStatements(
  edit: MutableModule,
  frame: FunctionFrame,
  hostExpression: Ast.Expression,
  statements: Ast.Owned<Ast.MutableStatement>[],
  insertion: FrameInsertion,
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
  const blockResult = frameBodyAsBlock(edit, frame, hostExpression)
  if (!blockResult.ok) return blockResult
  const { block, host } = blockResult.value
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
  return checkFrameBlock(edit, host)
}

/**
 * Check that the host's call, as written in `edit`, reads back as a call with a block lambda and
 * no syntax error: an edit that would not is refused rather than written (a form of call this file
 * does not know how to give a block to).
 */
export function checkFrameBlock(edit: MutableModule, hostExpression: Ast.Expression): Result<void> {
  const refused = Err('The function cannot be written with more than one line here.')
  const root = edit.root()
  if (root == null) return refused
  // Printed from the module's root: a new line's indentation follows from the lines around it.
  const { code, info } = Ast.printWithSpans(root)
  const span = spanMapToSpanGetter(info.nodes)(hostExpression.id)
  const reparsed = span && Ast.parseExpression(code.slice(span.from, span.to))
  const frame = reparsed && functionFrameOf(reparsed)
  return reparsed == null || hasSyntaxError(reparsed) || !frame?.isBlock ? refused : Ok()
}

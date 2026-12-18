/** @file Writing new lines into the lambda of a function frame. */
import { functionFrameOf, type FunctionFrame } from '$/providers/openedProjects/graph/functionFrame'
import type { NodeBlock } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import type { Identifier, MutableModule } from '@/util/ast/abstract'
import { AliasAnalyzer } from '@/util/ast/aliasAnalysis'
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
 * lines are written, and what no longer is the returned line is not continued. What the new lines
 * are made from is said beside it ({@link CreationSource}): lines that read a value which can no
 * longer be read are not written at all.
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
  | {
      kind: 'beforeResult'
      /**
       * A line of the body with no name (the statement `line`) that the new lines read by `binding`:
       * it is given the name where it stands.
       */
      named?: { line: Ast.AstId; binding: Identifier } | undefined
    }
  | { kind: 'continueResult'; binding: Identifier | undefined }

/**
 * The value new nodes are made from (the port the gesture started at), as their code reads it: by
 * `name`. `binding` is the identifier that binds the name (a line's, a parameter's, a node's of the
 * graph); a value with no name yet (the line a function frame returns, `FrameInsertion.returned`)
 * has none, and `name` is the one it is to be given.
 *
 * The name is all the new nodes' code holds of the source, and it is written before the nodes are
 * (a component browser's draft). So it is checked as they are written: lines that read `name` are
 * written only where the name means this value, and refused otherwise (see {@link settleInsertion}
 * and `createNodes`). Code that does not read the name is not concerned.
 */
export interface CreationSource {
  name: Identifier
  binding: Ast.AstId | undefined
}

/**
 * Where new nodes' lines are written: the block, and for a function frame's lambda, where in it
 * (before the returned line when not said); and what they are made from, when from a value.
 */
export interface CreationTarget {
  block: NodeBlock
  insertion?: FrameInsertion | undefined
  source?: CreationSource | undefined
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
 * only when every argument after the lambda is named, and none of them has the name of the
 * parameter the lambda fills (see {@link makeLastArgument}: `filledParameter`, from the call's
 * information, `parameterFilledBy`); with a positional argument after it, or when the call is
 * itself in parentheses, there is no block form and an error is returned. Nor is there one for a
 * body that is continued on the next line already (`item-> item` with `. round` below it): as a
 * line of a block, the continuation would be read as a line of its own. The caller also checks what
 * it wrote with {@link checkFrameBlock}.
 */
export function frameBodyAsBlock(
  edit: MutableModule,
  frame: FunctionFrame,
  hostExpression: Ast.Expression,
  filledParameter?: string | undefined,
): Result<Ast.MutableBodyBlock> {
  if (frame.block) return Ok(edit.getVersion(frame.block))
  if (frame.bodyAst.code().includes('\n'))
    return Err('A function continued on the next line cannot be given more lines.')
  const lambda = edit.getVersion(frame.lambda)
  const moved = makeLastArgument(edit, lambda, hostExpression, filledParameter)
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

/** Why a function cannot be a call's last argument, behind other arguments. */
type FunctionLastRefusal =
  | { kind: 'positional' }
  | { kind: 'callUnknown' }
  | { kind: 'sameName'; parameter: string }
  | { kind: 'ownName'; parameter: string }

/**
 * Whether a call's function argument may be written last, behind the arguments named `before`
 * (`undefined` for one given by position), with the meaning it has when written before them; the
 * reason when not. `functionName` is the name the function is given by, if any; `filledParameter`
 * the parameter it fills by the call's information (`parameterFilledBy`). See
 * {@link makeLastArgument} for why the order matters.
 */
function functionLastRefusal(
  functionName: string | undefined,
  before: (string | undefined)[],
  filledParameter: string | undefined,
): FunctionLastRefusal | undefined {
  if (before.some((name) => name == null)) return { kind: 'positional' }
  // Given by name, the function is the first parameter of that name the call chain still has open;
  // a later argument of the same name is the next one's. Exchanged, each would be given to the
  // other's function.
  if (functionName != null)
    return before.includes(functionName) ? { kind: 'ownName', parameter: functionName } : undefined
  if (filledParameter == null) return { kind: 'callUnknown' }
  if (before.includes(filledParameter)) return { kind: 'sameName', parameter: filledParameter }
  return undefined
}

/**
 * Give `call`, a call whose last argument is a function that spans lines, the argument
 * `name=value`, written before the function: `prices.map item->` and its block, given
 * `on_problems`, becomes `prices.map on_problems=..Ignore item->` and the block. A block can stand
 * neither in parentheses nor before another argument, so the argument cannot follow the function
 * as it does on one line.
 *
 * The rule is {@link makeLastArgument}'s: the argument must have a name, and a function given by
 * position must be known to fill another parameter than the one of that name (`filledParameter`,
 * from `parameterFilledBy`; unknown, the edit is refused). `call` stays the call's outermost
 * application, so the node keeps its root expression and with it its open frame. What was written
 * is read back from its text: it must be the same call with the new argument before the function
 * and no syntax error, and the function that is the node's frame (the first function among the
 * arguments, `functionFrameOf`) must be the one that was: a function written before the one of
 * several lines would be shown in its place. Otherwise nothing is changed and the reason is
 * returned.
 */
export function insertArgumentBeforeFunction(
  edit: MutableModule,
  call: Ast.MutableApp,
  name: Identifier | undefined,
  value: Ast.Owned<Ast.MutableExpression>,
  filledParameter: string | undefined,
): Result<void> {
  if (name == null)
    return Err(
      'An argument that cannot be given by name cannot be added to a function of several lines.',
    )
  const refusal = functionLastRefusal(call.argumentName?.code(), [name], filledParameter)
  if (refusal?.kind === 'callUnknown')
    return Err(
      'What the component calls is not known, so the argument cannot be written before its function. Run the component first, or write the argument in the code yourself.',
    )
  if (refusal != null)
    return Err(
      `An argument named as the parameter the function fills (${name}) cannot be written before it.`,
    )
  const intended = callShape(call, functionFrameOf(call)?.lambda.id)
  // A function written before the node's function, when that is the last: the first of a call's
  // functions is its frame.
  const takesFrame =
    intended.args[intended.args.length - 1]?.lambda === true && isLambda(Ast.unwrapGroups(value))
  intended.args.splice(intended.args.length - 1, 0, {
    name,
    code: normalized(Ast.unwrapGroups(value).code()),
    lambda: false,
  })
  const operand = isSingleOperand(value) ? value : Ast.Group.new(edit, value)
  call.function.update((callee) => Ast.App.new(edit, callee, name, operand))
  if (readsBackAs(edit, call, intended)) return Ok()
  call.function.update((added) => {
    assert(added instanceof Ast.MutableApp)
    return added.function.take()
  })
  if (takesFrame)
    return Err(
      'A function cannot be written before a function of several lines: it would be shown in its place.',
    )
  return Err('The argument cannot be written before the function here.')
}

/**
 * Whether `call`, as `edit` prints it in its place in the module, reads as the call `intended`
 * with a function of several lines as its last argument, the same function as the node's frame
 * (`lambda` of the intended arguments), and no syntax error.
 */
function readsBackAs(edit: MutableModule, call: Ast.Ast, intended: CallShape): boolean {
  const root = edit.root()
  if (root == null) return false
  const { code, info } = Ast.printWithSpans(root)
  const span = spanMapToSpanGetter(info.nodes)(call.id)
  const reparsed = span && Ast.parseExpression(code.slice(span.from, span.to))
  if (reparsed == null || hasSyntaxError(reparsed)) return false
  if (!(reparsed instanceof Ast.App) || !isLambda(Ast.unwrapGroups(reparsed.argument))) return false
  const written = callShape(reparsed, functionFrameOf(reparsed)?.lambda.id)
  return (
    written.callee === intended.callee &&
    written.args.length === intended.args.length &&
    written.args.every((arg, index) => {
      const meant = intended.args[index]!
      return arg.name === meant.name && arg.code === meant.code && arg.lambda === meant.lambda
    })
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
 *
 * The order of a call's arguments is part of its meaning where a name is given twice: with
 * `wrap f = add (f 1)` and `add n f = n + f`, `wrap (x-> x + 1) f=10` gives the function to `wrap`
 * and `f=10` to what `wrap` returns, and `wrap f=10 x-> x + 1` gives `10` to `wrap`. So a function
 * given by position is moved only behind arguments that are not named as the parameter it fills,
 * `filledParameter`; when that is not known (`undefined`: the engine has not said what the node
 * calls, and nothing else is taken for it, see `parameterFilledBy`), it cannot be shown that the
 * move is safe, and it is refused. A function given by name (`function=(x-> x)`) is its
 * parameter's wherever it stands among arguments of other names, and needs no call information; it
 * is not moved behind an argument of its own name, for the same reason (`wrap f=(x-> x + 1) f=10`
 * gives the function to `wrap`; `wrap f=10 f=x-> …` gives it `10`).
 */
function makeLastArgument(
  edit: MutableModule,
  lambda: Ast.MutableOprApp,
  hostExpression: Ast.Expression,
  filledParameter: string | undefined,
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
  const refusal = functionLastRefusal(
    own.argumentName?.code(),
    after.map((app) => app.argumentName?.code()),
    filledParameter,
  )
  if (refusal?.kind === 'positional')
    return Err('A function followed by another argument cannot be given more lines.')
  if (refusal?.kind === 'ownName')
    return Err(
      `A function followed by an argument that has its own name (${refusal.parameter}) cannot be given more lines.`,
    )
  if (refusal?.kind === 'callUnknown')
    return Err(
      'What the component calls is not known, so its function cannot be moved behind the named arguments after it. Run the component first, or move the function to the end of the call yourself.',
    )
  if (refusal?.kind === 'sameName')
    return Err(
      `A function followed by an argument named as the parameter it fills (${refusal.parameter}) cannot be given more lines.`,
    )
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

/**
 * The identifiers in `ast` that read a name from outside it, by name: the free occurrences of each
 * name, by the alias analysis of the code of `ast` alone. A name `ast` binds itself (the parameter
 * of a function in it, a line of a block in it) is not read from outside where it is bound: in
 * `item -> item + 1` nothing reads an outer `item`.
 */
export function freeReads(ast: Ast.Ast): Map<string, Ast.AstId[]> {
  const { code, info } = Ast.printWithSpans(ast)
  const analyzer = new AliasAnalyzer(code)
  analyzer.process()
  const getSpan = spanMapToSpanGetter(info.nodes)
  const reads = new Map<string, Ast.AstId[]>()
  Ast.visitRecursive(ast, (child) => {
    if (!(child instanceof Ast.Ident)) return true
    const span = getSpan(child.id)
    if (span == null || !analyzer.unresolvedSymbols.has(span)) return true
    const name = child.code()
    const known = reads.get(name)
    if (known) known.push(child.id)
    else reads.set(name, [child.id])
    return true
  })
  return reads
}

/** Every name written in `ast`, bound or read. */
export function namesWrittenIn(ast: Ast.Ast): Set<Identifier> {
  const names = new Set<Identifier>()
  Ast.visitRecursive(ast, (child) => {
    if (child instanceof Ast.Ident) names.add(child.code() as Identifier)
    return true
  })
  return names
}

/**
 * The line of the frame's body that holds `expression` as its whole value, as `edit` has it:
 * `returned` when it is the line the function returns, with no name; else the statement, and for a
 * line that has a name (one identifier), the name and the identifier. None when the expression is
 * gone, is not a line of this function's body, or is bound by a pattern that is no name.
 */
function lineHolding(
  edit: MutableModule,
  frame: FunctionFrame,
  expression: Ast.AstId,
):
  | { kind: 'returned' }
  | { kind: 'unnamed'; statement: Ast.AstId }
  | { kind: 'named'; name: Identifier; pattern: Ast.AstId }
  | undefined {
  const isResult = frame.result.kind === 'node' && returnedExpression(frame)?.id === expression
  if (!frame.block) return isResult ? { kind: 'returned' } : undefined
  const statement = statementHolding(edit.getVersion(frame.block), expression)
  if (statement == null) return undefined
  if (statement instanceof Ast.ExpressionStatement)
    return isResult ? { kind: 'returned' } : { kind: 'unnamed', statement: statement.id }
  const pattern = statement.pattern
  return pattern instanceof Ast.Ident ?
      { kind: 'named', name: pattern.code() as Identifier, pattern: pattern.id }
    : undefined
}

/**
 * The statement of `block` whose whole value is the expression `expression`, read off the block's
 * own lines. An expression that an edit replaced can stay in the module with the parent it had (the
 * code editor's change of a line with no name gives the line a new expression, and may leave the
 * old one behind): asked for its parent, it names a line it is no longer on, and one that may not
 * be in the block either. Only what the block holds is a line of it.
 */
function statementHolding(
  block: Ast.BodyBlock,
  expression: Ast.AstId,
): Ast.ExpressionStatement | Ast.Assignment | undefined {
  for (const statement of block.statements()) {
    if (
      (statement instanceof Ast.ExpressionStatement || statement instanceof Ast.Assignment) &&
      statement.expression.id === expression
    )
      return statement
  }
  return undefined
}

/** What {@link settleInsertion} decides. */
export interface Settled {
  insertion: SettledInsertion
  /** The new lines were written with the name `from` for their source and must read `to`. */
  rename?: { from: Identifier; to: Identifier } | undefined
  /**
   * Set when the new lines read their source: the identifier that must bind those readings once
   * the lines are written (checked by `createNodes`), or `'named'` when it is the name the
   * insertion gives a line (`insertFrameStatements` returns that identifier).
   */
  readsBinding?: Ast.AstId | 'named' | undefined
}

const SOURCE_GONE =
  'The value it was made from is no longer there: the function changed while the component was being written.'

/**
 * What the target asked for means now: `frame` is the function as `edit` has it when the lines are
 * written, which may not be as it was when the target was decided (see {@link FrameInsertion}).
 * `reads` says whether the new lines read the source by its name (`any` of them, and the `last`):
 * free occurrences of it, see {@link freeReads}.
 *
 * Lines that do not read their source go before the returned line, as any line: the result stays
 * the result unless the new node is made from it (in a component browser opened from the returned
 * node, the user may have typed something else), and nothing is named.
 *
 * Lines that read it are written only where the name means the source:
 * - A source that has a name (`source.binding`): the lines continue the result when the function is
 *   the one the gesture started in, it still returns that value by its name on the same line, and
 *   the last line reads it; else they go before the returned line. Either way the caller checks,
 *   once they are written, that their readings are bound to the source (`readsBinding`): a line
 *   that binds the name again above them, or a source that is gone, refuses the creation.
 * - A source with no name (the line the function returned): the line is found again by its
 *   expression. Still the returned line, it is given the name and continued (the last line must
 *   read it). No longer returned but still a line with no name, it is given the name where it
 *   stands, and the lines go before the result. Named since (by an earlier creation of the same
 *   tick, or by another edit), it is read by the name it has. Gone, the creation is refused: the
 *   name would mean nothing, or another value.
 *
 * When a line is given the name, the name must be free still: if `nameTaken` says it is not
 * (another edit took it while the browser was open), the line is given `freshName()`. `rename` says
 * when the lines were written with another name than the source has now: their readings of it (not
 * every identifier spelled so) must be rewritten.
 */
export function settleInsertion(
  edit: MutableModule,
  frame: FunctionFrame,
  target: Pick<CreationTarget, 'insertion' | 'source'>,
  reads: { any: boolean; last: boolean },
  nameTaken: (name: Identifier) => boolean,
  freshName: () => Identifier,
): Result<Settled> {
  const before: SettledInsertion = { kind: 'beforeResult' }
  const source = target.source
  if (source == null || !reads.any) return Ok({ insertion: before })
  const asked = target.insertion?.kind === 'continueResult' ? target.insertion : undefined
  const sameFunction = asked != null && frame.lambda.id === asked.lambda
  if (source.binding != null) {
    const result = frame.result
    const continues =
      sameFunction &&
      asked.binding == null &&
      reads.last &&
      result.kind === 'name' &&
      result.binding === source.binding &&
      returnedExpression(frame)?.id === asked.returned
    return Ok({
      insertion: continues ? { kind: 'continueResult', binding: undefined } : before,
      readsBinding: source.binding,
    })
  }
  const line = sameFunction ? lineHolding(edit, frame, asked.returned) : undefined
  if (line == null) return Err(SOURCE_GONE)
  if (line.kind === 'named')
    return Ok({
      insertion: before,
      rename: line.name !== source.name ? { from: source.name, to: line.name } : undefined,
      readsBinding: line.pattern,
    })
  const name = nameTaken(source.name) ? freshName() : source.name
  const rename = name !== source.name ? { from: source.name, to: name } : undefined
  if (line.kind === 'unnamed')
    return Ok({
      insertion: { kind: 'beforeResult', named: { line: line.statement, binding: name } },
      rename,
      readsBinding: 'named',
    })
  // Only the last line can take the result's place: lines that read the result while another is
  // last would leave the function returning something it did not.
  if (!reads.last) return Err('Only the last of the new components can continue the result.')
  return Ok({ insertion: { kind: 'continueResult', binding: name }, rename, readsBinding: 'named' })
}

/**
 * Insert `statements` into the body of the frame's lambda (see {@link SettledInsertion}), making
 * the body a block first when it is one expression (see {@link frameBodyAsBlock};
 * `filledParameter` is the parameter of the call the function fills, when known). With
 * `continueResult`, the last of `statements` must be an expression statement: it becomes the
 * returned line. `frame` and `hostExpression` are read in `edit`: a frame of the graph database
 * may be a tick behind the module. Returns the identifier of the name a line was given, when one
 * was.
 */
export function insertFrameStatements(
  edit: MutableModule,
  frame: FunctionFrame,
  hostExpression: Ast.Expression,
  statements: Ast.Owned<Ast.MutableStatement>[],
  insertion: SettledInsertion,
  filledParameter?: string | undefined,
): Result<Ast.AstId | undefined> {
  // A one-line function that returns a bare name (`item-> item`), continued by one line, stays on
  // its line: the new expression takes the name's place.
  const only = statements.length === 1 ? statements[0] : undefined
  if (
    !frame.block &&
    insertion.kind === 'continueResult' &&
    insertion.binding == null &&
    only instanceof Ast.MutableExpressionStatement
  ) {
    const intended = callShape(edit.getVersion(hostExpression), frame.lambda.id)
    const body = edit.getVersion(frame.bodyAst)
    const expression = only.expression.take()
    const line = normalized(expression.code())
    const lambda = body.parent()
    // Written one space after the arrow: against it (`x->x + 1`), the arrow would bind tighter
    // than the new expression's own operators, and the function would be `x->x`.
    if (lambda instanceof Ast.MutableOprApp && lambda.rhs?.id === body.id)
      lambda.setRhsSpaced(expression)
    else body.replace(expression)
    const checked = checkFrameBlock(edit, hostExpression, intended, { line })
    return checked.ok ? Ok(undefined) : checked
  }
  const intended = intendedCall(edit.getVersion(hostExpression), frame.lambda.id)
  const blockResult = frameBodyAsBlock(edit, frame, hostExpression, filledParameter)
  if (!blockResult.ok) return blockResult
  const block = blockResult.value
  let named: Ast.AstId | undefined
  /** Give the line `statement`, which has none, the name `binding`, where it stands. */
  const name = (statement: Ast.MutableExpressionStatement, binding: Identifier) => {
    const documentation = statement.mutableDocumentationText().toString() || undefined
    const expression = statement.expression.take()
    const assignment = Ast.Assignment.new(binding, expression, { edit, documentation })
    named = assignment.pattern.id
    statement.replace(assignment)
  }
  if (insertion.kind === 'beforeResult' && insertion.named != null) {
    // Among the block's own lines: a statement an edit replaced may still say the block is its
    // parent (see `statementHolding`).
    const wanted = insertion.named.line
    const line = [...block.statements()].find((statement) => statement.id === wanted)
    if (!(line instanceof Ast.MutableExpressionStatement)) return Err(SOURCE_GONE)
    name(line, insertion.named.binding)
  }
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
    name(last, insertion.binding)
    block.insert(lastIndex + 1, ...statements)
  } else {
    // The returned line is the bare name of the value continued: the last new line takes its place.
    block.updateLines((lines) => {
      lines.splice(lastIndex, 1)
      return lines
    })
    block.insert(lastIndex, ...statements)
  }
  const checked = checkFrameBlock(edit, hostExpression, intended, { block })
  return checked.ok ? Ok(named) : checked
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
 * write):
 * - a call with a function of the form meant and no syntax error: a block, or with
 *   `body.line`, one expression on the call's line that reads as that code (written against the
 *   arrow, an operator expression would be read with the arrow as one of its operands);
 * - when `intended` is given, the same call: what it calls, and its arguments by name and value,
 *   with the function where it is meant (last, for a block: an argument moved before the function
 *   must not be read as two, nor take the function's place as the frame);
 * - with `body.block`, the function's block as it is in `edit`: the same lines in the same order
 *   (a line printed at another indentation than its neighbours would be read as part of one of
 *   them, or as another block).
 */
export function checkFrameBlock(
  edit: MutableModule,
  hostExpression: Ast.Expression,
  intended?: CallShape,
  body: { block?: Ast.BodyBlock; line?: string } = {},
): Result<void> {
  const refused = Err('The function cannot be written with more than one line here.')
  const root = edit.root()
  if (root == null) return refused
  // Printed from the module's root: a new line's indentation follows from the lines around it.
  const { code, info } = Ast.printWithSpans(root)
  const span = spanMapToSpanGetter(info.nodes)(hostExpression.id)
  const reparsed = span && Ast.parseExpression(code.slice(span.from, span.to))
  const frame = reparsed && functionFrameOf(reparsed)
  if (reparsed == null || hasSyntaxError(reparsed) || frame == null) return refused
  if (body.line != null) {
    if (frame.isBlock || normalized(frame.bodyAst.code()) !== body.line)
      return Err('The function cannot be continued on its line here.')
  } else if (!frame.isBlock) return refused
  if (intended) {
    const written = callShape(reparsed, frame.lambda.id)
    const same =
      written.callee === intended.callee &&
      written.args.length === intended.args.length &&
      written.args.every((arg, index) => {
        const meant = intended.args[index]!
        if (arg.name !== meant.name || arg.lambda !== meant.lambda) return false
        if (!arg.lambda) return arg.code === meant.code
        return body.line != null || index === written.args.length - 1
      })
    if (!same) return refused
  }
  if (body.block) {
    const lines = (block: Ast.BodyBlock) =>
      [...block.statements()].map((statement) => normalized(statement.code()))
    const meant = lines(body.block)
    const written = frame.block ? lines(frame.block) : []
    if (meant.length !== written.length || meant.some((line, i) => line !== written[i]))
      return refused
  }
  return Ok()
}

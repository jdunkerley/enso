/** @file The function frame of a node: a lambda argument whose body is shown as nodes. */
import { Ast } from '@/util/ast'
import type { AstId } from '@/util/ast/abstract'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const LAMBDA_OPERATOR = '->'

/** A parameter of the frame's lambda: an input chip of the frame. */
export interface FrameInput {
  /** The parameter's pattern AST, without parentheses and type. */
  pattern: Ast.Ast
  /**
   * What the edges from the parameter start at: the identifier it binds when it is a name,
   * suspended or not (`item` in `~item`); the pattern otherwise.
   */
  source: Ast.Ast
  name: string
}

/** A line of the lambda's body: a node inside the frame. */
export interface FrameBodyNode {
  /** The expression of this line (the right-hand side for an assignment). */
  expression: Ast.Expression
  /** The bound name, when the line is an assignment. */
  binding: string | undefined
  externalId: ExternalId
  /** The whole line: the statement in a block, the expression itself in a one-line lambda. */
  outerAst: Ast.Statement | Ast.Expression
}

/**
 * A lambda written in place as an argument of a node's call, seen as a frame: its parameters are
 * the inputs, each line of its body is a node, and the last line feeds the output.
 *
 * A curried chain (`index-> item-> body`) is one frame with an input per lambda.
 */
export interface FunctionFrame {
  /**
   * The outermost lambda of the chain (`->` applied to a parameter and a body); its external id
   * is the sampling id.
   */
  lambda: Ast.OprApp
  lambdaId: ExternalId
  inputs: FrameInput[]
  /**
   * The lines of the body that are nodes. A last line that is the bare name of a value of the
   * function (see {@link FrameResult}) is none: it is drawn as the edge from that value to `return`.
   */
  body: FrameBodyNode[]
  /** The last body line that is a node. */
  output: FrameBodyNode | undefined
  /** What feeds the frame's `return`. */
  result: FrameResult
  /** Whether the body is an indented block (rather than one expression on the call's line). */
  isBlock: boolean
  /** The body when it is an indented block: the block its lines are in. */
  block: Ast.BodyBlock | undefined
  /** The body of the innermost lambda: the block, or the one expression on the call's line. */
  bodyAst: Ast.Expression
}

/**
 * What the function returns, and so what is wired to the frame's `return`:
 * - `node`: its last line is an expression, drawn as a node (`id`, the node's id);
 * - `name`: its last line is the bare name of one of its own values, a line's or a parameter's. The
 *   line is drawn as no node: `binding` is what the edge into `return` starts at (the identifier a
 *   line binds, or what a parameter's edges start at, see {@link FrameInput.source}), and `line` is
 *   that last line;
 * - `none`: its last line is an assignment or a local function's definition, so it returns `Nothing`
 *   and nothing is wired to `return`.
 */
export type FrameResult =
  | { kind: 'node'; id: ExternalId }
  | { kind: 'name'; name: string; binding: AstId; line: Ast.Statement | Ast.Expression }
  | { kind: 'none' }

/**
 * The lambda `ast` is, if it is `param -> body` with a parameter and a body, however deeply it is
 * wrapped in parentheses. It is the lambda itself that is returned, never its group.
 */
function asLambda(ast: Ast.Ast | undefined): Ast.OprApp | undefined {
  ast = Ast.unwrapGroups(ast)
  if (!(ast instanceof Ast.OprApp) || ast.lhs == null || ast.rhs == null) return
  const opr = ast.operator
  return opr.ok && opr.value.code() === LAMBDA_OPERATOR ? ast : undefined
}

/**
 * Whether the expression's function argument (a lambda written as an argument of its outermost
 * call, however it is wrapped in parentheses) is a lambda or an incomplete one: its root is the
 * lambda operator, with or without a left-hand side or a body (`-> body` while the parameter's name
 * is being retyped). The expression itself being one counts (`prices.map -> body` may parse so). A
 * lambda operator deeper inside another expression does not count.
 */
export function hasLambdaOrIncompleteLambdaArgument(expression: Ast.Ast): boolean {
  const isLambdaRoot = (ast: Ast.Ast | undefined) => {
    ast = Ast.unwrapGroups(ast)
    if (!(ast instanceof Ast.OprApp)) return false
    const opr = ast.operator
    return opr.ok && opr.value.code() === LAMBDA_OPERATOR
  }
  let call: Ast.Ast | undefined = Ast.unwrapGroups(expression)
  if (isLambdaRoot(call)) return true
  for (; call instanceof Ast.App; call = call.function) if (isLambdaRoot(call.argument)) return true
  return false
}

/**
 * The pattern of a lambda's left-hand side, without parentheses and type: `item` for `item`,
 * `(item)` and `(item : Integer)`, `~item` for `(~item : Integer)`.
 */
function parameterPattern(lhs: Ast.Expression): Ast.Ast {
  const pattern = Ast.unwrapGroups(lhs)
  return pattern instanceof Ast.TypeAnnotated ? parameterPattern(pattern.expression) : pattern
}

/** What the edges from a parameter of this pattern start at: see {@link FrameInput.source}. */
function parameterSource(pattern: Ast.Ast): Ast.Ast {
  const named =
    pattern instanceof Ast.UnaryOprApp && pattern.operator.code() === '~' ?
      pattern.argument
    : pattern
  return named instanceof Ast.Ident ? named : pattern
}

function bodyNode(statement: Ast.Statement): FrameBodyNode | undefined {
  if (statement instanceof Ast.Assignment) {
    const expression = statement.expression
    return {
      expression,
      binding: statement.pattern.code(),
      externalId: expression.externalId,
      outerAst: statement,
    }
  }
  if (statement instanceof Ast.ExpressionStatement) {
    const expression = statement.expression
    return {
      expression,
      binding: undefined,
      externalId: expression.externalId,
      outerAst: statement,
    }
  }
  return undefined
}

/** The frame of a lambda expression; undefined if `ast` is not a lambda. May throw on a half-edited module: see {@link checkedFunctionFrameOf}. */
function buildFrameOfLambda(ast: Ast.Ast): FunctionFrame | undefined {
  const lambda = asLambda(ast)
  if (!lambda) return
  const inputs: FrameInput[] = []
  let body: Ast.Expression = lambda
  for (let inner = asLambda(body); inner; inner = asLambda(body)) {
    const pattern = parameterPattern(inner.lhs!)
    inputs.push({ pattern, source: parameterSource(pattern), name: pattern.code() })
    body = inner.rhs!
  }
  const isBlock = body instanceof Ast.BodyBlock
  const statements = body instanceof Ast.BodyBlock ? [...body.statements()] : undefined
  // The block returns the value of its last statement: an assignment, or a local function's
  // definition (which is no node), returns `Nothing`.
  const last = statements ? statements[statements.length - 1] : body
  const lines: FrameBodyNode[] =
    statements ?
      statements.flatMap((statement) => bodyNode(statement) ?? [])
    : [{ expression: body, binding: undefined, externalId: body.externalId, outerAst: body }]
  const lastLine = lines[lines.length - 1]
  const returned =
    (
      lastLine != null &&
      last != null &&
      lastLine.outerAst.id === last.id &&
      !(last instanceof Ast.Assignment)
    ) ?
      lastLine
    : undefined
  const named = returned && returnedName(returned, statements?.slice(0, -1) ?? [], inputs)
  const nodes = named ? lines.slice(0, -1) : lines
  return {
    lambda,
    lambdaId: lambda.externalId,
    inputs,
    body: nodes,
    output: nodes[nodes.length - 1],
    result:
      named ? named
      : returned ? { kind: 'node', id: returned.externalId }
      : { kind: 'none' },
    isBlock,
    block: body instanceof Ast.BodyBlock ? body : undefined,
    bodyAst: body,
  }
}

/**
 * The value of the function a returned line names, when the line is a bare name of one (see
 * {@link valueNamed}). A name of none (a local function of the body, a value from outside the
 * function, or no value at all) is an expression like any other, drawn as a node.
 */
function returnedName(
  returned: FrameBodyNode,
  statementsAbove: readonly Ast.Statement[],
  inputs: readonly FrameInput[],
): (FrameResult & { kind: 'name' }) | undefined {
  const expression = returned.expression
  if (!(expression instanceof Ast.Ident)) return undefined
  const name = expression.code()
  if (Ast.isTypeOrConsIdentifier(name)) return undefined
  const binding = valueNamed(statementsAbove, inputs, name)
  return binding != null ? { kind: 'name', name, binding, line: returned.outerAst } : undefined
}

/**
 * What the bare name `name` means as the last line of a function whose body has `statements`
 * above that line and whose parameters are `inputs`, when it is one of the function's own values:
 * what the edges from that value start at (the identifier a line binds, or a parameter's
 * {@link FrameInput.source}). The body's last statement that takes the name decides, then the last
 * parameter that does.
 *
 * Every statement counts, not only the lines drawn as nodes: a local function's definition
 * (`item n = n + 1`) takes its name as an assignment does, and a name it takes is no value of the
 * function (the result is `undefined`), whatever line or parameter has the name too. This is the
 * one reading of a returned name: what is drawn as the edge into `return`
 * ({@link FunctionFrame.result}) and what `return` accepts (`GraphStore.canReturn`) both use it.
 */
export function valueNamed(
  statements: readonly Ast.Statement[],
  inputs: readonly FrameInput[],
  name: string,
): AstId | undefined {
  for (const statement of [...statements].reverse()) {
    if (statement instanceof Ast.FunctionDef) {
      if (statement.name.code() === name) return undefined
    } else if (statement instanceof Ast.Assignment) {
      const binding = identNamed(statement.pattern, name)
      if (binding) return binding.id
    }
  }
  for (const input of [...inputs].reverse())
    if (identNamed(input.pattern, name)) return input.source.id
  return undefined
}

/** The identifier `name` in a pattern, if the pattern holds it. */
function identNamed(pattern: Ast.Ast, name: string): Ast.Ident | undefined {
  let found: Ast.Ident | undefined
  Ast.visitRecursive(pattern, (ast) => {
    if (found == null && ast instanceof Ast.Ident && ast.code() === name) found = ast
    return found == null
  })
  return found
}

/** The frame of a node's expression: the first lambda-literal argument of its outermost call. */
export function functionFrameOf(nodeExpression: Ast.Expression): FunctionFrame | undefined {
  return checkedFunctionFrameOf(nodeExpression).frame
}

/**
 * Like {@link functionFrameOf}, and says when there is none because a part of the call is not in
 * the module (`stale`), so that a reactive reader can read again.
 */
export function checkedFunctionFrameOf(nodeExpression: Ast.Expression): {
  frame: FunctionFrame | undefined
  stale: boolean
} {
  try {
    const args: Ast.Expression[] = []
    // A call written in parentheses is the call: `(prices.map item-> item * 2)`.
    const outer = Ast.unwrapGroups(nodeExpression)
    for (let call: Ast.Ast = outer; call instanceof Ast.App; call = call.function)
      args.unshift(call.argument)
    for (const arg of args) {
      const frame = buildFrameOfLambda(arg)
      if (frame) return { frame, stale: false }
    }
    return { frame: undefined, stale: false }
  } catch {
    return { frame: undefined, stale: true }
  }
}

/** Text for the closed node: `item -> 2 steps`; undefined for a one-line lambda (shown as code). */
export function frameSummary(frame: FunctionFrame): string | undefined {
  if (!frame.isBlock) return undefined
  const steps = frame.body.length === 1 ? '1 step' : `${frame.body.length} steps`
  return [...frame.inputs.map((input) => input.name), steps].join(' -> ')
}

/** @file The function frame of a node: a lambda argument whose body is shown as nodes. */
import { Ast } from '@/util/ast'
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
  body: FrameBodyNode[]
  /** The last body line: the frame's output. */
  output: FrameBodyNode | undefined
  /** What feeds the frame's `return`. */
  result: FrameResult
  /** Whether the body is an indented block (rather than one expression on the call's line). */
  isBlock: boolean
  /** The body when it is an indented block: the block its lines are in. */
  block: Ast.BodyBlock | undefined
}

/**
 * What the function returns: the node of its last line when that line is an expression, or
 * nothing (the function returns `Nothing`) when the last line is an assignment or a local
 * function's definition.
 */
export type FrameResult = { kind: 'node' } | { kind: 'none' }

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
  const nodes: FrameBodyNode[] =
    statements ?
      statements.flatMap((statement) => bodyNode(statement) ?? [])
    : [{ expression: body, binding: undefined, externalId: body.externalId, outerAst: body }]
  const output = nodes[nodes.length - 1]
  // The block returns the value of its last statement: an assignment, or a local function's
  // definition (which is no node), returns `Nothing`.
  const last = statements ? statements[statements.length - 1] : body
  return {
    lambda,
    lambdaId: lambda.externalId,
    inputs,
    body: nodes,
    output,
    result:
      (
        output != null &&
        last != null &&
        output.outerAst.id === last.id &&
        !(last instanceof Ast.Assignment)
      ) ?
        { kind: 'node' }
      : { kind: 'none' },
    isBlock,
    block: body instanceof Ast.BodyBlock ? body : undefined,
  }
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

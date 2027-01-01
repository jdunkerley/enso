/**
 * @file The parameters of a call that are not shown, for the `…` menu: unset arguments with a
 * default that the node does not show (its front matter's `arguments:` decides: `always`, or
 * `selected` while the menu is up).
 */
import { insertArgumentBeforeFunction } from '$/providers/openedProjects/graph/frameInsertion'
import type { PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'
import { ApplicationKind, ArgumentApplication, ArgumentPlaceholder } from '@/util/callTree'
import { isIdentifier } from '@/util/qualifiedName'
import { functionTypeParameters, unqualifiedType } from '@/util/typeText'
import { Ok, type Result } from 'enso-common/src/utilities/data/result'

export interface HiddenParameter {
  /** The placeholder's port, the `origin` of the update that inserts it. */
  portId: PortId
  name: string
  /**
   * The short type: the declared type with each qualified name shortened to its last segment, so a
   * union, a function type and a function type's named parameters keep their shape
   * (`(item : Any) -> Any`).
   */
  type: string | undefined
  /** The code inserted: the default value's code. */
  defaultCode: string
  /**
   * The declared type, when it is a function type and the argument is one of a prefix application:
   * a function can be created for it (see `WidgetFunctionCreate/createMatch.ts`).
   */
  functionType?: string
}

function shortType(type: string | undefined): string | undefined {
  return type ? unqualifiedType(type) : undefined
}

/** The call's parameters that are not shown: placeholders hidden by default, in parameter order. */
export function hiddenParameters(
  application: ArgumentApplication | Ast.Expression,
): HiddenParameter[] {
  if (!(application instanceof ArgumentApplication)) return []
  const result: HiddenParameter[] = []
  for (const { argument } of application.iterApplications()) {
    if (
      argument instanceof ArgumentPlaceholder &&
      // The menu shows only while the node is the sole selection, so `selected` arguments are
      // visible then.
      argument.isHidden(true) &&
      argument.argInfo.defaultValue != null
    ) {
      const { reprType } = argument.argInfo
      const takesFunction =
        argument.kind === ApplicationKind.Prefix && functionTypeParameters(reprType) != null
      result.push({
        ...(takesFunction ? { functionType: reprType } : {}),
        portId: argument.portId,
        name: argument.argInfo.name,
        type: shortType(argument.argInfo.reprType),
        defaultCode: argument.argInfo.defaultValue,
      })
    }
  }
  // Iteration runs from the outermost application inwards.
  return result.reverse()
}

/** Whether the expression is a lambda. */
export function isLambda(ast: Ast.Ast | undefined): boolean {
  if (!(ast instanceof Ast.OprApp)) return false
  const operator = ast.operator
  return operator.ok && operator.value.code() === '->'
}

/**
 * Apply an argument to a call's prefix application: the placeholder's value, named when the
 * placeholder asks for it (it follows an unset parameter), when `forceNamed` is set, or when the
 * application being extended ends in a function.
 *
 * A lambda written without parentheses takes everything after its arrow, so it can only end a
 * call. Where the new argument makes one stand before another argument, the lambda is put in
 * parentheses: the last argument of the application being extended (`prices.map item-> item`
 * given `on_problems` becomes `prices.map (item-> item) on_problems=..Ignore`), or the new
 * argument itself when an argument already follows its place (`prices.map on_problems=..Ignore`
 * given its function). Otherwise the tree repair would wrap the call so far
 * (`(prices.map item-> item) on_problems=..Ignore`): the same call, but its lambda is no longer
 * read as the function argument of the node's outermost call, and the node's frame is lost.
 *
 * An argument after a function is written by name, from its widget as from the argument menu: the
 * function can then be given a second line, which moves it behind the named arguments after it
 * (`frameBodyAsBlock`); behind a positional one it could not be.
 *
 * A function that spans lines (a block body) can stand neither in parentheses nor before another
 * argument: the new argument is written by name before it (`insertArgumentBeforeFunction`, which
 * says when that keeps the call's meaning: `filledParameter` gives the parameter a function fills
 * by the call's information, `parameterFilledBy`). When it cannot be, nothing is changed and the
 * reason is returned.
 */
export function insertPrefixArgument(
  edit: Ast.MutableModule,
  appTree: Ast.Expression,
  placeholder: ArgumentPlaceholder,
  newArg: Ast.Owned<Ast.MutableExpression>,
  forceNamed: boolean,
  filledParameter: (lambda: Ast.AstId) => string | undefined = () => undefined,
): Result<void> {
  const extended = edit.getVersion(appTree)
  const last = extended instanceof Ast.MutableApp ? Ast.unwrapGroups(extended.argument) : undefined
  const endsInFunction = isLambda(last)
  const name =
    (
      (forceNamed || placeholder.insertAsNamed || endsInFunction) &&
      isIdentifier(placeholder.argInfo.name)
    ) ?
      placeholder.argInfo.name
    : undefined
  if (extended instanceof Ast.MutableApp && last != null && endsInFunction) {
    if (last.code().includes('\n'))
      return insertArgumentBeforeFunction(edit, extended, name, newArg, filledParameter(last.id))
  }
  const inParentheses = (lambda: Ast.Owned<Ast.MutableExpression>) => Ast.Group.new(edit, lambda)
  if (extended instanceof Ast.MutableApp && last != null && last.id === extended.argument.id)
    if (endsInFunction) extended.argument.update(inParentheses)
  const parent = extended.parent()
  const argumentFollows = parent instanceof Ast.App && parent.function.id === extended.id
  const value = argumentFollows && isLambda(newArg) ? inParentheses(newArg) : newArg
  extended.updateValue((oldAppTree) => Ast.App.new(edit, oldAppTree, name, value))
  return Ok()
}

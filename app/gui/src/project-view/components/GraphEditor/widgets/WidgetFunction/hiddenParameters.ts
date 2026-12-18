/**
 * @file The parameters of a call that are not shown, for the `…` menu: unset arguments with a
 * default that the node does not show (its front matter's `arguments:` decides: `always`, or
 * `selected` while the menu is up).
 */
import type { PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'
import { ArgumentApplication, ArgumentPlaceholder } from '@/util/callTree'
import { isIdentifier } from '@/util/qualifiedName'
import { unqualifiedType } from '@/util/typeText'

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
      result.push({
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

/** Whether the expression is a lambda written without parentheses (`item-> item`). */
function isBareLambda(ast: Ast.Ast | undefined): boolean {
  if (!(ast instanceof Ast.OprApp)) return false
  const operator = ast.operator
  return operator.ok && operator.value.code() === '->'
}

/**
 * Apply an argument to a call's prefix application: the placeholder's value, named when the
 * placeholder asks for it (it follows an unset parameter) or when `forceNamed` is set.
 *
 * A lambda written without parentheses takes everything after its arrow, so it can only end a
 * call. Where the new argument makes one stand before another argument, the lambda is put in
 * parentheses: the last argument of the application being extended (`prices.map item-> item`
 * given `on_problems` becomes `prices.map (item-> item) on_problems=..Ignore`), or the new
 * argument itself when an argument already follows its place (`prices.map on_problems=..Ignore`
 * given its function). Otherwise the tree repair would wrap the call so far
 * (`(prices.map item-> item) on_problems=..Ignore`): the same call, but its lambda is no longer
 * read as the function argument of the node's outermost call, and the node's frame is lost.
 */
export function insertPrefixArgument(
  edit: Ast.MutableModule,
  appTree: Ast.Expression,
  placeholder: ArgumentPlaceholder,
  newArg: Ast.Owned<Ast.MutableExpression>,
  forceNamed: boolean,
) {
  const name =
    (forceNamed || placeholder.insertAsNamed) && isIdentifier(placeholder.argInfo.name) ?
      placeholder.argInfo.name
    : undefined
  const inParentheses = (lambda: Ast.Owned<Ast.MutableExpression>) => Ast.Group.new(edit, lambda)
  const extended = edit.getVersion(appTree)
  if (extended instanceof Ast.MutableApp && isBareLambda(extended.argument))
    extended.argument.update(inParentheses)
  const parent = extended.parent()
  const argumentFollows = parent instanceof Ast.App && parent.function.id === extended.id
  const value = argumentFollows && isBareLambda(newArg) ? inParentheses(newArg) : newArg
  extended.updateValue((oldAppTree) => Ast.App.new(edit, oldAppTree, name, value))
}

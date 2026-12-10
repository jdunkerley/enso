/**
 * @file The parameters of a call that are not shown, for the `…` menu: unset arguments with a
 * default that the node does not show (its front matter's `arguments:` decides: `always`, or
 * `selected` while the menu is up).
 */
import { unqualifiedType } from '@/components/ComponentHelp/arguments'
import type { PortId } from '@/providers/portInfo'
import { Ast } from '@/util/ast'
import { ArgumentApplication, ArgumentPlaceholder } from '@/util/callTree'
import { isIdentifier } from '@/util/qualifiedName'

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

/**
 * Apply an argument to a call's prefix application: the placeholder's value, named when the
 * placeholder asks for it (it follows an unset parameter) or when `forceNamed` is set.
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
  edit.getVersion(appTree).updateValue((oldAppTree) => Ast.App.new(edit, oldAppTree, name, newArg))
}

/**
 * @file The one check that keeps an agent from turning Write on. The GUI's per-node Write is a code
 * prefix (`util/ast/node.ts`: `Standard.Base.Runtime.with_enabled_context
 * Standard.Base.Runtime.Context.Output <| …`), so code an agent supplies could switch the
 * output context on by itself. Every place an agent's code enters the project or the engine refuses
 * such code: a node statement (`add_nodes`), a node expression (`edit_node`), a function definition
 * (`add_function`), an import line (`add_nodes`) and an evaluated expression
 * (`evaluate_expression`).
 *
 * The check is a list of names matched over the parsed code, and it refuses the routes that are
 * known: the two enabling functions, binding a runtime builtin, reflection with `Meta.meta`,
 * evaluating text with `Debug.eval`, and looking a method up by a name in text with
 * `Polyglot.get_member` / `Polyglot.invoke`. Three of those (builtin, `Meta.meta`, `Debug.eval`)
 * were found only by review after the first version and a fourth (`Polyglot.get_member`) while
 * fixing the third; each really wrote a file in the packaged app, and `Debug.eval` took one public
 * call. Because it is a list, other routes may exist. Java and other polyglot code (a `foreign`
 * JavaScript or Python function) is not covered at all: it can write a file directly. It is not a
 * security boundary; a real guarantee needs engine-side enforcement.
 */
import { Ast } from '@/util/ast'
import writeOperationPositions from './writeOperationPositions.json'

/**
 * The identifiers through which Enso code can enable an execution context, from
 * `distribution/lib/Standard/Base/0.0.0-dev/src/Runtime.enso`:
 * - `with_enabled_context`: the module function `Runtime.with_enabled_context context action`,
 *   which the per-node Write prefix calls;
 * - `with_enabled`: the method `Context.with_enabled self action`, as in
 *   `Context.Output.with_enabled <| …`;
 * - `with_write_operation`: what the `write_operation` argument of a component runs through.
 *
 * Both call `Context_Helpers.with_context` (`src/Internal/Context_Helpers.enso`), which is in a
 * `private` module that a project cannot import. Disabling a context (`with_disabled_context`,
 * `with_disabled`) is harmless and allowed.
 */
export const OUTPUT_ENABLING_IDENTIFIERS: ReadonlySet<string> = new Set([
  'with_enabled_context',
  'with_enabled',
  'with_write_operation',
])

/**
 * The argument of a component that writes which, set to `False`, lets it write while writing is
 * disabled: to an agent's code as much a way to turn Write on as the names above.
 */
const WRITE_OPERATION = 'write_operation'

/**
 * For the functions that take `write_operation`, by name: which positional argument would set it.
 * `tools/ci/check-write-operation.mjs` keeps it in step with the library.
 */
const WRITE_OPERATION_POSITIONS: Readonly<Record<string, readonly number[] | undefined>> =
  writeOperationPositions

/** The answer to code that sets `write_operation`, or may set it. */
export const WRITE_OPERATION_REFUSED_ERROR =
  'Only the user can let a component write while writing is disabled. Remove the write_operation argument or set it to True. Where a value at that position is meant for another argument, name that argument (for example on_existing_file=..Backup).'

/**
 * The identifiers through which Enso code can build a method name from text, so that the enabling
 * names never appear in it: `(Meta.meta .x).rename ("with_" + "enabled") . value Context.Output …`
 * calls `Context.Output.with_enabled` (`src/Meta.enso`).
 * - `meta`: `Meta.meta`. Of an unresolved symbol (`.x`) it gives a `Meta.Unresolved`, whose
 *   `rename` makes a symbol with any Text as its name; its `Symbol` constructor is private, so
 *   `Meta.meta` is the only way to get one. Refusing `meta` closes that route.
 *
 * `rename` itself is not refused: `Column.rename` and others share the name, and without
 * `Meta.meta` there is no `Unresolved` to rename. The rest of `Meta` (`Meta.type_of`, `Meta.is_a`,
 * …) only inspects values and stays allowed.
 */
export const REFLECTION_IDENTIFIERS: ReadonlySet<string> = new Set(['meta'])

/**
 * The identifiers through which Enso code can evaluate Text as Enso code, so that the enabling
 * names appear only inside a Text (`Debug.eval ("…with_" + "enabled_context … <| …")`):
 * - `eval`: `Debug.eval expression:Text = @Builtin_Method "Debug.eval"`
 *   (`distribution/lib/Standard/Base/0.0.0-dev/src/Runtime/Debug.enso:45`), which evaluates the
 *   Text in the caller's frame. It is the only public function in `Standard.Base` that compiles
 *   Text as Enso code.
 *
 * `Debug.breakpoint` (`Runtime/Debug.enso:22`) is allowed: it opens the engine's debugger REPL,
 * which reads from the user's terminal, not from the code.
 */
export const EVAL_IDENTIFIERS: ReadonlySet<string> = new Set(['eval'])

/**
 * The identifiers through which Enso code can look a method up by a Text name through polyglot
 * interop, which Enso values answer (`Atom.java` and `Type.java` in `engine/runtime` export
 * `readMember` and `invokeMember` for their methods), from
 * `distribution/lib/Standard/Base/0.0.0-dev/src/Polyglot.enso`:
 * - `get_member`: `Polyglot.get_member object member_name:Text` (`:68`). Of `Context.Output` and
 *   `"with_" + "enabled"` it gives the method with `self` applied; calling that keeps its action
 *   lazy, so the action runs with output.
 * - `invoke`: `Polyglot.invoke target name:Text arguments` (`:114`), the same lookup, called at
 *   once with the arguments already evaluated.
 *
 * The rest of `Polyglot` (`execute`, `new`, `get_members`, `lookup_class`, …) names no Enso method
 * by Text and stays allowed; Java interop is not covered by this guard at all.
 */
export const NAME_LOOKUP_IDENTIFIERS: ReadonlySet<string> = new Set(['get_member', 'invoke'])

/** The annotation that binds a function to one of the runtime's builtins. */
const BUILTIN_ANNOTATION = 'Builtin_Method'

/** The answer to every tool given code that would turn the output context on. */
export const WRITE_REFUSED_ERROR =
  'Only the user can turn Write on. Remove with_enabled_context / with_enabled from the code; the user clicks Write on the node if they want it to run with output.'

/** The answer to every tool given code that looks a method up by reflection. */
export const REFLECTION_REFUSED_ERROR =
  'Code that looks a method up by reflection (Meta.meta) is refused. Only the user can turn Write on, by clicking it on a node.'

/** The answer to every tool given code that evaluates Text as code. */
export const EVAL_REFUSED_ERROR =
  'Code that evaluates text as code (Debug.eval) is refused. Only the user can turn Write on, by clicking it on a node.'

/** The answer to every tool given code that looks a method up by a name in Text. */
export const NAME_LOOKUP_REFUSED_ERROR =
  'Code that looks a method up by a name in text (Polyglot.get_member, Polyglot.invoke) is refused. Only the user can turn Write on, by clicking it on a node.'

/**
 * The answer to every tool given code that binds a runtime builtin: `f c e ~a = @Builtin_Method
 * "Runtime.with_context_builtin"` would enable a context without any of the names above.
 */
export const BUILTIN_REFUSED_ERROR =
  'Code that binds a runtime builtin (@Builtin_Method) is refused.'

const isBooleanName = (name: string) => name === 'True' || name === 'False'
const isCapitalized = (name: string) => /^[A-Z]/.test(name)

function unparenthesized(ast: Ast.Expression): Ast.Expression {
  return ast instanceof Ast.Group && ast.expression ? unparenthesized(ast.expression) : ast
}

/** The name of `True`, `Boolean.True`, `..True` and the like. */
function constructorName(ast: Ast.Expression): string | undefined {
  if (ast instanceof Ast.Ident) return ast.code()
  if (ast instanceof Ast.AutoscopedIdentifier) return ast.identifier.code()
  if (ast instanceof Ast.PropertyAccess) return ast.rhs.code()
}

const isTrue = (ast: Ast.Expression) => constructorName(unparenthesized(ast)) === 'True'

/**
 * Whether an argument is plainly no Boolean, so that it cannot set `write_operation` even where it
 * stands at its position: a literal, or a constructor of another type.
 */
function isNoBoolean(ast: Ast.Expression): boolean {
  const value = unparenthesized(ast)
  if (value instanceof Ast.App) return isNoBoolean(value.function)
  if (
    value instanceof Ast.TextLiteral ||
    value instanceof Ast.NumericLiteral ||
    value instanceof Ast.NegationApp ||
    value instanceof Ast.Vector
  )
    return true
  if (value instanceof Ast.Ident) return value.code() === 'Nothing'
  const name = constructorName(value)
  if (name == null || isBooleanName(name) || !isCapitalized(name)) return false
  if (value instanceof Ast.AutoscopedIdentifier) return true
  if (!(value instanceof Ast.PropertyAccess) || !value.lhs) return false
  return isCapitalized(constructorName(value.lhs) ?? '')
}

/** What a chain of applications calls, and how many positional arguments it gives. */
function callOf(ast: Ast.Expression): { callee: Ast.Expression; positional: number } {
  const inner = unparenthesized(ast)
  if (inner instanceof Ast.App) {
    const { callee, positional } = callOf(inner.function)
    return { callee, positional: positional + (inner.argumentName ? 0 : 1) }
  }
  if (inner instanceof Ast.OprApp && inner.operator.ok) {
    const operator = inner.operator.value.code()
    const called =
      operator === '<|' ? inner.lhs
      : operator === '|>' ? inner.rhs
      : undefined
    if (called) {
      const { callee, positional } = callOf(called)
      return { callee, positional: positional + 1 }
    }
  }
  return { callee: inner, positional: 0 }
}

/** Whether `argument`, the positional argument number `position` of `callee`, may set the option. */
function maySetByPosition(
  callee: Ast.Expression,
  position: number,
  argument: Ast.Expression,
): boolean {
  const name = constructorName(callee)
  // `hasOwn`: a method named like a property of every object is not in the table.
  const positions =
    name != null && Object.hasOwn(WRITE_OPERATION_POSITIONS, name) ?
      WRITE_OPERATION_POSITIONS[name]
    : undefined
  if (!positions) return false
  // Called on the type (`Table.write table path`), the first argument is `self`.
  const onType =
    callee instanceof Ast.PropertyAccess &&
    !!callee.lhs &&
    isCapitalized(constructorName(callee.lhs) ?? '')
  const atPosition = positions.includes(position) || (onType && positions.includes(position - 1))
  return atPosition && !isTrue(argument) && !isNoBoolean(argument)
}

/** Whether this node gives an argument that sets `write_operation`, or may set it. */
function setsWriteOperation(node: Ast.Ast): boolean {
  if (node instanceof Ast.App) {
    if (node.argumentName)
      return node.argumentName.code() === WRITE_OPERATION && !isTrue(node.argument)
    const { callee, positional } = callOf(node)
    return maySetByPosition(callee, positional, node.argument)
  }
  if (node instanceof Ast.OprApp && node.operator.ok && node.lhs && node.rhs) {
    const operator = node.operator.value.code()
    if (operator !== '<|' && operator !== '|>') return false
    const [called, argument] = operator === '<|' ? [node.lhs, node.rhs] : [node.rhs, node.lhs]
    const { callee, positional } = callOf(called)
    return maySetByPosition(callee, positional + 1, argument)
  }
  return false
}

/**
 * Why `ast` is refused, or `undefined` when it is not. Anywhere in its tree (plain or qualified,
 * called or not, as a method name after a dot, inside a nested expression, a function body or a
 * text interpolation):
 * - an identifier token in {@link OUTPUT_ENABLING_IDENTIFIERS} ({@link WRITE_REFUSED_ERROR});
 * - an identifier token in {@link REFLECTION_IDENTIFIERS} ({@link REFLECTION_REFUSED_ERROR});
 * - an identifier token in {@link EVAL_IDENTIFIERS} ({@link EVAL_REFUSED_ERROR});
 * - an identifier token in {@link NAME_LOOKUP_IDENTIFIERS} ({@link NAME_LOOKUP_REFUSED_ERROR});
 * - an `@Builtin_Method` annotation: the parser's annotation operator token followed by that
 *   identifier ({@link BUILTIN_REFUSED_ERROR});
 * - an argument that sets `write_operation` to anything but `True`, or a positional argument that
 *   stands where `write_operation` is and may be a Boolean ({@link WRITE_OPERATION_REFUSED_ERROR}).
 *
 * Text and comments are not identifiers and do not count.
 */
export function writeRefusal(ast: Ast.Ast): string | undefined {
  let refusal: string | undefined
  Ast.visitRecursive(ast, (node) => {
    if (setsWriteOperation(node)) refusal ??= WRITE_OPERATION_REFUSED_ERROR
    let previous: Ast.Token | undefined
    for (const child of node.children()) {
      if (!Ast.isToken(child)) {
        previous = undefined
        continue
      }
      if (child.typeName === 'Ident') {
        const name = child.code()
        if (OUTPUT_ENABLING_IDENTIFIERS.has(name)) refusal ??= WRITE_REFUSED_ERROR
        else if (REFLECTION_IDENTIFIERS.has(name)) refusal ??= REFLECTION_REFUSED_ERROR
        else if (EVAL_IDENTIFIERS.has(name)) refusal ??= EVAL_REFUSED_ERROR
        else if (NAME_LOOKUP_IDENTIFIERS.has(name)) refusal ??= NAME_LOOKUP_REFUSED_ERROR
        else if (name === BUILTIN_ANNOTATION && previous?.typeName === 'AnnotationOperator') {
          refusal ??= BUILTIN_REFUSED_ERROR
        }
      }
      previous = child
    }
    return refusal == null
  })
  return refusal
}

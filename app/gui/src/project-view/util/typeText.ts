/** Helpers for the text of a type as the engine reports it (a suggestion's `reprType`). */
import { isIdentifier } from '@/util/qualifiedName'

/** A qualified name inside a type expression (`Standard.Base.Data.Text.Text`). */
const QUALIFIED_NAME = /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+\b/g

/**
 * A type expression with each qualified name shortened to its last segment. Everything else keeps
 * its shape: a union, a function type and a function type's labelled parameters
 * (`(item : Any) -> Any`).
 */
export function unqualifiedType(type: string): string {
  return type.replace(QUALIFIED_NAME, (name) => name.slice(name.lastIndexOf('.') + 1))
}

/**
 * The parts of the type between the occurrences of `operator` (`->`, `|`, `&`) outside every
 * bracket, trimmed. It is the one reader of a type's top level: every question about a type's shape
 * (is it a function, a union, an intersection) is asked of its result, so they agree on what a
 * bracket is.
 */
export function splitTopLevel(type: string, operator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < type.length; i++) {
    const c = type[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && type.startsWith(operator, i)) {
      parts.push(type.slice(start, i))
      i += operator.length - 1
      start = i + 1
    }
  }
  parts.push(type.slice(start))
  return parts.map((part) => part.trim())
}

/** The type without the brackets that enclose the whole of it (`((item : Any) -> Any)`), trimmed. */
export function unwrapBrackets(type: string): string {
  let text = type.trim()
  while (text.startsWith('(') && text.endsWith(')')) {
    // The first bracket must be the one the last closes: `(a) -> (b)` is not enclosed.
    let depth = 0
    for (let i = 0; i < text.length - 1; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')') depth--
      if (depth === 0) return text
    }
    text = text.slice(1, -1).trim()
  }
  return text
}

/**
 * Whether the type is a function type: an arrow outside every bracket. The arrow binds loosest, so
 * `Text & Any -> Integer` is a function from `Text & Any`, and an arrow nested in brackets
 * (`Vector (Text -> Integer)`) belongs to an operand, not to the type itself.
 */
export function hasTopLevelArrow(type: string): boolean {
  return splitTopLevel(type, '->').length > 1
}

/** A parameter of a function type with its label: `item : Any`, `~item : Any`. */
const LABELLED = /^~?\s*([^\s:()[\]~]+)\s*:/

/**
 * A name that starts with an uppercase character: a type or constructor name. As the lexer tells
 * it: by the first character (a code point, which may be two UTF-16 units) having Unicode's
 * `Uppercase` property.
 */
const STARTS_UPPERCASE = /^\p{Uppercase}/u

/**
 * The label of a function type's parameter (`(item : Any)`), when it can name the parameter of a
 * function: an identifier as the parser reads one (so `_item` and `élément` are labels), not a type
 * or constructor name and not the wildcard.
 */
function parameterLabel(parameter: string): string | undefined {
  const label = LABELLED.exec(unwrapBrackets(parameter))?.[1]
  if (label == null || label === '_' || !isIdentifier(label)) return undefined
  return STARTS_UPPERCASE.test(label) ? undefined : label
}

/**
 * The parameters of a type with an arrow at its top level. A result that is itself a function type
 * (in brackets: `A -> (B -> C)`) gives its parameters too, as the function takes them one after the
 * other. A parameter's own type is never looked into: `(A -> B) -> C` has one parameter.
 */
function arrowParameters(type: string): (string | undefined)[] | undefined {
  const parts = splitTopLevel(type, '->')
  const result = parts.pop()
  if (result == null || parts.length === 0) return undefined
  return [...parts.map(parameterLabel), ...(arrowParameters(unwrapBrackets(result)) ?? [])]
}

/**
 * Whether the type is the standard library's `Nothing`: written bare or fully qualified. A type of
 * that name defined elsewhere (`My.Library.Types.Nothing`) is another type.
 */
function isNothing(type: string): boolean {
  const name = unwrapBrackets(type)
  return name === 'Nothing' || name === 'Standard.Base.Nothing.Nothing'
}

/**
 * The parameters of a declared function type: one entry per parameter, its label when the type
 * gives one (`(accumulator : Any) -> (item : Any) -> Any`) and `undefined` when it does not
 * (`Any -> Any`). `undefined` when the type is not a function type.
 *
 * An optional function is one: the standard library declares it as a union with `Nothing`
 * (`Vector.sort`'s `on : ((item : Any) -> Any)|Nothing`), and that member is left out. Any other
 * union with a function member (`Filter_Condition | (Any -> Boolean)`) is none, since the argument
 * takes other values too; neither is the bare `Function`, which says nothing of its parameters.
 */
export function functionTypeParameters(
  type: string | undefined,
): (string | undefined)[] | undefined {
  if (type == null) return undefined
  const text = unwrapBrackets(type)
  // The arrow binds loosest: `A -> B | Nothing` is a function, whatever its result is.
  if (hasTopLevelArrow(text)) return arrowParameters(text)
  const members = splitTopLevel(text, '|')
  const others = members.filter((member) => !isNothing(member))
  if (others.length !== 1 || members.length === 1) return undefined
  return arrowParameters(unwrapBrackets(others[0]!))
}

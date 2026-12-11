/** Helpers for the text of a type as the engine reports it (a suggestion's `reprType`). */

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
 * Whether the type is a function type: an arrow outside every bracket. The arrow binds loosest, so
 * `Text & Any -> Integer` is a function from `Text & Any`, and an arrow nested in brackets
 * (`Vector (Text -> Integer)`) belongs to an operand, not to the type itself.
 */
export function hasTopLevelArrow(type: string): boolean {
  let depth = 0
  for (let i = 0; i < type.length; i++) {
    const c = type[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth === 0 && c === '-' && type[i + 1] === '>') return true
  }
  return false
}

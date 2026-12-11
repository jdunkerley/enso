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

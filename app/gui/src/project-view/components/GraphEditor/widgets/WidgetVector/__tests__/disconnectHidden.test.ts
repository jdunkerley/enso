import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { disconnectHidden } from '../disconnectHidden'

/** The code of `[item]` once the `x` in it is disconnected. */
function disconnected(item: string): string {
  const list = Ast.parseExpression(`[${item}]`)!
  const { module } = list
  let x: Ast.AstId | undefined
  Ast.visitRecursive(list, (ast) => {
    if (ast instanceof Ast.Ident && ast.code() === 'x') x = ast.id
  })
  const { origin, value } = disconnectHidden(module, x!)
  module.replaceValue(origin, value ?? Ast.Wildcard.new(module))
  return module.root()!.code().slice(1, -1)
}

test.each([
  ['the item itself', 'x', '_'],
  ['converted to a type', '(x : T)', '_'],
  ['a named argument', 'foo 1 a=x', 'foo 1'],
  ['a named argument among others', 'foo a=x b=2', 'foo b=2'],
  ['the last positional argument', 'foo 1 x', 'foo 1'],
  ['the last one, before named ones', 'foo x b=2', 'foo b=2'],
  // `foo 2` would give the 2 to another parameter, and which one it was for is not known.
  ['a positional argument before another', 'foo x 2', 'foo _ 2'],
  ['a named argument before a positional one', 'foo a=x 2', 'foo a=_ 2'],
  ['the same further out', 'foo a=x b=1 2', 'foo a=_ b=1 2'],
  ['an argument of a call in parentheses', '(foo x) 2', '(foo _) 2'],
  ['a named one of such a call', '(foo a=x) 2', '(foo a=_) 2'],
  ['an argument before one applied to all', 'foo x <| 2', 'foo _ <| 2'],
  ['an argument after one piped in', '2 |> foo x', '2 |> foo _'],
  ['an argument applied to all', 'foo 1 <| x', 'foo 1'],
  ['what a function returns', 'i-> x', 'i-> _'],
  ['an argument in what a function returns', 'i-> foo i x', 'i-> foo i'],
  ['an argument converted to a type', 'foo (x : T)', 'foo'],
  ['the same before another', 'foo (x : T) 2', 'foo _ 2'],
  ['an argument of a call in the call', 'foo (bar x) 2', 'foo (bar) 2'],
  ['a right operand', '1 + x', '1'],
  ['a left operand', 'x + 1', '_ + 1'],
  ['what a method is called on', 'x.foo 1', '_.foo 1'],
])('disconnecting %s: %s', (_name, item, expected) => {
  expect(disconnected(item)).toBe(expected)
})

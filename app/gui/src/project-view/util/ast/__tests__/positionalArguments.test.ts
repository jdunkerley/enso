import { Ast } from '@/util/ast'
import { takesPositionalArgument } from '@/util/ast/positionalArguments'
import { expect, test } from 'vitest'

test.each([
  ['foo x', false],
  ['foo x 2', true],
  ['foo x b=2', false],
  ['foo x b=2 3', true],
  ['(foo x) 2', true],
  ['((foo x)) b=2', false],
  ['(foo x b=1) 2', true],
  ['(foo x : T) 2', true],
  ['foo x <| 2', true],
  ['bar <| foo x', false],
  ['2 |> foo x', true],
  ['foo x |> bar', false],
  ['foo x >> bar', true],
  ['bar << foo x', true],
  ['foo x + 2', false],
  ['bar (foo x) 2', false],
  ['[foo x, 2]', false],
])('%s: %s', (code, expected) => {
  const root = Ast.parseExpression(code)!
  let call: Ast.Ast | undefined
  Ast.visitRecursive(root, (ast) => {
    if (ast instanceof Ast.App && ast.code() === 'foo x') call = ast
  })
  expect(takesPositionalArgument(call!)).toBe(expected)
})

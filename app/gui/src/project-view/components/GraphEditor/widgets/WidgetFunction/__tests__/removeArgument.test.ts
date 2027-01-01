import {
  makeArgument,
  makeModuleMethod,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { Ast } from '@/util/ast'
import { ArgumentApplication, interpretCall } from '@/util/callTree'
import { expect, test } from 'vitest'
import { keepArgumentsInPlace } from '../removeArgument'

const suggestion = makeModuleMethod('local.Foo.Bar.foo', {
  args: [makeArgument('a'), makeArgument('b'), makeArgument('c')],
})

/** The code once `x` is ready to be removed from the call of `foo`; `undefined` if it must stay. */
function prepared(code: string, isKnown: boolean): string | undefined {
  const root = Ast.parseExpression(code)!
  let call: Ast.Expression | undefined
  Ast.visitRecursive(root, (ast) => {
    if (!call && ast instanceof Ast.App && ast.code().startsWith('foo')) call = ast
  })
  const application = ArgumentApplication.FromInterpretedWithInfo(
    interpretCall(call!),
    isKnown ? { suggestion } : {},
  ) as ArgumentApplication
  const applications = [...application.iterApplications()]
  const removed = applications.find(
    ({ argument }) => 'ast' in argument && argument.ast.code() === 'x',
  )!
  return keepArgumentsInPlace(root.module, applications, removed) ?
      root.module.root()!.code()
    : undefined
}

test.each([
  ['foo a=x', 'foo a=x'],
  ['foo a=x 2', 'foo a=x b=2'],
  ['foo a=x 2 3', 'foo a=x b=2 c=3'],
  ['foo b=x 1 3', 'foo b=x a=1 c=3'],
  ['foo x 2', 'foo x b=2'],
  ['foo 1 x', 'foo 1 x'],
  ['foo x c=3', 'foo x c=3'],
  ['(foo a=x) 2', undefined],
  ['foo x <| 2', undefined],
])('%s: %s', (code, expected) => {
  expect(prepared(code, true)).toBe(expected)
})

test.each([
  ['foo a=x', 'foo a=x'],
  ['foo a=x b=2', 'foo a=x b=2'],
  ['foo a=x 2', undefined],
  ['foo x 2', undefined],
])('not knowing the parameters, %s: %s', (code, expected) => {
  expect(prepared(code, false)).toBe(expected)
})

import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import { SuggestionKind } from '$/providers/openedProjects/suggestionDatabase/entry'
import {
  makeArgument,
  makeConstructor,
  makeMethod,
  makeModule,
  makeType,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import {
  choiceKeepingArguments,
  type ChoiceContext,
} from '@/components/GraphEditor/widgets/WidgetSelection/keepArguments'
import { Ast } from '@/util/ast'
import { parseAbsoluteProjectPathRaw, type ProjectPath } from '@/util/projectPath'
import { unwrap } from 'enso-common/src/utilities/data/result'
import { assert, expect, test } from 'vitest'

const ANY = 'Standard.Base.Any.Any'
const INTEGER = 'Standard.Base.Data.Numbers.Integer'
const TEXT = 'Standard.Base.Data.Text.Text'
const FILE = 'Standard.Base.System.File.File'
const CASE = 'Standard.Base.Data.Text.Case_Sensitivity.Case_Sensitivity'
const FILTER = 'Standard.Base.Data.Filter_Condition.Filter_Condition'
const JOIN = 'Standard.Table.Join_Condition.Join_Condition'

function suggestionDb() {
  /** An argument with a third part has that default. */
  const constructor = (type: string, name: string, args: [string, string, string?][]) =>
    makeConstructor(`${type}.${name}`, {
      args: args.map(([arg, reprType, defaultValue]) => ({
        ...makeArgument(arg, reprType),
        ...(defaultValue == null ? {} : { hasDefault: true, defaultValue }),
      })),
    })
  return SuggestionDb.createMock([
    makeModule('Standard.Base.Data.Filter_Condition'),
    makeType(FILTER),
    makeType(JOIN),
    makeType(INTEGER),
    makeType(TEXT),
    makeType(FILE),
    makeMethod(`${FILE}.from`, { args: [makeArgument('that', TEXT)] }),
    constructor(FILTER, 'Equal', [['to', ANY]]),
    constructor(FILTER, 'Not_Equal', [['to', ANY]]),
    constructor(FILTER, 'Less', [['than', ANY]]),
    constructor(FILTER, 'Is_Nothing', []),
    constructor(FILTER, 'Contains', [
      ['substring', ANY, 'Missing_Argument.throw "substring"'],
      ['case_sensitivity', CASE, '..Default'],
    ]),
    constructor(FILTER, 'Starts_With', [
      ['prefix', ANY, 'Missing_Argument.throw "prefix"'],
      ['case_sensitivity', CASE, '..Default'],
    ]),
    constructor(FILTER, 'Between', [
      ['lower', ANY],
      ['upper', ANY],
    ]),
    constructor(FILTER, 'Is_In', [
      ['values', ANY, '[]'],
      ['keep_or_remove', ANY, '..Keep'],
    ]),
    constructor(FILTER, 'Ends_Like', [['suffix', ANY, "''"]]),
    constructor(FILTER, 'Like_Text', [['pattern', TEXT]]),
    constructor(JOIN, 'Raw', [['sql', ANY]]),
    constructor(FILTER, 'Text_Equal', [['to', TEXT]]),
    constructor(FILTER, 'Number_Or_Text', [['to', `${INTEGER} | ${TEXT}`]]),
    constructor(FILTER, 'File_Equal', [['to', FILE]]),
    constructor(FILTER, 'Where', [
      ['to', `(${ANY} -> ${ANY})`],
      ['than', ANY],
    ]),
    constructor(FILTER, 'Both', [
      ['than', ANY],
      ['to', ANY],
    ]),
    constructor(FILTER, 'Equals', [['to', ANY]]),
    constructor(JOIN, 'Equals', [
      ['left', ANY],
      ['right', ANY],
    ]),
    constructor(JOIN, 'Equals_Ignore_Case', [
      ['left', ANY],
      ['right', ANY],
    ]),
  ])
}

const path = (name: string): ProjectPath => unwrap(parseAbsoluteProjectPathRaw(name))

function context(types: Record<string, string> = {}, expectedType?: string): ChoiceContext {
  return {
    suggestionDb: suggestionDb(),
    projectNames: mockProjectNameStore(),
    methodCallSuggestion: () => undefined,
    valueTypes: (value) => (types[value.code()] ? [path(types[value.code()]!)] : []),
    expectedType,
  }
}

/** The code the new choice writes: `undefined` when it takes nothing over. */
function change(code: string, choice: string, ctx: ChoiceContext = context()): string | undefined {
  const module = Ast.MutableModule.Transient()
  const current = Ast.parseExpression(code, module)!
  const result = choiceKeepingArguments(module, current, choice, ctx)
  return typeof result === 'object' ? result.code() : result
}

test.each`
  from                                         | choice                          | to
  ${'..Equal 5'}                               | ${'..Not_Equal'}                | ${'..Not_Equal 5'}
  ${'(..Equal 5)'}                             | ${'..Not_Equal'}                | ${'..Not_Equal 5'}
  ${'..Equal to=5'}                            | ${'..Not_Equal'}                | ${'..Not_Equal to=5'}
  ${'..Equal (a + b)'}                         | ${'..Not_Equal'}                | ${'..Not_Equal (a + b)'}
  ${"..Contains 'a' ..Insensitive"}            | ${'..Starts_With'}              | ${"..Starts_With 'a' ..Insensitive"}
  ${'..Contains case_sensitivity=..Sensitive'} | ${'..Starts_With'}              | ${'..Starts_With case_sensitivity=..Sensitive'}
  ${'..Equal 5'}                               | ${'..Both'}                     | ${'..Both to=5'}
  ${'..Both 1 2'}                              | ${'..Where'}                    | ${'..Where 2 1'}
  ${'Filter_Condition.Equal 5'}                | ${'Filter_Condition.Not_Equal'} | ${'Filter_Condition.Not_Equal 5'}
  ${'..Equal 5'}                               | ${"(..Contains 'z')"}           | ${undefined}
  ${"..Contains 'a' ..Insensitive"}            | ${"(..Contains 'z')"}           | ${"..Contains 'z' ..Insensitive"}
  ${'..Equal 5'}                               | ${'..Less'}                     | ${'..Less 5'}
  ${'..Equal to=x'}                            | ${'..Less'}                     | ${'..Less than=x'}
  ${'(..Less than=x)'}                         | ${'..Equal'}                    | ${'..Equal to=x'}
  ${'..Equal x'}                               | ${'..Contains'}                 | ${'..Contains x'}
  ${'..Equal x'}                               | ${'..Ends_Like'}                | ${'..Ends_Like x'}
  ${'..Ends_Like x'}                           | ${'..Less'}                     | ${'..Less x'}
  ${'..Equal x'}                               | ${'..Between'}                  | ${undefined}
  ${'..Between 1 2'}                           | ${'..Less'}                     | ${undefined}
  ${'..Equal x'}                               | ${'..Is_In'}                    | ${undefined}
  ${'..Is_In [1]'}                             | ${'..Equal'}                    | ${undefined}
  ${'..Equal x'}                               | ${'..Like_Text'}                | ${undefined}
  ${'..Equal x'}                               | ${'Join_Condition.Raw'}         | ${undefined}
  ${'..Equal 5'}                               | ${'..Is_Nothing'}               | ${undefined}
  ${'..Equal'}                                 | ${'..Not_Equal'}                | ${undefined}
  ${'..Is_Nothing'}                            | ${'..Equal'}                    | ${undefined}
  ${'..Mystery 5'}                             | ${'..Not_Equal'}                | ${undefined}
  ${'foo to=5'}                                | ${'..Not_Equal'}                | ${undefined}
  ${'..Equal 5'}                               | ${"'text'"}                     | ${undefined}
  ${'5'}                                       | ${'..Not_Equal'}                | ${undefined}
  ${'..Equal 5'}                               | ${'..Equal'}                    | ${'unchanged'}
  ${'(..Equal to=x)'}                          | ${'..Equal'}                    | ${'unchanged'}
`('$from, choosing $choice, gives $to', ({ from, choice, to }) => {
  expect(change(from, choice)).toBe(to)
})

test.each`
  from              | choice                | types                                  | to
  ${'..Equal 5'}    | ${'..Text_Equal'}     | ${{}}                                  | ${undefined}
  ${"..Equal 'a'"}  | ${'..Text_Equal'}     | ${{}}                                  | ${"..Text_Equal 'a'"}
  ${'..Equal x'}    | ${'..Text_Equal'}     | ${{}}                                  | ${'..Text_Equal x'}
  ${'..Equal x'}    | ${'..Text_Equal'}     | ${{ x: INTEGER }}                      | ${undefined}
  ${'..Equal x'}    | ${'..Text_Equal'}     | ${{ x: TEXT }}                         | ${'..Text_Equal x'}
  ${'..Equal -5'}   | ${'..Number_Or_Text'} | ${{}}                                  | ${'..Number_Or_Text -5'}
  ${'..Equal True'} | ${'..Number_Or_Text'} | ${{}}                                  | ${undefined}
  ${"..Equal 'a'"}  | ${'..File_Equal'}     | ${{}}                                  | ${"..File_Equal 'a'"}
  ${'..Equal 5'}    | ${'..File_Equal'}     | ${{}}                                  | ${undefined}
  ${'..Equal [1]'}  | ${'..Text_Equal'}     | ${{}}                                  | ${undefined}
  ${'..Equal x'}    | ${'..Text_Equal'}     | ${{ x: 'Standard.Table.Table.Table' }} | ${undefined}
`('a value that cannot fit is dropped: $from to $choice', ({ from, choice, types, to }) => {
  expect(change(from, choice, context(types))).toBe(to)
})

test('a constructor name of two types resolves to the type of the other choice', () => {
  expect(change("..Equals 'a' 'b'", '..Equals_Ignore_Case')).toBe("..Equals_Ignore_Case 'a' 'b'")
  expect(change("..Equals_Ignore_Case 'a' 'b'", '..Equals')).toBe("..Equals 'a' 'b'")
  expect(change('..Equals 5', '..Not_Equal')).toBe('..Not_Equal 5')
})

test('the engine’s call info says which constructor the old choice is', () => {
  const ctx = context()
  const joinEquals = ctx.suggestionDb.getEntryByProjectPath(path(`${JOIN}.Equals`))
  assert(joinEquals?.kind === SuggestionKind.Constructor)
  const fromEngine = { ...ctx, methodCallSuggestion: () => joinEquals }
  expect(change("..Equals 'a'", '..Not_Equal', fromEngine)).toBeUndefined()
})

test('the value taken over is the same AST', () => {
  const module = Ast.MutableModule.Transient()
  const current = Ast.parseExpression('..Equal (f x)', module)
  assert(current instanceof Ast.MutableApp)
  const value = current.argument
  const result = choiceKeepingArguments(module, current, '..Not_Equal', context())
  assert(result instanceof Ast.MutableApp)
  expect(result.argument.id).toBe(value.id)
  expect(result.argument.externalId).toBe(value.externalId)
})

test('a lambda that is no longer last is put in parentheses', () => {
  expect(change('..Both 1 x-> x', '..Where')).toBe('..Where (x-> x) 1')
})

import { makeMethod } from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import * as widgetCfg from '$/providers/openedProjects/widgetRegistry/configuration'
import {
  hiddenParameters,
  insertPrefixArgument,
} from '@/components/GraphEditor/widgets/WidgetFunction/hiddenParameters'
import { Ast } from '@/util/ast'
import { ArgumentApplication, ArgumentPlaceholder, interpretCall } from '@/util/callTree'
import { assert, expect, test } from 'vitest'
import type { SuggestionEntryArgument } from 'ydoc-shared/languageServerTypes/suggestions'
import { assertDefined } from 'ydoc-shared/util/assert'

const T = 'Standard.Base.Data.Time.'
const required = (name: string, type: string): SuggestionEntryArgument => ({
  name,
  reprType: type,
  isSuspended: false,
  hasDefault: false,
})
const optional = (name: string, type: string, defaultValue: string): SuggestionEntryArgument => ({
  name,
  reprType: type,
  isSuspended: false,
  hasDefault: true,
  defaultValue,
})

const dateTimeNew = makeMethod('Standard.Base.Data.Time.Date_Time.Date_Time.new', {
  args: [
    required('year', 'Standard.Base.Data.Numbers.Integer'),
    required('month', 'Standard.Base.Data.Numbers.Integer'),
    required('day', 'Standard.Base.Data.Numbers.Integer'),
    optional('hour', 'Standard.Base.Data.Numbers.Integer', '0'),
    optional('minute', 'Standard.Base.Data.Numbers.Integer', '0'),
    optional('second', 'Standard.Base.Data.Numbers.Integer', '0'),
    optional('zone', `${T}Time_Zone.Time_Zone | Standard.Base.Nothing.Nothing`, 'Time_Zone.system'),
  ],
})

function applicationOf(code: string | Ast.Expression, configuration?: widgetCfg.FunctionCall) {
  const ast = typeof code === 'string' ? Ast.parseExpression(code) : code
  assertDefined(ast)
  return ArgumentApplication.FromInterpretedWithInfo(interpretCall(ast), {
    suggestion: dateTimeNew,
    widgetCfg: configuration,
    subjectAsSelf: true,
  })
}

test('lists the unset, hidden parameters in parameter order', () => {
  const hidden = hiddenParameters(applicationOf('Date_Time.new 2020 1 15'))
  expect(hidden.map((p) => p.name)).toEqual(['hour', 'minute', 'second', 'zone'])
  expect(hidden.map((p) => p.type)).toEqual([
    'Integer',
    'Integer',
    'Integer',
    'Time_Zone | Nothing',
  ])
  expect(hidden.map((p) => p.defaultCode)).toEqual(['0', '0', '0', 'Time_Zone.system'])
})

test('a parameter that is already given is not listed', () => {
  const hidden = hiddenParameters(applicationOf('Date_Time.new 2020 1 15 hour=3'))
  expect(hidden.map((p) => p.name)).toEqual(['minute', 'second', 'zone'])
})

test('an expression that is not an application has no hidden parameters', () => {
  const ast = Ast.parseExpression('Date_Time.new')
  assertDefined(ast)
  expect(hiddenParameters(ast)).toEqual([])
})

/** `Date_Time.new` whose front matter sets the display of some of its arguments. */
function dateTimeNewWith(display: Record<string, 'always' | 'selected' | 'when_modified'>) {
  return makeMethod('Standard.Base.Data.Time.Date_Time.Date_Time.new', {
    args: dateTimeNew.arguments,
    arguments: display,
  })
}

function hiddenNamesWith(display: Record<string, 'always' | 'selected' | 'when_modified'>) {
  const ast = Ast.parseExpression('Date_Time.new 2020 1 15')
  assertDefined(ast)
  const app = ArgumentApplication.FromInterpretedWithInfo(interpretCall(ast), {
    suggestion: dateTimeNewWith(display),
    widgetCfg: undefined,
    subjectAsSelf: true,
  })
  return hiddenParameters(app).map((p) => p.name)
}

test('a parameter configured to always show is not hidden', () => {
  expect(hiddenNamesWith({ zone: 'always' })).toEqual(['hour', 'minute', 'second'])
})

test('a `selected` parameter is not in the ＋ menu', () => {
  // The menu shows only while the node is selected, and then a `selected` parameter is on the node.
  expect(hiddenNamesWith({ minute: 'selected' })).toEqual(['hour', 'second', 'zone'])
})

test('a `when_modified` parameter is in the ＋ menu', () => {
  expect(hiddenNamesWith({ minute: 'when_modified' })).toEqual(['hour', 'minute', 'second', 'zone'])
})

test('the placeholder flags: only later unset parameters ask to be named (the menu names every pick)', () => {
  // The ＋ menu passes `forceNamed`, so the first one is named too (see the insertion tests).
  const app = applicationOf('Date_Time.new 2020 1 15')
  assert(app instanceof ArgumentApplication)
  const named = new Map(
    [...app.iterApplications()].flatMap(({ argument }) =>
      argument instanceof ArgumentPlaceholder ?
        [[argument.argInfo.name, argument.insertAsNamed]]
      : [],
    ),
  )
  expect(named).toEqual(
    new Map([
      ['hour', false],
      ['minute', true],
      ['second', true],
      ['zone', true],
    ]),
  )
})

test.each`
  code                              | picked      | forceNamed | expected
  ${'Date_Time.new 2020 1 15'}      | ${'hour'}   | ${true}    | ${'Date_Time.new 2020 1 15 hour=0'}
  ${'Date_Time.new 2020 1 15'}      | ${'hour'}   | ${false}   | ${'Date_Time.new 2020 1 15 0'}
  ${'Date_Time.new 2020 1 15 9 30'} | ${'second'} | ${true}    | ${'Date_Time.new 2020 1 15 9 30 second=0'}
  ${'Date_Time.new 2020 1 15'}      | ${'zone'}   | ${true}    | ${'Date_Time.new 2020 1 15 zone=Time_Zone.system'}
`(
  'inserting $picked into $code (forceNamed $forceNamed) gives $expected',
  ({ code, picked, forceNamed, expected }) => {
    const block = Ast.parseBlock(`x = ${code}`)
    const assignment = [...block.statements()][0]
    assert(assignment instanceof Ast.Assignment)
    const app = applicationOf(assignment.expression)
    assert(app instanceof ArgumentApplication)
    const target = [...app.iterApplications()].find(
      ({ argument }) => argument instanceof ArgumentPlaceholder && argument.argInfo.name === picked,
    )
    assertDefined(target)
    assert(target.argument instanceof ArgumentPlaceholder)
    const hidden = hiddenParameters(app).find((p) => p.name === picked)
    assertDefined(hidden)
    const edit = block.module.edit()
    const value = Ast.parseExpression(hidden.defaultCode, edit)
    assertDefined(value)
    insertPrefixArgument(edit, target.appTree, target.argument, value, forceNamed)
    expect(edit.getVersion(block).code()).toBe(`x = ${expected}`)
  },
)

test('a function type keeps its shape and its parameter names', () => {
  const build = makeMethod('Standard.Base.Data.Vector.Vector.build_with', {
    args: [
      required('count', 'Standard.Base.Data.Numbers.Integer'),
      optional(
        'function',
        '(index : Standard.Base.Data.Numbers.Integer) -> (item : Standard.Base.Any.Any) -> Standard.Base.Any.Any',
        '(i-> x-> x)',
      ),
      optional(
        'condition',
        'Standard.Base.Data.Filter_Condition.Filter_Condition | (Standard.Base.Any.Any -> Standard.Base.Data.Boolean.Boolean)',
        '(_-> True)',
      ),
    ],
  })
  const ast = Ast.parseExpression('Vector.build_with 3')
  assertDefined(ast)
  const application = ArgumentApplication.FromInterpretedWithInfo(interpretCall(ast), {
    suggestion: build,
    subjectAsSelf: true,
  })
  expect(hiddenParameters(application).map((p) => p.type)).toEqual([
    '(index : Integer) -> (item : Any) -> Any',
    'Filter_Condition | (Any -> Boolean)',
  ])
})

test('a hidden parameter that takes a function says its declared type', () => {
  const on =
    '((item : Standard.Base.Any.Any) -> Standard.Base.Any.Any) | Standard.Base.Nothing.Nothing'
  const sort = makeMethod('Standard.Base.Data.Vector.Vector.sort', {
    args: [
      required('self', 'Standard.Base.Data.Vector.Vector'),
      optional('order', 'Standard.Base.Data.Sort_Direction.Sort_Direction', '..Ascending'),
      optional('on', on, 'Nothing'),
    ],
  })
  const ast = Ast.parseExpression('prices.sort')
  assertDefined(ast)
  const app = ArgumentApplication.FromInterpretedWithInfo(interpretCall(ast), {
    suggestion: sort,
    subjectAsSelf: true,
  })
  expect(hiddenParameters(app).map((p) => [p.name, p.functionType])).toEqual([
    ['order', undefined],
    ['on', on],
  ])
})

/**
 * @file The function the `+` of an empty function argument writes: its text for one and two
 * parameters, named by the declared type or not, and its place in the call, as `WidgetFunction`
 * writes any placeholder's value (`insertPrefixArgument`).
 */
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import {
  newFunctionCode,
  newParameterNames,
  passThroughLambda,
} from '$/providers/openedProjects/graph/newFunction'
import {
  makeArgument,
  makeMethod,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { insertPrefixArgument } from '@/components/GraphEditor/widgets/WidgetFunction/hiddenParameters'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { hasSyntaxError } from '@/util/ast/syntax'
import { ArgumentApplication, ArgumentPlaceholder, interpretCall } from '@/util/callTree'
import { functionTypeParameters } from '@/util/typeText'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'

const ANY = 'Standard.Base.Any.Any'
const INTEGER = 'Standard.Base.Data.Numbers.Integer'
const NOTHING = 'Standard.Base.Nothing.Nothing'
const ORDERING = 'Standard.Base.Data.Ordering.Ordering'
const MAP_TYPE = `(item : ${ANY}) -> ${ANY}`
const FOLD_TYPE = `(accumulator : ${ANY}) -> (item : ${ANY}) -> ${ANY}`
const unused = () => false

test.each([
  [MAP_TYPE, ['item']],
  [FOLD_TYPE, ['accumulator', 'item']],
  [`(index : Standard.Base.Data.Numbers.Integer) -> (item : ${ANY}) -> ${ANY}`, ['index', 'item']],
  [`${ANY} -> ${ANY}`, [undefined]],
  [`${ANY} -> ${ANY} -> ${ANY}`, [undefined, undefined]],
  [`(${ANY} -> ${ANY})`, [undefined]],
  [`((item : ${ANY}) -> ${ANY})`, ['item']],
  // A parameter that is itself a function is one parameter.
  [`(${ANY} -> ${ANY}) -> ${ANY}`, [undefined]],
  [`(compare : ${ANY} -> ${ANY}) -> ${ANY}`, ['compare']],
  [`(~item : ${ANY}) -> ${ANY}`, ['item']],
  [`Standard.Base.Data.Vector.Vector ${ANY} -> ${ANY}`, [undefined]],
  // A result that is itself a function type in parentheses: its parameters are the function's too.
  [`(first : ${INTEGER}) -> ((second : ${INTEGER}) -> ${INTEGER})`, ['first', 'second']],
  [`${ANY} -> (${ANY} -> (${ANY} -> ${ANY}))`, [undefined, undefined, undefined]],
  // An arrow inside a parameter's type adds no parameter, however deep.
  [`(compare : ${ANY} -> (${ANY} -> ${ANY})) -> ${ANY}`, ['compare']],
  [`(${ANY} -> (${ANY} -> ${ANY})) -> ((item : ${ANY}) -> ${ANY})`, [undefined, 'item']],
  // A result that is an optional function is a value, not more parameters.
  [`${ANY} -> ((${ANY} -> ${ANY}) | ${NOTHING})`, [undefined]],
  // Any identifier is a label: the parser's check, not an ASCII pattern.
  [`(_item : ${INTEGER}) -> ${INTEGER}`, ['_item']],
  [`(élément : ${INTEGER}) -> ${INTEGER}`, ['élément']],
  [`(item_2 : ${INTEGER}) -> ${INTEGER}`, ['item_2']],
  // What is no variable name is no label.
  [`(Item : ${INTEGER}) -> ${INTEGER}`, [undefined]],
  [`(_ : ${INTEGER}) -> ${INTEGER}`, [undefined]],
  [`(+ : ${INTEGER}) -> ${INTEGER}`, [undefined]],
  // An optional function (`Vector.sort`'s `on` and `by`): the `Nothing` of the union is left out.
  [`((item : ${ANY}) -> ${ANY})|${NOTHING}`, ['item']],
  [`((item : ${ANY}) -> ${ANY}) | ${NOTHING}`, ['item']],
  [`${NOTHING} | (${ANY} -> ${ANY})`, [undefined]],
  [`(${ANY} -> ${ANY} -> (${ORDERING}|${NOTHING}))|${NOTHING}`, [undefined, undefined]],
  [`(${ANY} -> ${ANY} -> (${ORDERING} | Nothing)) | Nothing`, [undefined, undefined]],
  // The arrow binds loosest: this is a function that returns `Ordering | Nothing`.
  [`(item : ${ANY}) -> ${ORDERING} | ${NOTHING}`, ['item']],
])('the parameters of the function type %j are %j', (type, parameters) => {
  expect(functionTypeParameters(type)).toEqual(parameters)
})

test.each([
  [undefined],
  [ANY],
  ['Standard.Base.Data.Text.Text | Standard.Base.Data.Numbers.Integer'],
  // A union with a function member takes other values too: it is not a function type.
  [`Standard.Base.Data.Filter_Condition.Filter_Condition | ((item : ${ANY}) -> ${ANY})`],
  [`Standard.Base.Data.Vector.Vector (${ANY} -> ${ANY})`],
  ['Standard.Base.Function.Function'],
  // Only `Nothing` is left out of a union: with any other member the argument takes other values.
  [`(${ANY} -> ${ANY}) | ${NOTHING} | Standard.Base.Data.Text.Text`],
  [`Standard.Base.Data.Text.Text | ${NOTHING}`],
  [`${NOTHING} | ${NOTHING}`],
  [NOTHING],
])('%j is not a function type', (type) => {
  expect(functionTypeParameters(type)).toBeUndefined()
  expect(newFunctionCode(type, unused)).toBeUndefined()
})

test.each([
  [MAP_TYPE, 'item-> item'],
  [FOLD_TYPE, 'accumulator-> item-> accumulator'],
  [`${ANY} -> ${ANY}`, 'x-> x'],
  [`${ANY} -> ${ANY} -> ${ANY}`, 'x-> y-> x'],
  [`${ANY} -> ${ANY} -> ${ANY} -> ${ANY} -> ${ANY}`, 'x-> y-> z-> x4-> x'],
  [`(first : ${INTEGER}) -> ((second : ${INTEGER}) -> ${INTEGER})`, 'first-> second-> first'],
  [`(_item : ${INTEGER}) -> ${INTEGER}`, '_item-> _item'],
  [`(élément : ${INTEGER}) -> ${INTEGER}`, 'élément-> élément'],
  [`((item : ${ANY}) -> ${ANY})|${NOTHING}`, 'item-> item'],
  [`(${ANY} -> ${ANY} -> (${ORDERING}|${NOTHING}))|${NOTHING}`, 'x-> y-> x'],
])('the function written for %j is %j', (type, code) => {
  expect(newFunctionCode(type, unused)).toBe(code)
})

test('one parameter returns itself, two return the first', () => {
  expect(passThroughLambda(['item'])).toBe('item-> item')
  expect(passThroughLambda(['acc', 'item'])).toBe('acc-> item-> acc')
})

test('a name that is bound already gets a number, so the new function shadows nothing', () => {
  const bound = new Set(['item', 'item1', 'x'])
  const isUsed = (name: string) => bound.has(name)
  expect(newFunctionCode(MAP_TYPE, isUsed)).toBe('item2-> item2')
  expect(newFunctionCode(FOLD_TYPE, isUsed)).toBe('accumulator-> item2-> accumulator')
  expect(newFunctionCode(`${ANY} -> ${ANY} -> ${ANY}`, isUsed)).toBe('x1-> y-> x1')
})

test('two parameters of the same name are told apart', () => {
  expect(newParameterNames(['item', 'item'], unused)).toEqual(['item', 'item1'])
  expect(newParameterNames([undefined, 'x'], unused)).toEqual(['x', 'x1'])
})

const VECTOR = 'Standard.Base.Data.Vector.Vector'
const onProblems = {
  ...makeArgument('on_problems', 'Standard.Base.Errors.Problem_Behavior.Problem_Behavior'),
  hasDefault: true,
  defaultValue: '..Report_Warning',
}
const map = makeMethod(`${VECTOR}.map`, {
  args: [makeArgument('self', VECTOR), makeArgument('function', MAP_TYPE), onProblems],
})
const fold = makeMethod(`${VECTOR}.fold`, {
  args: [makeArgument('self', VECTOR), makeArgument('init'), makeArgument('function', FOLD_TYPE)],
})

/**
 * The line `result = <code>` after `value` is written into the unset argument `name`, as
 * `WidgetFunction` writes a placeholder's value. `value` is given the argument's declared type.
 */
function setArgument(
  code: string,
  method: typeof map,
  name: string,
  value: (reprType: string) => string,
  forceNamed = false,
  /** The parameter the call's information says a function fills (`parameterFilledBy`). */
  filledParameter: (lambda: Ast.AstId) => string | undefined = () => 'function',
) {
  const edit = Ast.MutableModule.Transient()
  const block = Ast.parseBlock(`result = ${code}`, edit)
  edit.setRoot(block)
  const line = [...block.statements()][0]
  assert(line instanceof Ast.MutableAssignment)
  const call = ArgumentApplication.FromInterpretedWithInfo(interpretCall(line.expression), {
    suggestion: method,
    subjectAsSelf: true,
  })
  assert(call instanceof ArgumentApplication)
  const argApp = [...call.iterApplications()].find(
    (app) => app.argument instanceof ArgumentPlaceholder && app.argument.argInfo.name === name,
  )
  assert(argApp != null && argApp.argument instanceof ArgumentPlaceholder)
  const written_ = Ast.parseExpression(value(argApp.argument.argInfo.reprType), edit)!
  const result = insertPrefixArgument(
    edit,
    argApp.appTree,
    argApp.argument,
    written_,
    forceNamed,
    filledParameter,
  )
  Ast.repair(block, edit)
  const written = [...block.statements()][0]
  assert(written instanceof Ast.MutableAssignment)
  return {
    result,
    code: written.expression.code(),
    frame: functionFrameOf(written.expression),
    syntaxError: hasSyntaxError(written.expression),
  }
}

/** The line `result = <code>` after the new function is written into the unset `function`. */
function createFunction(code: string, method: typeof map) {
  return setArgument(code, method, 'function', (type) => {
    const lambda = newFunctionCode(type, unused)
    assert(lambda != null)
    return lambda
  })
}

test.each([
  // Positional: the first unset argument.
  ['prices.map', map, 'prices.map item-> item', ['item']],
  [
    'prices.fold 0',
    fold,
    'prices.fold 0 accumulator-> item-> accumulator',
    ['accumulator', 'item'],
  ],
  // Positional, before an argument written by name: in parentheses, since a lambda takes
  // everything after its arrow.
  [
    'prices.map on_problems=..Ignore',
    map,
    'prices.map (item-> item) on_problems=..Ignore',
    ['item'],
  ],
  // Named: an argument before it is unset.
  [
    'prices.fold',
    fold,
    'prices.fold function=accumulator-> item-> accumulator',
    ['accumulator', 'item'],
  ],
] as const)(
  'the function of %j is written in its place, and is the frame of the node',
  (code, method, written, parameters) => {
    const result = createFunction(code, method)
    expect(result.code).toBe(written)
    expect(result.frame?.inputs.map((input) => input.name)).toEqual(parameters)
    expect(result.frame?.result.kind).toBe('name')
    // The same code, read from its text, is the same call: the lambda is the argument.
    const reparsed = functionFrameOf(Ast.parseExpression(result.code)!)
    expect(reparsed?.inputs.map((input) => input.name)).toEqual(parameters)
  },
)

const MENU = true
const WIDGET = false

test.each([
  // The function the `+` wrote, then a later argument set from the argument menu (always named)
  // or from its widget.
  ['prices.map item-> item', map, MENU, 'prices.map (item-> item) on_problems=..Ignore', ['item']],
  // From its widget too it is written by name: a function followed by a positional argument could
  // not be given a second line.
  [
    'prices.map item-> item',
    map,
    WIDGET,
    'prices.map (item-> item) on_problems=..Ignore',
    ['item'],
  ],
  // A function the user wrote by hand.
  ['prices.map x-> x + 1', map, MENU, 'prices.map (x-> x + 1) on_problems=..Ignore', ['x']],
  ['prices.map x-> x + 1', map, WIDGET, 'prices.map (x-> x + 1) on_problems=..Ignore', ['x']],
  // A function already in parentheses is left as it is.
  [
    'prices.map (item-> item)',
    map,
    MENU,
    'prices.map (item-> item) on_problems=..Ignore',
    ['item'],
  ],
  [
    'prices.map (item-> item)',
    map,
    WIDGET,
    'prices.map (item-> item) on_problems=..Ignore',
    ['item'],
  ],
] as const)(
  'a later argument set after the function of %j keeps the function the frame (menu: %j)',
  (code, method, forceNamed, written, parameters) => {
    const result = setArgument(code, method, 'on_problems', () => '..Ignore', forceNamed)
    expect(result.code).toBe(written)
    expect(result.frame?.inputs.map((input) => input.name)).toEqual(parameters)
    const reparsed = functionFrameOf(Ast.parseExpression(result.code)!)
    expect(reparsed?.inputs.map((input) => input.name)).toEqual(parameters)
  },
)

test('an argument set before a function written by name leaves the function as it is', () => {
  const result = setArgument(
    'prices.fold function=accumulator-> item-> accumulator',
    fold,
    'init',
    () => '0',
  )
  expect(result.code).toBe('prices.fold 0 function=accumulator-> item-> accumulator')
  expect(result.frame?.inputs.map((input) => input.name)).toEqual(['accumulator', 'item'])
})

// A function with a block body cannot stand in parentheses nor before another argument: a later
// argument is written by name before it (real-engine run 2, defect 1).
const BLOCK_BODY = '\n    node1 = item * 2\n    node1'

test.each([
  ['from the argument menu', MENU],
  ['from its widget', WIDGET],
] as const)(
  'a later argument set %s on a call whose function has a block body is written by name before the function',
  (_name, forceNamed) => {
    const result = setArgument(
      `prices.map item->${BLOCK_BODY}`,
      map,
      'on_problems',
      () => '..Ignore',
      forceNamed,
    )
    expect(result.result).toEqual(Ok())
    expect(result.code).toBe(`prices.map on_problems=..Ignore item->${BLOCK_BODY}`)
    expect(result.syntaxError).toBe(false)
    expect(result.frame?.isBlock).toBe(true)
    expect(result.frame?.inputs.map((input) => input.name)).toEqual(['item'])
    const reparsed = functionFrameOf(Ast.parseExpression(result.code)!)
    expect(reparsed?.isBlock).toBe(true)
    expect([...(reparsed?.block?.statements() ?? [])].map((line) => line.code())).toEqual([
      'node1 = item * 2',
      'node1',
    ])
  },
)

test('a value that is not one operand is written in parentheses before the block function', () => {
  const result = setArgument(
    `prices.map item->${BLOCK_BODY}`,
    map,
    'on_problems',
    () => 'choose_policy 0',
  )
  expect(result.result).toEqual(Ok())
  expect(result.code).toBe(`prices.map on_problems=(choose_policy 0) item->${BLOCK_BODY}`)
  expect(result.frame?.isBlock).toBe(true)
})

test('a block function given by name needs no call information', () => {
  const result = setArgument(
    `prices.map function=item->${BLOCK_BODY}`,
    map,
    'on_problems',
    () => '..Ignore',
    WIDGET,
    () => undefined,
  )
  expect(result.result).toEqual(Ok())
  expect(result.code).toBe(`prices.map on_problems=..Ignore function=item->${BLOCK_BODY}`)
  expect(result.syntaxError).toBe(false)
})

test.each([
  ['the call is not known', (): string | undefined => undefined],
  // `wrap f=10 x->` gives `10` to `wrap`; `wrap (x-> …) f=10` gives it to what `wrap` returns.
  [
    'the argument is named as the parameter the function fills',
    (): string | undefined => 'on_problems',
  ],
] as const)('nothing is written before a block function when %s', (_name, filledParameter) => {
  const before = `prices.map item->${BLOCK_BODY}`
  const result = setArgument(before, map, 'on_problems', () => '..Ignore', MENU, filledParameter)
  expect(result.result.ok).toBe(false)
  expect(result.code).toBe(before)
})

// A node's frame is the first function among its call's arguments (`functionFrameOf`). A second
// function written before the one of several lines would be that first one: the open frame would
// show another function.
const mapWithFallback = makeMethod(`${VECTOR}.map_with_fallback`, {
  args: [
    makeArgument('self', VECTOR),
    makeArgument('function', MAP_TYPE),
    { ...makeArgument('secondary', MAP_TYPE), hasDefault: true, defaultValue: 'Nothing' },
    onProblems,
  ],
})

test('a second function is not written before a block function: it would take its place as the frame', () => {
  const before = `prices.map_with_fallback item->${BLOCK_BODY}`
  const result = setArgument(before, mapWithFallback, 'secondary', () => 'v-> v', MENU)
  expect(result.result.ok).toBe(false)
  expect(result.code).toBe(before)
  expect(result.frame?.inputs.map((input) => input.name)).toEqual(['item'])
  expect(result.frame?.isBlock).toBe(true)
})

test('an argument that is no function is still written before a block function of that call', () => {
  const result = setArgument(
    `prices.map_with_fallback item->${BLOCK_BODY}`,
    mapWithFallback,
    'on_problems',
    () => '..Ignore',
    MENU,
  )
  expect(result.result).toEqual(Ok())
  expect(result.code).toBe(`prices.map_with_fallback on_problems=..Ignore item->${BLOCK_BODY}`)
  expect(result.frame?.inputs.map((input) => input.name)).toEqual(['item'])
})

test('with an earlier function as the frame, a second function is written before the block function', () => {
  const result = setArgument(
    `prices.map_with_fallback (first-> first) item->${BLOCK_BODY}`,
    {
      ...mapWithFallback,
      arguments: [
        mapWithFallback.arguments[0]!,
        makeArgument('first', MAP_TYPE),
        ...mapWithFallback.arguments.slice(1),
      ],
    },
    'secondary',
    () => 'v-> v',
    MENU,
  )
  expect(result.result).toEqual(Ok())
  expect(result.code).toBe(
    `prices.map_with_fallback (first-> first) secondary=(v-> v) item->${BLOCK_BODY}`,
  )
  expect(result.frame?.inputs.map((input) => input.name)).toEqual(['first'])
})

test('the refusals before a block function say why, and what can be done', () => {
  const before = `prices.map item->${BLOCK_BODY}`
  const unknown = setArgument(
    before,
    map,
    'on_problems',
    () => '..Ignore',
    MENU,
    () => undefined,
  )
  expect(unknown.result).toMatchObject({
    ok: false,
    error: {
      payload:
        'What the component calls is not known, so the argument cannot be written before its function. Run the component first, or write the argument in the code yourself.',
    },
  })
  const second = setArgument(
    `prices.map_with_fallback item->${BLOCK_BODY}`,
    mapWithFallback,
    'secondary',
    () => 'v-> v',
  )
  expect(second.result).toMatchObject({
    ok: false,
    error: {
      payload:
        'A function cannot be written before a function of several lines: it would be shown in its place.',
    },
  })
})

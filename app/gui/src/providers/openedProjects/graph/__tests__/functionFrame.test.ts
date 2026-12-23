import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { frameSummary, functionFrameOf } from '../functionFrame'

function frameOf(code: string) {
  const expression = Ast.parseExpression(code)
  expect(expression).toBeDefined()
  return functionFrameOf(expression!)
}

test('a block lambda: one input, a node per line, the last line is the output', () => {
  const frame = frameOf('prices.map item->\n    gross = item * rate\n    gross.round')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['item'])
  expect(frame!.inputs[0]!.pattern.code()).toBe('item')
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['item * rate', 'gross.round'])
  expect(frame!.body.map((node) => node.binding)).toEqual(['gross', undefined])
  expect(frame!.body.map((node) => node.externalId)).toEqual(
    frame!.body.map((node) => node.expression.externalId),
  )
  expect(frame!.output).toBe(frame!.body[1])
  expect(frame!.lambda.code()).toBe('item->\n    gross = item * rate\n    gross.round')
  expect(frame!.lambdaId).toBe(frame!.lambda.externalId)
  expect(frameSummary(frame!)).toBe('item -> 2 steps')
})

test('a curried one-line lambda: both inputs, one body node, sampled by the outer lambda', () => {
  const frame = frameOf('prices.map_with_index index-> item-> index * item')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['index', 'item'])
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['index * item'])
  expect(frame!.body[0]!.binding).toBeUndefined()
  expect(frame!.output).toBe(frame!.body[0])
  expect(frame!.lambda.code()).toBe('index-> item-> index * item')
  expect(frame!.lambdaId).toBe(frame!.lambda.externalId)
  expect(frameSummary(frame!)).toBeUndefined()
})

test('a lambda after another argument: fold', () => {
  const frame = frameOf('prices.fold 0 accumulator-> item->\n    accumulator + item')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['accumulator', 'item'])
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['accumulator + item'])
  expect(frame!.lambda.code()).toBe('accumulator-> item->\n    accumulator + item')
  expect(frameSummary(frame!)).toBe('accumulator -> item -> 1 step')
})

test.each(['prices.map transform', 'prices.map (_ * 2)', 'prices.map .length', 'prices.sum', '42'])(
  'no frame for `%s`',
  (code) => {
    expect(frameOf(code)).toBeUndefined()
  },
)

test('a lambda in parentheses is a frame, sampled by the lambda and not by its group', () => {
  const frame = frameOf('prices.map (item-> item * 2)')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['item'])
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['item * 2'])
  expect(frame!.lambda.code()).toBe('item-> item * 2')
  expect(frame!.lambda).toBeInstanceOf(Ast.OprApp)
  expect(frame!.lambdaId).toBe(frame!.lambda.externalId)
  const group = Ast.parseExpression('prices.map (item-> item * 2)')
  assert(group instanceof Ast.MutableApp)
  expect(frame!.lambdaId).not.toBe(group.argument.externalId)
})

test('curried lambdas in parentheses, after another argument', () => {
  const frame = frameOf('prices.fold 0 (acc-> item-> acc + item)')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['acc', 'item'])
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['acc + item'])
  expect(frame!.lambda.code()).toBe('acc-> item-> acc + item')
})

test('each curried right-hand side may be parenthesised too', () => {
  const frame = frameOf('prices.fold 0 (acc-> (item-> acc + item))')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['acc', 'item'])
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['acc + item'])
  expect(frame!.lambda.code()).toBe('acc-> (item-> acc + item)')
})

test('a parenthesised lambda followed by a named argument', () => {
  const frame = frameOf('prices.map (item-> item * 2) on_problems=..Ignore')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['item'])
  expect(frame!.body.map((node) => node.expression.code())).toEqual(['item * 2'])
  expect(frame!.lambdaId).toBe(frame!.lambda.externalId)
  expect(frame!.lambda.code()).toBe('item-> item * 2')
})

test('a lambda in nested parentheses', () => {
  const frame = frameOf('prices.map ((item-> item))')
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(['item'])
  // The body is the bare name of the parameter: no node, the parameter is what is returned.
  expect(frame!.body).toEqual([])
  expect(frame!.result).toMatchObject({ kind: 'name', binding: frame!.inputs[0]!.source.id })
  expect(frame!.lambda.code()).toBe('item-> item')
  expect(frame!.lambdaId).toBe(frame!.lambda.externalId)
})

test.each([
  ['prices.map ((item) -> item * 2)', 'item'],
  ['prices.map ((item : Integer) -> item * 2)', 'item'],
  ['prices.fold 0 ((acc) -> (item : Integer) -> acc + item)', 'acc, item'],
])('parentheses and a type around a parameter do not change its name: `%s`', (code, names) => {
  const frame = frameOf(code)
  expect(frame).toBeDefined()
  expect(frame!.inputs.map((input) => input.name)).toEqual(names.split(', '))
  // The pattern is the identifier the binding analysis binds.
  for (const input of frame!.inputs) {
    expect(input.pattern).toBeInstanceOf(Ast.Ident)
    expect(input.pattern.code()).toBe(input.name)
  }
})

test('a lambda whose parts an edit has removed is no frame, rather than an assertion', () => {
  // The module an edit is half through: the line's statement is still listed by the block, its
  // expression is gone. A reactive index may read the node's AST just then.
  const module = Ast.MutableModule.Transient()
  const lambda = Ast.parseExpression(
    'prices.map item->\n    gross = item * rate\n    gross.round',
    module,
  )!
  const first = functionFrameOf(lambda)
  assert(first != null)
  const assignment = first.body[0]!.outerAst
  assert(assignment instanceof Ast.Assignment)
  module.delete(assignment.expression.id)
  expect(() => functionFrameOf(lambda)).not.toThrow()
  expect(functionFrameOf(lambda)).toBeUndefined()
})

test('a call written in parentheses has the frame of its lambda argument', () => {
  expect(frameOf('(prices.map item-> item * 2)')?.inputs.map((input) => input.name)).toEqual([
    'item',
  ])
})

test.each([
  ['an expression', 'prices.map item->\n    scaled = item * 2\n    scaled + 1', 'node'],
  ['an assignment', 'prices.map item->\n    item + 1\n    scaled = item * 2', 'none'],
  ['a local function’s definition', 'prices.map item->\n    item + 1\n    scale n = n * 2', 'none'],
])('the result is the last statement’s: after %s, %s', (_, code, kind) => {
  expect(frameOf(code)?.result).toMatchObject({ kind })
})

// === What feeds `return` ===

test('a last line that is an expression is the returned node', () => {
  const frame = frameOf('prices.map item->\n    scaled = item * 2\n    scaled.round')!
  expect(frame.result).toEqual({ kind: 'node', id: frame.body[1]!.externalId })
  expect(frame.output).toBe(frame.body[1])
})

test('a last line that is the bare name of a line is no node: that line is what is returned', () => {
  const frame = frameOf(
    'prices.map item->\n    scaled = item * 2\n    rounded = scaled.round\n    scaled',
  )!
  expect(frame.body.map((node) => node.binding)).toEqual(['scaled', 'rounded'])
  const scaled = frame.body[0]!.outerAst
  assert(scaled instanceof Ast.Assignment)
  expect(frame.result).toMatchObject({ kind: 'name', name: 'scaled', binding: scaled.pattern.id })
  // The last node is the last line that is one.
  expect(frame.output).toBe(frame.body[1])
})

test('a returned name bound twice means the last line that binds it', () => {
  const frame = frameOf('prices.map item->\n    a = item * 2\n    a = item * 3\n    a')!
  const second = frame.body[1]!.outerAst
  assert(second instanceof Ast.Assignment)
  expect(frame.result).toMatchObject({ kind: 'name', binding: second.pattern.id })
})

test('a last line that is the bare name of a parameter: the parameter is what is returned', () => {
  const frame = frameOf('prices.fold 0 acc-> item->\n    total = acc + item\n    acc')!
  expect(frame.body.map((node) => node.binding)).toEqual(['total'])
  expect(frame.result).toMatchObject({ kind: 'name', binding: frame.inputs[0]!.source.id })
})

test('a returned name a line and a parameter both bind means the line', () => {
  const frame = frameOf('prices.map item->\n    item = 5\n    item')!
  const line = frame.body[0]!.outerAst
  assert(line instanceof Ast.Assignment)
  expect(frame.result).toMatchObject({ kind: 'name', binding: line.pattern.id })
})

test('a returned name two parameters bind means the later one', () => {
  const frame = frameOf('prices.fold 0 x-> x-> x')!
  expect(frame.body).toEqual([])
  expect(frame.result).toMatchObject({ kind: 'name', binding: frame.inputs[1]!.source.id })
})

test('a one-line lambda that is a parameter’s name has no node: the parameter is returned', () => {
  const frame = frameOf('prices.map item-> item')!
  expect(frame.body).toEqual([])
  expect(frame.isBlock).toBe(false)
  expect(frame.result).toMatchObject({ kind: 'name', binding: frame.inputs[0]!.source.id })
})

test.each([
  ['a value from outside the function', 'prices.map item->\n    scaled = item * 2\n    rate'],
  ['a one-line lambda naming an outside value', 'prices.map item-> rate'],
  ['a constructor', 'prices.map item->\n    scaled = item * 2\n    Nothing'],
  ['a name bound only below it', 'prices.map item-> other'],
])('a last line that names %s is a node like any expression', (_, code) => {
  const frame = frameOf(code)!
  expect(frame.result).toEqual({ kind: 'node', id: frame.body.at(-1)!.externalId })
})

test('a last line that is an assignment or a definition returns nothing', () => {
  expect(frameOf('prices.map item->\n    scaled = item * 2')!.result).toEqual({ kind: 'none' })
  expect(frameOf('prices.map item->\n    item + 1\n    scale n = n * 2')!.result).toEqual({
    kind: 'none',
  })
})

test.each([
  ['prices.map (~item)-> item * 2', '~item'],
  ['prices.map ((~item : Integer) -> item * 2)', '~item'],
  ['prices.map ((item : Integer) -> item * 2)', 'item'],
  ['prices.map item-> item * 2', 'item'],
])('the source of a parameter’s edges is the name it binds: `%s`', (code, pattern) => {
  const frame = frameOf(code)
  const input = frame?.inputs[0]
  assert(input != null)
  expect(input.pattern.code()).toBe(pattern)
  expect(input.source).toBeInstanceOf(Ast.Ident)
  expect(input.source.code()).toBe('item')
})

test.each(['prices.fold 0 (Just acc)-> item-> item', 'prices.fold 0 _-> item-> item'])(
  'a parameter that is no plain name is its own source: `%s`',
  (code) => {
    const input = frameOf(code)?.inputs[0]
    assert(input != null)
    expect(input.source).toBe(input.pattern)
  },
)

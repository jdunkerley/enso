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

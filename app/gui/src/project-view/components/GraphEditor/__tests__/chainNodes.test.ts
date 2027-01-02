import { chainSteps, splitChains } from '@/components/GraphEditor/chainNodes'
import { describe, expect, test } from 'vitest'

describe('chainSteps', () => {
  test.each([
    [
      "data . filter 'a' (..Equal 1) . filter 'b' (..Between 1 2)",
      ["filter 'a' (..Equal 1)", "filter 'b' (..Between 1 2)"],
    ],
    ["data.get 'tags' . at 1", ["get 'tags'", 'at 1']],
    ['data.to_table . transpose', ['to_table', 'transpose']],
    [
      "data.filter 'a' (..Equal (data.at 'b' . first))",
      ["filter 'a' (..Equal (data.at 'b' . first))"],
    ],
    [
      'data.sort [(..Name "a.b")] on_problems=..Ignore',
      ['sort [(..Name "a.b")] on_problems=..Ignore'],
    ],
  ])('%s', (code, steps) => {
    expect(chainSteps(code, 'data')).toEqual(steps)
  })

  test.each([
    'data',
    'Table.new [data]',
    'other.first . length',
    'data.count + 1',
    '(data.first).length + 2',
  ])('%s is no chain of calls on the source', (code) => {
    expect(chainSteps(code, 'data')).toBeUndefined()
  })
})

describe('splitChains', () => {
  const layout = (expressions: string[]) =>
    splitChains(expressions, 'data')?.map(({ expression, depth, column, end }) => [
      expression,
      depth,
      column,
      end,
    ])

  test('makes one component for each call, each reading the one before', () => {
    expect(layout(['data.first . second . third'])).toEqual([
      ['data.first', 0, 0, false],
      ['enso_chain_step_1.second', 1, 0, false],
      ['enso_chain_step_2.third', 2, 0, true],
    ])
  })

  test('leaves expressions of one call each as they are', () => {
    expect(splitChains(['data.at 0', 'data.at 1'], 'data')).toBeUndefined()
  })

  test('shares the calls that chains begin with alike', () => {
    expect(layout(["data.get 'tags' . at 0", "data.get 'tags' . at 1"])).toEqual([
      ["data.get 'tags'", 0, 0, false],
      ['enso_chain_step_1.at 0', 1, 0, true],
      ['enso_chain_step_1.at 1', 1, 1, true],
    ])
  })
})

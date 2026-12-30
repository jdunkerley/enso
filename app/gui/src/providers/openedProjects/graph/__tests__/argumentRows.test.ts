import {
  ARGUMENT_ROWS_KEY,
  inRows,
  savedCallOpen,
} from '$/providers/openedProjects/graph/argumentRows'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'

const base = {
  nodeOpen: true,
  frameOpen: false,
  parentInRows: true,
  saved: undefined,
  depth: 0,
  inOperatorChain: false,
}

test.each([
  ['the outermost call follows the node', base, true],
  ['a closed node has no rows', { ...base, nodeOpen: false }, false],
  ['a node with an open frame is on one line', { ...base, frameOpen: true }, false],
  ['a nested call is closed by default', { ...base, depth: 1 }, false],
  ['a nested call opened by the user', { ...base, depth: 1, saved: true }, true],
  [
    'but not while its parent is on one line',
    { ...base, depth: 2, saved: true, parentInRows: false },
    false,
  ],
  ['nor in an operator chain', { ...base, depth: 1, saved: true, inOperatorChain: true }, false],
])('%s', (_name, context, expected) => {
  expect(inRows(context)).toBe(expected)
})

test('a nested call is open only when saved so; anything malformed is closed', () => {
  const call = Ast.parseExpression('f x', Ast.MutableModule.Transient())!
  expect(savedCallOpen(call)).toBe(false)
  call.setWidgetMetadata(ARGUMENT_ROWS_KEY, { open: true })
  expect(savedCallOpen(call)).toBe(true)
  for (const malformed of [{ open: 'yes' }, 'open', 1, null, {}]) {
    call.setWidgetMetadata(ARGUMENT_ROWS_KEY, malformed)
    expect(savedCallOpen(call)).toBe(false)
  }
  call.setWidgetMetadata(ARGUMENT_ROWS_KEY, { open: true })
  call.deleteWidgetMetadata(ARGUMENT_ROWS_KEY)
  expect(savedCallOpen(call)).toBe(false)
  expect(call.widgetsMetadata().has(ARGUMENT_ROWS_KEY)).toBe(false)
})

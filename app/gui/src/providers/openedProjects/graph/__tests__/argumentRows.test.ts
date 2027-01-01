import {
  ARGUMENT_ROWS_KEY,
  assignLanes,
  holderOf,
  inRows,
  itemsDrawn,
  savedOpen,
} from '$/providers/openedProjects/graph/argumentRows'
import type { PortId } from '@/providers/portInfo'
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

test.each([
  ['a list of several items opens with what holds it', undefined, true, true],
  ['one that the user closed does not', false, true, false],
  ['a shorter one opens when the user says so', true, false, true],
  ['and is closed by default', undefined, false, false],
])('%s', (_name, saved, opensByDefault, expected) => {
  expect(inRows({ ...base, depth: 1, saved, opensByDefault })).toBe(expected)
  expect(inRows({ ...base, depth: 1, saved, opensByDefault, parentInRows: false })).toBe(false)
})

test('the saved choice of a nested call or list; anything malformed is none', () => {
  const call = Ast.parseExpression('f x', Ast.MutableModule.Transient())!
  expect(savedOpen(call)).toBeUndefined()
  call.setWidgetMetadata(ARGUMENT_ROWS_KEY, { open: true })
  expect(savedOpen(call)).toBe(true)
  for (const malformed of [{ open: 'yes' }, 'open', 1, null, {}]) {
    call.setWidgetMetadata(ARGUMENT_ROWS_KEY, malformed)
    expect(savedOpen(call)).toBeUndefined()
  }
  call.setWidgetMetadata(ARGUMENT_ROWS_KEY, { open: false })
  expect(savedOpen(call)).toBe(false)
})

test.each([
  ['an argument', 'f (g x) y', 'f (g x) y'],
  ['a named argument of a longer call', 'f 1 on=(g x) by=2', 'f 1 on=(g x) by=2'],
  ['an argument of a nested call', 'f 1 (h (g x) 2)', 'h (g x) 2'],
  ['an annotated argument', 'f (g x : Text) y', 'f (g x : Text) y'],
  ['an item of a list', 'f [g x]', '[g x]'],
  ['an item in parentheses', '[1, (g x)]', '[1, (g x)]'],
  ['an operand in an item', '[1 + (g x)]', undefined],
  ['an operand', 'f (1 + (g x))', undefined],
  ['the self of a method', '(g x).f y', undefined],
  ['a call held by nothing', 'g x', undefined],
])('the call or list that holds %s', (_name, code, holder) => {
  const root = Ast.parseExpression(code, Ast.MutableModule.Transient())!
  let call: Ast.Ast | undefined
  Ast.visitRecursive(root, (ast) => {
    if (ast.code() === 'g x' && ast instanceof Ast.App) call = ast
  })
  const id = holderOf(call!)
  expect(id && root.module.get(id).code()).toBe(holder)
})

const rowAt = (n: number) => ({
  id: `r${n}` as PortId,
  entryY: n * 28,
})

test('lanes: the highest row is nearest the node, and the fifth shares the fourth', () => {
  const lanes = assignLanes([5, 3, 1, 4, 2].map((n) => rowAt(n)))
  expect([1, 2, 3, 4, 5].map((n) => lanes.get(rowAt(n).id))).toEqual([0, 1, 2, 3, 3])
})

test('lanes: ports on one line share its lane, and a line not measured yet has none', () => {
  const lanes = assignLanes([rowAt(2), rowAt(1), rowAt(2), { ...rowAt(3), entryY: undefined }])
  expect([...lanes]).toEqual([
    [rowAt(1).id, 0],
    [rowAt(2).id, 1],
  ])
})

test.each([
  [0, 0],
  [2, 2],
  [3, 3],
  [4, 4],
  [5, 3],
  [1000, 3],
])('of %i items %i are drawn in the place of three: never all but one', (count, drawn) => {
  expect(itemsDrawn(count, 3)).toBe(drawn)
})

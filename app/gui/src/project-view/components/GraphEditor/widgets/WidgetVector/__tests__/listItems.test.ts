import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { insertItems, moveItem, removeItem } from '../listItems'

function edited(code: string, edit: (list: Ast.MutableVector) => void): string {
  const list = Ast.parseExpression(code)
  if (!(list instanceof Ast.MutableVector)) throw new Error(`Not a list: ${code}`)
  edit(list)
  return list.code()
}
const item = (code: string) => Ast.parseExpression(code)!

test.each([
  ['[1, 2, 3]', 1, '[1, 3]'],
  ['[1,, 2, 3]', 1, '[1,, 3]'],
  ['[1,, 2, 3]', 0, '[, 2, 3]'],
  ['[1, 2,]', 1, '[1,]'],
  ['[1, 2]', 2, '[1, 2]'],
])('%s without the item at %i', (code, index, expected) => {
  expect(edited(code, (list) => removeItem(list, index))).toBe(expected)
})

test.each([
  ['[1, 2, 3]', 0, 2, '[2, 3, 1]'],
  ['[1, 2, 3]', 2, 0, '[3, 1, 2]'],
  ['[1, 2, 3]', 0, 1, '[2, 1, 3]'],
  ['[1,, 2, 3]', 2, 0, '[3, 1,, 2]'],
  ['[1,, 2, 3]', 1, 2, '[1,, 3, 2]'],
  ['[1, 2, 3,]', 0, 2, '[2, 3, 1,]'],
])('%s with the item at %i moved to %i', (code, from, to, expected) => {
  expect(edited(code, (list) => moveItem(list, from, to))).toBe(expected)
})

test.each([
  ['[]', undefined, '[8, 9]'],
  ['[1, 2]', undefined, '[1, 2, 8, 9]'],
  ['[1, 2,]', undefined, '[1, 2, 8, 9,]'],
  ['[1,, 2]', 1, '[1,, 8, 9, 2]'],
  ['[1, 2]', 0, '[8, 9, 1, 2]'],
])('%s with two items inserted at %s', (code, index, expected) => {
  expect(edited(code, (list) => insertItems(list, [item('8'), item('9')], index))).toBe(expected)
})

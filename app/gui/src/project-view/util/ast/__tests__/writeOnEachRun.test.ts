import { Ast } from '@/util/ast'
import { writesOnEachRun } from '@/util/ast/writeOnEachRun'
import { expect, test } from 'vitest'

test.each([
  'table.write path write_operation=False',
  'file.delete write_operation=..False',
  'file.delete write_operation=(Boolean.False)',
  'Data.post url body write_operation=False . decode_as_json',
  '[1, 2].map x-> x.to_text.write path write_operation=False',
])('writes on each run: %s', (code) => {
  expect(writesOnEachRun(Ast.parseBlock(code))).toBe(true)
})

test.each([
  'table.write path',
  'table.write path write_operation=True',
  'file.delete write_operation=flag',
  // Positional: only the named argument is seen.
  'file.delete True False',
  'table.filter "write_operation=False"',
  'table.write path on_problems=False',
])('is not marked: %s', (code) => {
  expect(writesOnEachRun(Ast.parseBlock(code))).toBe(false)
})

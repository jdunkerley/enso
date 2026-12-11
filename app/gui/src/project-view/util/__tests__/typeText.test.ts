import { unqualifiedType } from '@/util/typeText'
import { expect, test } from 'vitest'

test('unqualifiedType shortens every qualified name', () => {
  expect(unqualifiedType('Standard.Base.Data.Text.Text | Standard.Base.System.File.File')).toBe(
    'Text | File',
  )
})

test('a labelled parameter of a function type keeps its label, its type shortened', () => {
  expect(
    unqualifiedType(
      '(index : Standard.Base.Data.Numbers.Integer) -> (item : Standard.Base.Any.Any) -> Standard.Base.Any.Any',
    ),
  ).toBe('(index : Integer) -> (item : Any) -> Any')
})

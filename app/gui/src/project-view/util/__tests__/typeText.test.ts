import { hasTopLevelArrow, unqualifiedType } from '@/util/typeText'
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

test('hasTopLevelArrow finds an arrow outside every bracket', () => {
  expect(hasTopLevelArrow('Text -> Integer')).toBe(true)
  expect(hasTopLevelArrow('Text & Any -> Integer')).toBe(true)
  expect(hasTopLevelArrow('(Text & Any) -> Integer')).toBe(true)
  expect(hasTopLevelArrow('(item : Standard.Base.Data.Text.Text) -> Integer')).toBe(true)
  expect(hasTopLevelArrow('Text | (Integer -> Text)')).toBe(false)
})

test('hasTopLevelArrow ignores an arrow nested in brackets', () => {
  expect(hasTopLevelArrow('Vector (Text -> Integer)')).toBe(false)
  expect(hasTopLevelArrow('Vector ((item : Text) -> Integer)')).toBe(false)
  expect(hasTopLevelArrow('((item : Text) -> Integer)')).toBe(false)
  expect(hasTopLevelArrow('Text | Integer')).toBe(false)
  expect(hasTopLevelArrow('Standard.Base.Data.Text.Text')).toBe(false)
})

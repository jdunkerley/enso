import {
  functionTypeParameters,
  hasTopLevelArrow,
  splitTopLevel,
  unqualifiedType,
  unwrapBrackets,
} from '@/util/typeText'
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

test('splitTopLevel splits at the operator outside every bracket, spaced or not', () => {
  expect(splitTopLevel('Text | Integer', '|')).toEqual(['Text', 'Integer'])
  expect(splitTopLevel('(Any -> Any)|Nothing', '|')).toEqual(['(Any -> Any)', 'Nothing'])
  expect(splitTopLevel('Vector (Text | Integer) & Any', '&')).toEqual([
    'Vector (Text | Integer)',
    'Any',
  ])
  expect(splitTopLevel('Text -> (Integer -> Text) -> Any', '->')).toEqual([
    'Text',
    '(Integer -> Text)',
    'Any',
  ])
  expect(splitTopLevel('Text', '|')).toEqual(['Text'])
})

test('every reader of a type agrees on what a bracket is', () => {
  // Square brackets nest like round ones, for the arrow and for the other operators.
  expect(hasTopLevelArrow('[Text -> Integer]')).toBe(false)
  expect(splitTopLevel('[Text -> Integer] | Nothing', '->')).toHaveLength(1)
  expect(splitTopLevel('[Text | Integer] | Nothing', '|')).toEqual(['[Text | Integer]', 'Nothing'])
})

test('unwrapBrackets removes only the brackets that enclose the whole type', () => {
  expect(unwrapBrackets(' ((item : Text) -> Integer) ')).toBe('(item : Text) -> Integer')
  expect(unwrapBrackets('(Text) -> (Integer)')).toBe('(Text) -> (Integer)')
  expect(unwrapBrackets('Text')).toBe('Text')
})

test('a label is told from a type name as the lexer tells them: by its first character, not its first UTF-16 unit', () => {
  // U+10400, a capital letter outside the basic plane: a type or constructor name, so no label.
  expect(functionTypeParameters('(\u{10400} : Any) -> Any')).toEqual([undefined])
  expect(functionTypeParameters('(\u{10400}tem : Any) -> Any')).toEqual([undefined])
  // U+10428, its small letter: a variable name.
  expect(functionTypeParameters('(\u{10428} : Any) -> Any')).toEqual(['\u{10428}'])
  expect(functionTypeParameters('(Élément : Any) -> Any')).toEqual([undefined])
})

test("only the standard library's Nothing makes a function optional, not a type of that name elsewhere", () => {
  expect(functionTypeParameters('(Any -> Any)|Nothing')).toEqual([undefined])
  expect(functionTypeParameters('(Any -> Any) | Standard.Base.Nothing.Nothing')).toEqual([
    undefined,
  ])
  // A user's own `Nothing` is another type: the argument takes its values too.
  expect(functionTypeParameters('(Any -> Any) | My.Library.Types.Nothing')).toBeUndefined()
  expect(functionTypeParameters('My.Library.Types.Nothing | (Any -> Any)')).toBeUndefined()
})

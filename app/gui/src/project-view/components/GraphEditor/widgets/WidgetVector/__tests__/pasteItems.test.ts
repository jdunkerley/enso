import type { WidgetConfiguration } from '$/providers/openedProjects/widgetRegistry/configuration'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { listContent, pastedItems, type ListContent } from '../pasteItems'

const items = (list: string): Ast.Expression[] => {
  const ast = Ast.parseExpression(list, Ast.MutableModule.Transient())
  return ast instanceof Ast.Vector ? [...ast.values()] : []
}
const paste = (text: string, holds: ListContent, list = '[]') => {
  const result = pastedItems(text, holds, items(list))
  return result.ok ? result.value : result.error.payload
}

test.each([
  ['a column of cells', 'id\nname\nregion', ["'id'", "'name'", "'region'"]],
  ['Windows line ends, and one at the end', 'id\r\nname\r\n', ["'id'", "'name'"]],
  ['a row of cells', 'id\tname', ["'id'", "'name'"]],
  ['a block of cells', 'a\tb\r\nc\td', ["'a'", "'b'", "'c'", "'d'"]],
  ['commas on a single line', 'id, name ,region\n', ["'id'", "'name'", "'region'"]],
  ['commas in lines are text', 'Smith, J\nDoe, A', ["'Smith, J'", "'Doe, A'"]],
  ['commas beside tabs too', 'a,b\tc', ["'a,b'", "'c'"]],
  ['blank entries, and spaces around', '\n  id \n\n , \n', ["'id'", "','"]],
  ['duplicates', 'a\na', ["'a'", "'a'"]],
  ['quotes and backslashes', `it's\nC:\\new`, ["'it\\'s'", "'C:\\\\new'"]],
  ['one value', 'only one', ["'only one'"]],
])('texts: %s', (_name, text, expected) => {
  expect(paste(text, 'text')).toEqual(expected)
})

test('an Enso vector is added as it is, whatever the list holds', () => {
  const vector = " [1, 'two', foo.bar baz, [3]]\n"
  for (const holds of ['text', 'number', 'unknown', 'other'] as const)
    expect(paste(vector, holds)).toEqual(['1', "'two'", 'foo.bar baz', '[3]'])
  // Also over several lines, as JSON is written, which Enso does not read as one.
  expect(paste('[\n  "a",\r\n  "b"\n]', 'text')).toEqual(['"a"', '"b"'])
  // What only looks like one is split as any text.
  expect(paste('[a, b', 'text')).toEqual(["'[a'", "'b'"])
  expect(paste('[a]\n[b]', 'text')).toEqual(["'[a]'", "'[b]'"])
})

test.each([
  ['1\n2.5\n-3', ['1', '2.5', '-3']],
  ['1, 2, 3', ['1', '2', '3']],
  ['1\ntwo', '“two” is not a number, and this list holds numbers.'],
  ['1.234,5', '“1.234,5” is not a number, and this list holds numbers.'],
])('numbers: %j', (text, expected) => {
  expect(paste(text.includes('.234') ? `${text}\n1` : text, 'number')).toEqual(expected)
})

test.each([
  ['numbers among numbers are numbers', '4\n5', '[1, -2.5]', ['4', '5']],
  ['and in an empty list', '4, 5', '[]', ['4', '5']],
  ['a connected item does not say', '4\n5', '[1, extra, _]', ['4', '5']],
  ['but not among texts', '4\n5', "['a']", ["'4'", "'5'"]],
  ['nor with one that is none', '4\nx', '[1]', ["'4'", "'x'"]],
  ['a code with a leading zero is no number', '007\n12', '[]', ["'007'", "'12'"]],
])('an unknown type: %s', (_name, text, list, expected) => {
  expect(paste(text, 'unknown', list)).toEqual(expected)
})

test('refused with a reason: any other list, and an empty clipboard', () => {
  expect(paste('2020-01-01', 'other')).toBe(
    'Only an Enso vector can be pasted into this list: it holds neither texts nor numbers.',
  )
  for (const text of ['', ' \n\t\r\n', '[]'])
    expect(paste(text, 'text')).toBe('There is nothing to paste: the clipboard has no values.')
})

const TEXT = 'Standard.Base.Data.Text.Text'
const INTEGER = 'Standard.Base.Data.Numbers.Integer'
const choice = (...values: string[]): WidgetConfiguration => ({
  kind: 'Single_Choice',
  values: values.map((value) => ({ value, parameters: [] })) as never,
})
const picker = (...values: string[]): WidgetConfiguration => ({
  kind: 'SomeOfFunctionCalls',
  possibleFunctions: new Map(values.map((value) => [value, undefined as never])),
})
const editor = (item_editor: WidgetConfiguration): WidgetConfiguration => ({
  kind: 'Vector_Editor',
  item_editor,
  item_default: '_',
})
const union = (...kinds: string[]) =>
  ({
    kind: 'Union',
    kinds: [
      ...kinds.map((kind) => ({ label: kind, config: { kind } })),
      { label: '', config: null },
    ],
  }) as never
test.each<[string, string | undefined, WidgetConfiguration | undefined, ListContent]>([
  ['texts', TEXT, undefined, 'text'],
  ['a union with text', `${TEXT} | ${INTEGER}`, undefined, 'text'],
  ['numbers', INTEGER, undefined, 'number'],
  ['a union of numbers', `${INTEGER} | Standard.Base.Data.Numbers.Float`, undefined, 'number'],
  ['nothing known', undefined, undefined, 'unknown'],
  ['anything', 'Standard.Base.Any.Any', undefined, 'unknown'],
  ['dates', 'Standard.Base.Data.Time.Date.Date', undefined, 'other'],
  ['picked column names, whatever the type', INTEGER, picker("'id'", "'name'"), 'text'],
  ['a picker still empty', undefined, picker(), 'text'],
  [
    'columns, patterns and types of columns',
    undefined,
    picker('regex', '(..By_Type ..Integer)', "'id'"),
    'text',
  ],
  ['columns that are not known yet', undefined, picker('regex', '(..By_Type ..Integer)'), 'text'],
  ['picked constructors', undefined, picker('..Digits', '..Letters'), 'other'],
  ['an editor of texts', undefined, editor({ kind: 'Text_Input' }), 'text'],
  ['an editor of column names', undefined, editor(choice("'id'")), 'text'],
  ['an editor of numbers', undefined, editor({ kind: 'Numeric_Input' } as never), 'number'],
  ['an editor of any value', undefined, editor(choice('""', '0', 'True')), 'unknown'],
  ['an editor of texts or patterns', undefined, editor(choice('""', '(regex "")')), 'text'],
  ['numbers or nothing', `${INTEGER} | Standard.Base.Nothing.Nothing`, undefined, 'number'],
  [
    'an editor of texts or numbers',
    undefined,
    editor(union('Text_Input', 'Numeric_Input')),
    'text',
  ],
  ['an editor of numbers or nothing', undefined, editor(union('Numeric_Input')), 'number'],
  ['aggregates', undefined, editor(choice('..Group_By')), 'other'],
  ['an editor that is still asked for', undefined, editor({ kind: 'Pending' }), 'other'],
])('a list of %s', (_name, elementType, config, expected) => {
  expect(listContent(elementType, config)).toBe(expected)
})

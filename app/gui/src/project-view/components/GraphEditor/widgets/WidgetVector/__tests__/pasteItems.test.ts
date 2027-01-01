import type { WidgetConfiguration } from '$/providers/openedProjects/widgetRegistry/configuration'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { listContent, MAX_PASTED_VALUES, pastedItems, type ListContent } from '../pasteItems'

const items = (list: string): Ast.Expression[] => {
  const ast = Ast.parseExpression(list, Ast.MutableModule.Transient())
  return ast instanceof Ast.Vector ? [...ast.values()] : []
}
/** The items added, or the reason there are none. */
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
  ['commas in the one cell of a table', 'Smith, J\t\r\n', ["'Smith, J'"]],
  ['the same with an empty cell before', '\tSmith, J', ["'Smith, J'"]],
  ['blank entries, and spaces around', '\n  id \n\n , \n', ["'id'", "','"]],
  ['duplicates', 'a\na', ["'a'", "'a'"]],
  ['quotes and backslashes', "it's\nC:\\new", ["'it\\'s'", "'C:\\\\new'"]],
  ['one value', 'only one', ["'only one'"]],
])('texts: %s', (_name, text, expected) => {
  expect(paste(text, 'text')).toEqual(expected)
})

test('an Enso vector is added as it is, whatever the list holds', () => {
  const vector = " [1, 'two', foo.bar baz, [3]]\n"
  for (const holds of ['text', 'number', 'unknown', 'other'] as const)
    expect(paste(vector, holds)).toEqual(['1', "'two'", 'foo.bar baz', '[3]'])
  expect(paste("[1,\r\n  'a,\\' ]',\n]", 'text')).toEqual(['1', "'a,\\' ]'"])
  // Enso's `"…"` has no escapes: this is no JSON.
  expect(paste('["C:\\qwe", x]', 'text')).toEqual(['"C:\\qwe"', 'x'])
})

test.each([
  ['texts', '["a", "b"]', ["'a'", "'b'"]],
  ['over several lines', '[\n  "a",\r\n  "b"\n]', ["'a'", "'b'"]],
  ['escapes', '["C:\\\\new", "two\\nlines", "\\u00e9"]', ["'C:\\\\new'", "'two\\nlines'", "'é'"]],
  ["a backslash is JSON's, not Enso's", '["C:\\temp"]', ["'C:\\temp'"]],
  ['quotes and commas', '["say \\"hi\\"", "it\'s, x"]', ['\'say "hi"\'', "'it\\'s, x'"]],
  ['the other values', '[null, true, false, -2.5]', ['Nothing', 'True', 'False', '-2.5']],
  [
    'long and short numbers',
    '[12345678901234567890, 1e3, 1.5e-3]',
    ['12345678901234567890', '1000', '0.0015'],
  ],
  ['arrays in it', '[[1, "a"], []]', ["[1, 'a']", '[]']],
  ['a quote and a bracket in a text', '["a\\" ]","b"]', ["'a\" ]'", "'b'"]],
  ['the same the other way round', '["[a\\"", "]"]', ["'[a\"'", "']'"]],
  [
    'an exponent is written out, digit by digit',
    '[1e23, -12.50E+3, 1.25e1, 5e-7, 0.00012e2, 0e9, 123456789012345678.5e1]',
    [
      '100000000000000000000000',
      '-12500',
      '12.5',
      '0.0000005',
      '0.012',
      '0',
      '1234567890123456785',
    ],
  ],
])('a JSON array gives its values: %s', (_name, text, expected) => {
  expect(paste(text, 'text')).toEqual(expected)
})

test.each([
  ['an item is missing', '[1,,2]'],
  ['at the start too', '[, 1]'],
  ['in a list in it', '[1, [2,,3]]'],
  ['a comment is in the way', '[1, # one\n2]'],
  ['a text with a line end in it', "['a\nb']"],
  ['a text that is not closed', "['a]"],
  ['an item that needs lines of its own', '[case x of\n    1 -> 2\n    _ -> 3, 4]'],
  ['the same on one line', '[case x of 1 -> 2]'],
])('a list that is not one that can be added is refused: %s', (_name, text) => {
  for (const holds of ['text', 'unknown', 'other'] as const)
    expect(paste(text, holds)).toBe('This is not a list that can be read, so nothing was pasted.')
})

test.each(['1e401', '-1e999999999', '1e-401', '1e-999999999'])(
  'a number too large or too small to write out is refused: %s',
  (number) => {
    expect(paste(`[1, ${number}]`, 'number')).toMatch(/^This JSON array cannot be pasted/)
  },
)

test('objects have no place in a list', () => {
  expect(paste('[{"a": 1}]', 'text')).toMatch(/^This JSON array cannot be pasted/)
})

test('what only has brackets in it is split as any text', () => {
  expect(paste('[a, b', 'text')).toEqual(["'[a'", "'b'"])
  expect(paste('[a]\n[b]', 'text')).toEqual(["'[a]'", "'[b]'"])
  expect(paste('[a] + [b]', 'text')).toEqual(["'[a] + [b]'"])
})

test.each([
  ['1\n2.5\n-3', ['1', '2.5', '-3']],
  ['1, 2, 3', ['1', '2', '3']],
  ['1,2,3', ['1', '2', '3']],
  ['1,234,5', ['1', '234', '5']],
  ['1 ,234', ['1', '234']],
  ['1, 25', ['1', '25']],
  ['1\ntwo', '“two” is not a number, and this list holds numbers.'],
  ['1,25\t\r\n', '“1,25” is not a number, and this list holds numbers.'],
])('numbers: %j', (text, expected) => {
  expect(paste(text, 'number')).toEqual(expected)
})

test.each([
  ['1,234', 'two'],
  ['1,25', 'two'],
  ['-1,25', 'two'],
  ['1.234,5', 'two'],
  ['1,234.5', 'two'],
  [' 1,234\n', 'two'],
  ['1,234,567', 'several'],
  ['-1,234,567.89', 'several'],
  ['1,234, 5,678', 'two'],
  ['1, 5,678', 'two'],
  ['12, 1,234,567', 'several'],
])('one number or more is not guessed: %j', (text, count) => {
  for (const holds of ['number', 'unknown'] as const)
    expect(paste(text, holds)).toContain(`could be one number or ${count}`)
})

test.each([
  ['numbers among numbers are numbers', '4\n5', '[1, -2.5]', ['4', '5']],
  ['and in an empty list', '4, 5', '[]', ['4', '5']],
  ['a connected item does not say', '4\n5', '[1, extra, _]', ['4', '5']],
  ['but a value does that is no number', '4\n5', '[1, Nothing]', ["'4'", "'5'"]],
  ['nor among texts', '4\n5', "['a']", ["'4'", "'5'"]],
  ['nor with one that is none', '4\nx', '[1]', ["'4'", "'x'"]],
  ['a code with a leading zero is no number', '007\n12', '[]', ["'007'", "'12'"]],
])('an unknown type: %s', (_name, text, list, expected) => {
  expect(paste(text, 'unknown', list)).toEqual(expected)
})

test('refused with a reason: any other list, an empty clipboard, and too much', () => {
  expect(paste('2020-01-01', 'other')).toBe(
    'Only an Enso vector can be pasted into this list: it holds neither texts nor numbers.',
  )
  for (const text of ['', ' \n\t\r\n', '[]', ','])
    expect(paste(text, 'text')).toBe('There is nothing to paste: the clipboard has no values.')
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `v${i}`).join('\n')
  expect(paste(lines(MAX_PASTED_VALUES), 'text')).toHaveLength(MAX_PASTED_VALUES)
  expect(paste(lines(MAX_PASTED_VALUES + 1), 'text')).toBe(
    '10001 values are too many to paste into a list: the most is 10000.',
  )
  expect(paste('x'.repeat(5_000_001), 'text')).toContain('too long')
})

const TEXT = 'Standard.Base.Data.Text.Text'
const INTEGER = 'Standard.Base.Data.Numbers.Integer'
const NOTHING = 'Standard.Base.Nothing.Nothing'
const VECTOR = 'Standard.Base.Data.Vector.Vector'
const choice = (...values: string[]): WidgetConfiguration => ({
  kind: 'Single_Choice',
  values: values.map((value) => ({ value, label: null, parameters: [] })),
})
const picker = (...values: string[]): WidgetConfiguration => ({
  kind: 'SomeOfFunctionCalls',
  possibleFunctions: new Map(
    values.map((value) => [value, { kind: 'FunctionCall', parameters: new Map() }]),
  ),
})
const editor = (itemEditor: WidgetConfiguration): WidgetConfiguration => ({
  kind: 'Vector_Editor',
  ['item_editor']: itemEditor,
  ['item_default']: '_',
})
const NUMBER_INPUT: WidgetConfiguration = { kind: 'Numeric_Input' }
const TEXT_INPUT: WidgetConfiguration = { kind: 'Text_Input' }
const union = (...configs: (WidgetConfiguration | null)[]): WidgetConfiguration => ({
  kind: 'Union',
  kinds: configs.map((config) => ({ label: '', config })),
})
test.each<[string, string | undefined, WidgetConfiguration | undefined, ListContent]>([
  ['texts', `${VECTOR} ${TEXT}`, undefined, 'text'],
  ['texts, or one text', `${TEXT} | ${VECTOR} ${TEXT}`, undefined, 'text'],
  ['a union with text', `${VECTOR} (${TEXT} | ${INTEGER})`, undefined, 'text'],
  ['numbers', `${VECTOR} ${INTEGER}`, undefined, 'number'],
  [
    'a union of numbers',
    `${VECTOR} (${INTEGER} | Standard.Base.Data.Numbers.Float)`,
    undefined,
    'number',
  ],
  ['numbers or nothing', `${VECTOR} (${INTEGER} | ${NOTHING})`, undefined, 'number'],
  ['nothing known', undefined, undefined, 'unknown'],
  ['a type that says nothing', VECTOR, undefined, 'unknown'],
  ['anything', `${VECTOR} Standard.Base.Any.Any`, undefined, 'unknown'],
  ['dates', `${VECTOR} Standard.Base.Data.Time.Date.Date`, undefined, 'other'],
  ['lists', `${VECTOR} (${VECTOR} ${TEXT})`, undefined, 'other'],
  ['lists of anything', `${VECTOR} ${VECTOR}`, undefined, 'other'],
  ['picked column names, whatever the type', `${VECTOR} ${INTEGER}`, picker("'id'"), 'text'],
  ['a picker still empty', undefined, picker(), 'text'],
  [
    'columns, patterns and types of columns',
    undefined,
    picker('regex', '(..By_Type ..Integer)', "'id'"),
    'text',
  ],
  ['columns that are not known yet', undefined, picker('regex', '(..By_Type ..Integer)'), 'text'],
  ['picked constructors', undefined, picker('..Digits', '..Letters'), 'other'],
  ['an editor of texts', undefined, editor(TEXT_INPUT), 'text'],
  ['an editor of column names', undefined, editor(choice("'id'")), 'text'],
  ['an editor of numbers', undefined, editor(NUMBER_INPUT), 'number'],
  ['an editor of chosen numbers', undefined, editor(choice('1', '2')), 'number'],
  ['an editor of any value', undefined, editor(choice('""', '0', 'True')), 'unknown'],
  ['an editor of texts or patterns', undefined, editor(choice('""', '(regex "")')), 'text'],
  ['an editor of texts or numbers', undefined, editor(union(TEXT_INPUT, NUMBER_INPUT)), 'text'],
  ['an editor of numbers or nothing', undefined, editor(union(NUMBER_INPUT, null)), 'number'],
  ['aggregates', undefined, editor(choice('..Group_By')), 'other'],
  ['an editor that is still asked for', undefined, editor({ kind: 'Pending' }), 'other'],
])('a list of %s', (_name, type, config, expected) => {
  expect(listContent(type, config)).toBe(expected)
})

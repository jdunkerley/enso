/* eslint-disable camelcase */
import type {
  UnionKind,
  WidgetConfiguration,
} from '$/providers/openedProjects/widgetRegistry/configuration'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'
import { kindDefaultCode, kindSwitchCode, matchKind } from '../kindMatch'

const text = { label: 'Text', config: { kind: 'Text_Input' } } satisfies UnionKind
const integer = { label: 'Integer', config: { kind: 'Numeric_Input' } } satisfies UnionKind
const nothing = { label: 'Nothing', config: null } satisfies UnionKind
const date = { label: 'Date', config: { kind: 'Date_Input' } } satisfies UnionKind
const regex = { label: 'Regex', config: { kind: 'Regex_Input' } } satisfies UnionKind
const secret = { label: 'Enso_Secret', config: { kind: 'Secret_Browse' } } satisfies UnionKind
const file = { label: 'File', config: { kind: 'File_Browse', file_types: [] } } satisfies UnionKind
const kase = {
  label: 'Case',
  config: {
    kind: 'Single_Choice',
    values: [
      { value: '..Upper', label: 'Upper', parameters: [] },
      { value: '..Lower', label: 'Lower', parameters: [] },
    ],
  },
} satisfies UnionKind
const bool = { label: 'Boolean', config: { kind: 'Boolean_Input' } } satisfies UnionKind
const time = { label: 'Time', config: { kind: 'Time_Input' } } satisfies UnionKind
const dateTime = { label: 'Date_Time', config: { kind: 'Date_Time_Input' } } satisfies UnionKind
const vector = {
  label: 'Vector',
  config: { kind: 'Vector_Editor', item_editor: { kind: 'Text_Input' }, item_default: "''" },
} satisfies UnionKind
const multi = {
  label: 'Multi',
  config: {
    kind: 'Multiple_Choice',
    values: [{ value: '..Upper', label: 'Upper', parameters: [] }],
  },
} satisfies UnionKind
const folder = { label: 'Folder', config: { kind: 'Folder_Browse' } } satisfies UnionKind
const equals = {
  label: 'Filter',
  config: {
    kind: 'Single_Choice',
    values: [
      { value: '..Equals that=1', label: 'Equals', parameters: [] },
      { value: '(..Plain)', label: 'Plain', parameters: [] },
      { value: '..Foo', label: 'Foo', parameters: [] },
    ],
  },
} satisfies UnionKind
const parse = (code: string) => Ast.parseExpression(code)!

test.each([
  ["'hello'", [text, integer, nothing], 0],
  ['42', [text, integer, nothing], 1],
  ['-3', [text, integer, nothing], 1],
  ['Nothing', [text, integer, nothing], 2],
  ['Date.new 2020 1 15', [date, nothing], 0],
  ['Date.today', [date, nothing], 0],
  ['..Lower', [kase, nothing], 0],
  ["'data.csv'", [file, nothing], 0],
  // Text | Regex
  ["'a.*c'", [text, regex], 0],
  ["regex 'a.*c'", [text, regex], 1],
  ['regex "a.*c"', [text, regex], 1],
  ["Regex.compile 'a.*c'", [text, regex], 1],
  ["'a.*c'", [regex, text], 1], // Regex | Text (Text.find): a text literal is still Text
  // Text | Enso_Secret
  ["'my password'", [text, secret], 0],
  ["Enso_Secret.get 'db-password'", [text, secret], 1],
  ["'db-password'", [secret, nothing], undefined], // a bare text is no secret
  ['False', [bool, nothing], 0],
  ['Boolean.True', [bool, nothing], 0],
  ['Time_Of_Day.now', [time, nothing], 0],
  ['Time_Of_Day.new 10 30', [time, nothing], 0],
  ['Date_Time.now', [dateTime, nothing], 0],
  ['[]', [vector, nothing], 0],
  ['[1, 2]', [vector, nothing], 0],
  ['..Equals that=5', [equals, nothing], 0],
  ['..Plain', [equals, nothing], 0],
  ['..Foo x', [equals, nothing], undefined], // an option without arguments is not an application
  ['x', [text, integer, nothing], undefined],
  ['foo 1', [text, integer, nothing], undefined],
] as const)('matchKind(%s)', (code, kinds, expected) => {
  expect(matchKind(kinds, parse(code))).toBe(expected)
})

const vectorOf = (label: string, item: WidgetConfiguration) =>
  ({
    label,
    config: { kind: 'Vector_Editor', item_editor: item, item_default: "''" },
  }) satisfies UnionKind
const vectorText = vectorOf('Vector Text', { kind: 'Text_Input' })
const vectorInteger = vectorOf('Vector Integer', { kind: 'Numeric_Input' })
const vectorTextOrInteger = vectorOf('Vector (Text | Integer)', {
  kind: 'Union',
  kinds: [text, integer],
})

test.each([
  ['[]', [vectorText, vectorInteger], 0], // an empty vector is the first
  ['[]', [vectorInteger, vectorText], 0],
  ["['a', 'b']", [vectorText, vectorInteger], 0],
  ['[1, (2)]', [vectorText, vectorInteger], 1],
  ['[1]', [vectorInteger, vectorText], 0],
  ["['a', 1]", [vectorText, vectorInteger], 0], // mixed: no kind takes every item, so the first
  ['[x]', [vectorInteger, vectorText], 0],
  ["['a', 1]", [vectorInteger, vectorTextOrInteger], 1], // a union item widget takes either
  ['[1]', [vectorTextOrInteger, vectorInteger], 0],
] as const)('two Vector_Editor kinds: matchKind(%s)', (code, kinds, expected) => {
  expect(matchKind(kinds as never, parse(code))).toBe(expected)
})

const option = (value: string) =>
  ({
    label: 'Choice',
    config: { kind: 'Single_Choice', values: [{ value, label: value, parameters: [] }] },
  }) satisfies UnionKind

test.each([
  ['(a) + (b)', '(a) + (b)', 0], // not mangled into `a) + (b`
  ['(a) + (b)', '((a) + (b))', 0],
  ['((a) + (b))', '(a) + (b)', 0],
  ['(..Plain)', '..Plain', 0],
  ["('(x')", "'(x'", 0], // a parenthesis inside a text literal is not counted
  ['(a)', '(a) + (b)', undefined],
  ['(a) + (b)', 'a', undefined],
] as const)('the option %s matches the code %s: %s', (value, code, expected) => {
  expect(matchKind([option(value)], parse(code))).toBe(expected)
})

test('an unset argument is the first kind', () => {
  expect(matchKind([integer, nothing], undefined)).toBe(0)
})

test.each([
  [null, 'Nothing'],
  [{ kind: 'Text_Input' }, "''"],
  [{ kind: 'Numeric_Input' }, '0'],
  [{ kind: 'Numeric_Input', minimum: 1 }, '1'],
  [{ kind: 'Numeric_Input', minimum: 3 }, '3'],
  [{ kind: 'Numeric_Input', minimum: -5 }, '0'],
  [{ kind: 'Numeric_Input', minimum: 0 }, '0'],
  [{ kind: 'Boolean_Input' }, 'False'],
  [{ kind: 'Date_Input' }, 'Date.today'],
  [{ kind: 'Time_Input' }, 'Time_Of_Day.now'],
  [{ kind: 'Date_Time_Input' }, 'Date_Time.now'],
  [{ kind: 'Regex_Input' }, "regex '.*'"],
  [kase.config, '..Upper'],
  [{ kind: 'Vector_Editor', item_editor: { kind: 'Text_Input' }, item_default: "''" }, '[]'],
  [{ kind: 'File_Browse', file_types: [] }, "''"],
  [{ kind: 'Secret_Browse' }, "Enso_Secret.get ''"],
  [{ kind: 'Any_To_Target' }, undefined],
] as const)('kindDefaultCode(%o)', (config, expected) => {
  expect(kindDefaultCode(config as never)).toBe(expected)
})

test("every kind's default value reads back as that kind", () => {
  const kinds = [
    text,
    regex,
    integer,
    bool,
    date,
    time,
    dateTime,
    kase,
    multi,
    vector,
    file,
    folder,
    secret,
    nothing,
  ]
  kinds.forEach((kind) => {
    const code = kindDefaultCode(kind.config)!
    // Kinds sharing a code shape are never in one union: a text literal is Text before File or
    // Folder (and File before Folder), and a vector literal is Multiple_Choice before Vector_Editor.
    const shadowed =
      kind === file ? [text]
      : kind === folder ? [text, file]
      : kind === vector ? [multi]
      : []
    const others = kinds.filter((k) => !shadowed.includes(k as never))
    expect(matchKind(others, parse(code))).toBe(others.indexOf(kind))
  })
})

test.each([
  // Text → a list of texts wraps the value.
  [text.config, vectorText.config, "'x'", "['x']"],
  [text.config, vectorText.config, "('x')", "['x']"],
  [text.config, vectorTextOrInteger.config, "'x'", "['x']"],
  // A list whose items do not take a text starts empty.
  [text.config, vectorInteger.config, "'x'", '[]'],
  // A list → Text keeps a single text literal, and is otherwise lossy.
  [vectorText.config, text.config, "['a']", "'a'"],
  [vectorText.config, text.config, "[('a')]", "'a'"],
  [vectorText.config, text.config, "['a', 'b']", "''"],
  [vectorText.config, text.config, '[]', "''"],
  [vectorTextOrInteger.config, text.config, '[1]', "''"],
  // Other switches write the kind's default.
  [text.config, integer.config, "'x'", '0'],
  [integer.config, vectorInteger.config, '1', '[]'],
  [vectorText.config, nothing.config, "['a']", 'Nothing'],
  [vectorText.config, vectorInteger.config, "['a']", '[]'],
] as const)('kindSwitchCode(%o → %o, %s) is %s', (from, to, code, expected) => {
  expect(kindSwitchCode(from as never, to as never, parse(code))).toBe(expected)
})

test('an unset value switches to the default', () => {
  expect(kindSwitchCode(text.config, vectorText.config, undefined)).toBe('[]')
  expect(kindSwitchCode(undefined, vectorText.config, parse("'x'"))).toBe('[]')
})

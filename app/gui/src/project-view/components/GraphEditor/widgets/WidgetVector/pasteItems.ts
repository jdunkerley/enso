/** @file What values pasted into a list become. */
import {
  flattenChoice,
  type WidgetConfiguration,
} from '$/providers/openedProjects/widgetRegistry/configuration'
import { unionMembers } from '$/providers/openedProjects/widgetRegistry/unionKinds'
import {
  VECTOR_TYPE,
  vectorElementType,
} from '@/components/GraphEditor/widgets/WidgetVector/elementType'
import { Ast } from '@/util/ast'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import { escapeTextLiteral } from 'ydoc-shared/ast/text'

/** The most values taken at once: each is an expression of the program, and a part of the node. */
export const MAX_PASTED_VALUES = 10_000
/** Not even looked at when longer. */
const MAX_PASTED_LENGTH = 5_000_000

// === What a list holds ===

/** What a list holds, as far as it matters to a value that is pasted. */
export type ListContent = 'text' | 'number' | 'unknown' | 'other'

const TEXT_TYPE = 'Standard.Base.Data.Text.Text'
const NUMBER_TYPE = /^Standard\.Base\.Data\.Numbers\.(Number|Integer|Float)$/
const NOTHING_TYPE = 'Standard.Base.Nothing.Nothing'
const ANY_TYPE = 'Standard.Base.Any.Any'

/**
 * What a list holds, from its declared type and the widget configuration its argument is annotated
 * with, which counts more: the names of columns are texts whatever the type says.
 */
export function listContent(
  listType: string | undefined,
  config: WidgetConfiguration | undefined,
): ListContent {
  if (config?.kind === 'SomeOfFunctionCalls')
    return contentOfPicker([...config.possibleFunctions.keys()])
  if (config?.kind === 'Vector_Editor') return contentOfEditor(config.item_editor)
  const lists = unionMembers(listType ?? '').filter(
    (type) => type === VECTOR_TYPE || type.startsWith(`${VECTOR_TYPE} `),
  )
  return lists.length > 0 ? contentOfAny(lists.map(contentOfListType)) : 'unknown'
}

/** What a value may be that is one of several kinds: a text, where that is one of them. */
function contentOfAny(kinds: ListContent[]): ListContent {
  if (kinds.includes('text')) return 'text'
  if (kinds.includes('unknown')) return 'unknown'
  return kinds.length > 0 && kinds.every((kind) => kind === 'number') ? 'number' : 'other'
}

function contentOfListType(type: string): ListContent {
  if (type === VECTOR_TYPE) return 'unknown'
  const element = vectorElementType(type)
  // A list of lists, or of something else that takes a type of its own.
  if (element == null) return 'other'
  const kinds = unionMembers(element).filter((type) => type !== NOTHING_TYPE)
  return contentOfAny(
    kinds.map((type) =>
      type === TEXT_TYPE ? 'text'
      : NUMBER_TYPE.test(type) ? 'number'
        // A type variable (`Vector a`) says nothing.
      : type === ANY_TYPE || /^[a-z]\w*$/.test(type) ? 'unknown'
      : 'other',
    ),
  )
}

function contentOfEditor(editor: WidgetConfiguration): ListContent {
  switch (editor.kind) {
    case 'Text_Input':
    case 'File_Browse':
    case 'Folder_Browse':
      return 'text'
    case 'Numeric_Input':
      return 'number'
    case 'Single_Choice':
      return contentOfChoices(editor.values.flatMap(flattenChoice).map(({ value }) => value))
    case 'Union':
      return contentOfAny(
        editor.kinds.flatMap(({ config }) => (config ? [contentOfEditor(config)] : [])),
      )
    default:
      return 'other'
  }
}

/** The choices of a column picker (`Column_Names` in `columnPickers.ts`) that are no column. */
const COLUMN_FLAG = /^(regex$|\(\.\.By_Type )/

/** What a picker of several values picks: names, also of columns that are not known yet. */
function contentOfPicker(values: string[]): ListContent {
  return values.every((value) => COLUMN_FLAG.test(value)) ? 'text' : contentOfChoices(values)
}

/** What can be chosen says what an item can be; with texts and numbers among it, either. */
function contentOfChoices(values: string[]): ListContent {
  const choices = values.map((value) => Ast.parseExpression(value))
  const texts = choices.some((choice) => choice instanceof Ast.TextLiteral)
  const numbers = values.some(isNumber)
  return (
    texts && numbers ? 'unknown'
    : texts ? 'text'
    : numbers ? 'number'
    : 'other'
  )
}

// === What the values become ===

/**
 * The code of the items that `text` adds to a list that holds `content`, now `items`; or why it adds
 * none. A JSON array and an Enso vector give their items as they are. Any other text is split into
 * lines and tabs, or at commas when it is a single line without tabs.
 */
export function pastedItems(
  text: string,
  content: ListContent,
  items: readonly Ast.Ast[],
): Result<string[], string> {
  if (text.length > MAX_PASTED_LENGTH) return Err('The text on the clipboard is too long to paste.')
  const written = itemsOfList(text.trim())
  if (written && !written.ok) return written
  const values = written ? written.value : split(text)
  if (values.length === 0) return Err('There is nothing to paste: the clipboard has no values.')
  if (values.length > MAX_PASTED_VALUES)
    return Err(
      `${values.length} values are too many to paste into a list: the most is ${MAX_PASTED_VALUES}.`,
    )
  if (written) return Ok(values)
  switch (content) {
    case 'other':
      return Err(
        'Only an Enso vector can be pasted into this list: it holds neither texts nor numbers.',
      )
    case 'number': {
      const unclear = numberWithCommas(text)
      if (unclear != null) return refuseNumberWithCommas(unclear)
      const other = values.find((value) => !isNumber(value))
      if (other == null) return Ok(values)
      return Err(`“${shorten(other)}” is not a number, and this list holds numbers.`)
    }
    case 'unknown':
      if (values.every(isNumber) && items.every(isNumberOrConnection)) {
        const unclear = numberWithCommas(text)
        return unclear != null ? refuseNumberWithCommas(unclear) : Ok(values)
      }
  }
  return Ok(values.map(textCode))
}

function split(text: string): string[] {
  const lines = text.split(/[\r\n]+/).filter((line) => line.trim() !== '')
  // Tabs make a table of it, one at the end of a line too, which is an empty cell.
  const separator = text.includes('\t') ? '\t' : ','
  const values =
    separator === ',' && lines.length > 1 ? lines : lines.flatMap((line) => line.split(separator))
  return values.map((value) => value.trim()).filter((value) => value !== '')
}

const textCode = (value: string) => `'${escapeTextLiteral(value)}'`

/** A number as a person writes it. With a leading zero it is a code, whose zero must not be lost. */
function isNumber(value: string): boolean {
  return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)
}

/**
 * What in a line of numbers may be one number, to who separates the thousands or the decimals with a
 * comma: two groups of digits, or groups of three. (Where a blank is beside a comma, it separates.)
 */
function numberWithCommas(text: string): string | undefined {
  if (text.includes('\t') || /[\r\n]/.test(text.trim())) return undefined
  return text
    .trim()
    .split(/\s+,\s*|,\s+/)
    .find((part) => /^-?[\d.]+,[\d.]+$/.test(part) || /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(part))
}
function refuseNumberWithCommas(number: string) {
  const count = number.split(',').length === 2 ? 'two' : 'several'
  return Err(
    `“${shorten(number)}” could be one number or ${count}. Put a space after each comma, or each number on a line of its own.`,
  )
}

/** What a connected value is does not show in the code. `Nothing` is no connection, but a value. */
function isNumberOrConnection(item: Ast.Ast): boolean {
  if (item instanceof Ast.Wildcard) return true
  return item instanceof Ast.Ident ? /^[a-z_]/.test(item.code()) : isNumber(item.code())
}

const LONGEST_SHOWN = 30
function shorten(value: string): string {
  return value.length > LONGEST_SHOWN ? `${value.slice(0, LONGEST_SHOWN)}…` : value
}

// === Lists that are written as such ===

/**
 * The items of a JSON array if the text is one, else of an Enso vector; `undefined` if it is not in
 * brackets. What is both is read as JSON: `["C:\temp"]` has a tab in it then, and not a backslash as in
 * Enso. So JSON comes first: where a text of it ends is not for the rules of Enso to say.
 */
function itemsOfList(code: string): Result<string[], string> | undefined {
  const json = code.startsWith('[') ? parseJson(code) : undefined
  if (Array.isArray(json)) {
    const items = json.map(jsonCode)
    return items.every((item) => item != null) ?
        Ok(items)
      : Err(
          'This JSON array cannot be pasted: it holds an object, or a number that cannot be written out.',
        )
  }
  if (!isInBrackets(code)) return undefined
  return itemsOfVector(code) ?? Err('This is not a list that can be read, so nothing was pasted.')
}

function parseJson(code: string): unknown {
  try {
    // The number as it is written: a long one would be rounded.
    const keepNumbers = (_key: string, value: unknown, context?: { source?: string }) =>
      typeof value === 'number' ? new JsonNumber(context?.source ?? String(value)) : value
    return JSON.parse(code, keepNumbers as (key: string, value: unknown) => unknown)
  } catch {
    return undefined
  }
}

class JsonNumber {
  constructor(readonly source: string) {}
}

/** The Enso code of a JSON value; `undefined` for one that has none. */
function jsonCode(value: unknown): string | undefined {
  if (value === null) return 'Nothing'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') return textCode(value)
  if (value instanceof JsonNumber)
    return isNumber(value.source) ? value.source : writtenOut(value.source)
  if (!Array.isArray(value)) return undefined
  const items = value.map(jsonCode)
  return items.every((item) => item != null) ? `[${items.join(', ')}]` : undefined
}

/** More than any floating point number has: what is larger is no number that anyone works with. */
const MAX_EXPONENT = 400

/**
 * A number with an exponent, without it: Enso has none. The digits are those that are written, which a
 * JavaScript number may not hold. `undefined` when that would be too long.
 */
function writtenOut(source: string): string | undefined {
  const [, sign, whole, decimals = '', exponent] =
    /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(source) ?? []
  if (whole == null || Math.abs(Number(exponent)) > MAX_EXPONENT) return undefined
  const point = whole.length + Number(exponent)
  // At least one digit before the point, and as many as it is moved by.
  const digits = '0'.repeat(Math.max(1 - point, 0)) + (whole + decimals).padEnd(point, '0')
  const end = Math.max(point, 1)
  const fraction = digits.slice(end).replace(/0+$/, '')
  return `${sign}${digits.slice(0, end).replace(/^0+(?=\d)/, '')}${fraction && `.${fraction}`}`
}

function itemsOfVector(code: string): Result<string[], string> | undefined {
  const line = onOneLine(code)
  const ast = line != null ? Ast.parseExpression(line) : undefined
  if (!(ast instanceof Ast.Vector)) return undefined
  let isValid = true
  Ast.visitRecursive(ast, (inner) => {
    if (inner instanceof Ast.Invalid || (inner instanceof Ast.Vector && hasGap(inner)))
      isValid = false
  })
  const items = Array.from(ast.values(), (item) => item.code())
  // An item may need lines of its own (`case … of`), which the list has no place for.
  if (!isValid || items.some((item) => /[\r\n]/.test(item))) return undefined
  return Ok(items)
}

/** Whether an item is missing: a comma after the last is only that. */
function hasGap(list: Ast.Vector): boolean {
  return [...list.enumerate()].some(([slot, item]) => !item && slot < list.length - 1)
}

/** Walk over the characters of `code` that are in no text literal. `'…'` has escapes, `"…"` none. */
function* outsideTexts(code: string): Generator<{ index: number; char: string; inText: boolean }> {
  let quote: string | undefined
  for (let index = 0; index < code.length; index++) {
    const char = code[index]!
    yield { index, char, inText: quote != null }
    if (quote === undefined) quote = char === "'" || char === '"' ? char : undefined
    else if (char === '\\' && quote === "'") index++
    else if (char === quote) quote = undefined
  }
}

/** Whether the bracket at the start is closed by the one at the end: `[a] [b]` is no list. */
function isInBrackets(code: string): boolean {
  if (!code.startsWith('[') || !code.endsWith(']')) return false
  let depth = 0
  for (const { index, char, inText } of outsideTexts(code)) {
    if (inText) continue
    if (char === '[') depth++
    else if (char === ']') depth--
    if (depth === 0) return index === code.length - 1
  }
  // It ends in a text that is not closed.
  return true
}

/** The parser reads a list on one line only. `undefined` when a text in it has a line end. */
function onOneLine(code: string): string | undefined {
  let line = ''
  let end = 0
  for (const { index, char, inText } of outsideTexts(code)) {
    if (!/[\r\n]/.test(char)) continue
    if (inText) return undefined
    line += code.slice(end, index) + ' '
    end = index + 1
  }
  return line + code.slice(end)
}

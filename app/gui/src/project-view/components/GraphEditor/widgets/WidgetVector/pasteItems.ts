/** @file What values pasted into a list become. */
import {
  flattenChoice,
  type WidgetConfiguration,
} from '$/providers/openedProjects/widgetRegistry/configuration'
import { unionMembers } from '$/providers/openedProjects/widgetRegistry/unionKinds'
import { Ast } from '@/util/ast'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import { escapeTextLiteral } from 'ydoc-shared/ast/text'

/** What a list holds, as far as it matters to a value that is pasted. */
export type ListContent = 'text' | 'number' | 'unknown' | 'other'

const TEXT_TYPE = 'Standard.Base.Data.Text.Text'
const NUMBER_TYPE = /^Standard\.Base\.Data\.Numbers\.(Number|Integer|Float)$/
const NOTHING_TYPE = 'Standard.Base.Nothing.Nothing'
const ANY_TYPE = 'Standard.Base.Any.Any'

/**
 * What a list holds, from the type of its items (`vectorElementType`) and the widget configuration
 * the list's argument is annotated with, which counts more: the names of columns are texts whatever
 * the type says.
 */
export function listContent(
  elementType: string | undefined,
  config: WidgetConfiguration | undefined,
): ListContent {
  if (config?.kind === 'SomeOfFunctionCalls')
    return contentOfPicker([...config.possibleFunctions.keys()])
  if (config?.kind === 'Vector_Editor') return contentOfEditor(config.item_editor)
  if (elementType == null || elementType === ANY_TYPE) return 'unknown'
  const types = unionMembers(elementType).filter((type) => type !== NOTHING_TYPE)
  if (types.includes(TEXT_TYPE)) return 'text'
  return types.length > 0 && types.every((type) => NUMBER_TYPE.test(type)) ? 'number' : 'other'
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
    case 'Union': {
      const kinds = editor.kinds.flatMap(({ config }) => (config ? contentOfEditor(config) : []))
      if (kinds.includes('text')) return 'text'
      return kinds.length > 0 && kinds.every((kind) => kind === 'number') ? 'number' : 'other'
    }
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

/** A choice of a text among others makes texts of the items, unless numbers can be chosen as well. */
function contentOfChoices(values: string[]): ListContent {
  const choices = values.map((value) => Ast.parseExpression(value))
  const numbers = choices.some((choice) => choice instanceof Ast.NumericLiteral)
  if (choices.some((choice) => choice instanceof Ast.TextLiteral))
    return numbers ? 'unknown' : 'text'
  return 'other'
}

/**
 * The code of the items that `text` adds to a list that holds `content`, now `items`; or why it adds
 * none. An Enso vector gives its items as they are. Any other text is split into lines and tabs, or
 * at commas when it is a single line without tabs.
 */
export function pastedItems(
  text: string,
  content: ListContent,
  items: readonly Ast.Ast[],
): Result<string[], string> {
  const vector = itemsOfVector(text)
  const values = vector ?? split(text)
  if (values.length === 0) return Err('There is nothing to paste: the clipboard has no values.')
  if (vector) return Ok(vector)
  switch (content) {
    case 'other':
      return Err(
        'Only an Enso vector can be pasted into this list: it holds neither texts nor numbers.',
      )
    case 'number': {
      const other = values.find((value) => !isNumber(value))
      if (other == null) return Ok(values)
      return Err(`“${shorten(other)}” is not a number, and this list holds numbers.`)
    }
    case 'unknown':
      if (values.every(isNumber) && items.every(isNumberOrName)) return Ok(values)
  }
  return Ok(values.map((value) => `'${escapeTextLiteral(value)}'`))
}

function itemsOfVector(text: string): string[] | undefined {
  const code = text.trim()
  if (!code.startsWith('[') || !code.endsWith(']')) return undefined
  // One over several lines, as JSON is written, is not one to the parser.
  const ast = Ast.parseExpression(code.replace(/\s*[\r\n]\s*/g, ' '))
  if (!(ast instanceof Ast.Vector)) return undefined
  let isValid = true
  Ast.visitRecursive(ast, (inner) => {
    if (inner instanceof Ast.Invalid) isValid = false
  })
  return isValid ? Array.from(ast.values(), (item) => item.code()) : undefined
}

function split(text: string): string[] {
  const trimmed = text.trim()
  const separator = /[\r\n\t]/.test(trimmed) ? /[\r\n\t]/ : ','
  return trimmed
    .split(separator)
    .map((value) => value.trim())
    .filter((value) => value !== '')
}

/** A number as a person writes it. With a leading zero it is a code, whose zero must not be lost. */
function isNumber(value: string): boolean {
  return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)
}

/** A name is a connected value: what it is does not show in the code. */
function isNumberOrName(item: Ast.Ast): boolean {
  return item instanceof Ast.Ident || item instanceof Ast.Wildcard || isNumber(item.code())
}

const LONGEST_SHOWN = 30
function shorten(value: string): string {
  return value.length > LONGEST_SHOWN ? `${value.slice(0, LONGEST_SHOWN)}…` : value
}

/**
 * @file What an example says it gives: the "Returns …" line after its code with the value indented
 * under it, or a "Prints …" or "Writes …" line. Read by the example check (`examples.ts`) and the
 * style gate (`style.ts`).
 */

export type Stated =
  /** `Returns a Date`, or `Returns a Date, such as` for a value that differs from run to run. */
  | { kind: 'value'; type: string; varies: boolean; value: string[] }
  /** `Returns an error`, then its message or its type's name. */
  | { kind: 'error'; value: string[] }
  /** `Prints …` or `Writes …`: there is nothing to return. */
  | { kind: 'action'; line: string }

const RETURNS = /^Returns (?:(Nothing)|(?:a|an) (\w+)(, such as)?)$/
const ACTION = /^(Prints|Writes) /

/**
 * A value with its texts written as code writes them, in double quotes: a single-quoted one keeps
 * its quotes only where it needs its escapes (`'a\nb'`). So either spelling states the same value.
 */
export function doubleQuoted(value: string): string {
  return value.replace(/'((?:[^'\\]|\\.)*)'/g, (literal, body: string) => {
    const escapes = body.match(/\\./g) ?? []
    if (escapes.some((escape) => !['\\\\', "\\'", '\\"'].includes(escape))) return literal
    const text = body.replace(/\\(.)/g, '$1')
    return /["\n\r\t]/.test(text) ? literal : `"${text}"`
  })
}

/** A result written as a comment, which a pasted example would carry with it. */
const RESULT_COMMENT = /#\s*(?:→|=>)/

/** What is wrong with how an example states its result; an `excused` one need not state any. */
export function resultViolation(
  code: string,
  result: Stated | undefined,
  excused: boolean,
): string | undefined {
  if (RESULT_COMMENT.test(code))
    return 'states its result in a comment of the code, not in a "Returns …" line after it'
  if (!result && !excused)
    return 'states no result: put a "Returns …", "Prints …" or "Writes …" line after its code'
}

/** Without the blank lines around them and the indentation they share. */
function dedented(lines: string[]): string[] {
  const filled = lines.filter((line) => line.trim())
  const common = Math.min(...filled.map((line) => line.search(/\S/)))
  const text = lines.map((line) => line.slice(common).trimEnd()).join('\n')
  return text.trim() ? text.replace(/^\n+|\n+$/g, '').split('\n') : []
}

/** What follows the `n`th fenced block of a section (1-based), if it states a result. */
export function statedResult(section: string, n: number): Stated | undefined {
  const lines = section.replaceAll('\r', '').split('\n')
  let fences = 0
  let i = 0
  for (; i < lines.length && fences < 2 * n; i++) if (lines[i]!.trim().startsWith('```')) fences++
  while (i < lines.length && !lines[i]!.trim()) i++
  const first = lines[i]
  if (first == null) return
  const text = first.trim()
  if (ACTION.test(text)) return { kind: 'action', line: text }
  const returns = RETURNS.exec(text)
  if (!returns) return
  const indent = first.search(/\S/)
  const block: string[] = []
  for (i++; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trim() && line.search(/\S/) < indent + 4) break
    block.push(line)
  }
  const value = dedented(block)
  const [, nothing, type, suchAs] = returns
  if (type === 'error') return { kind: 'error', value }
  return { kind: 'value', type: nothing ?? type!, varies: suchAs != null, value }
}

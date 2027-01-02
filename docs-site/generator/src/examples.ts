/**
 * @file The example check: every example of a function, public or private, of every library is
 * compiled on a built engine, and the self-contained ones are run and compared with what they state. This
 * module is the pure part: it takes the examples apart, writes the Enso project that holds them and
 * reads that project's output; `checkExamples.ts` runs the engine.
 */
import { parse } from 'yaml'
import type { ExampleException, SideEffect } from './exampleExceptions'
import { Ast, splitSections } from './gui'
import { isFunctionPage, type Page, type SiteModel } from './model'
import { doubleQuoted, resultViolation, statedResult, type Stated } from './results'
import { fencedCode } from './style'

/** The libraries whose types an example of any library can name: those of a new project. */
const CORE_LIBRARIES: readonly string[] = ['Standard.Base', 'Standard.Table', 'Standard.Database']

/** An `import` line. The parser reads one as an import only at the top of a module. */
const IMPORT = /^(from|import|polyglot)\s/

export interface ExampleParts {
  /** The `import` lines, which belong at the top of a module. */
  imports: string[]
  /** Types and extension methods the example defines, which belong there too. */
  definitions: string[]
  /** The body of the example's method. */
  body: string[]
  /** The name that holds the example's value, if it has one. */
  value: string | undefined
}

export interface Example extends ExampleParts {
  /** What the exceptions list and `--only` name it by: `<module>.<page title> <n>`. */
  id: string
  library: string
  /** 1-based, as the style check counts them. */
  n: number
  code: string
  /** What follows the code says it gives. */
  result: Stated | undefined
}

/** The code without the indentation all its lines share. */
function dedent(code: string): string[] {
  const lines = code.replaceAll('\r', '').split('\n')
  const indents = lines.filter((line) => line.trim()).map((line) => line.search(/\S/))
  const common = indents.length ? Math.min(...indents) : 0
  return lines.map((line) => (line.trim() ? line.slice(common) : ''))
}

/** The lines of each top-level statement: one that starts a line, and what is indented under it. */
function statementChunks(lines: string[]): string[][] {
  const chunks: string[][] = []
  for (const line of lines) {
    const startsStatement = line !== '' && !/^[\s#]/.test(line)
    if (startsStatement) chunks.push([line])
    else if (chunks.length) chunks.at(-1)!.push(line)
    else if (line.trim() && !line.trim().startsWith('#')) chunks.push([line])
  }
  return chunks
}

/**
 * Takes an example apart, statement by statement, with the IDE's parser: what goes to the top of a
 * module, what is the body of a method and which name holds its value.
 */
export function splitExample(code: string): ExampleParts {
  const parts: ExampleParts = {
    imports: [],
    definitions: [],
    body: [],
    value: undefined,
  }
  let bare = 0
  for (const chunk of statementChunks(dedent(code))) {
    const lines = [...chunk]
    while (lines.at(-1)?.trim() === '') lines.pop()
    const text = lines.join('\n')
    const [statement] = text ? [...Ast.parseBlock(text).statements()] : []
    if (IMPORT.test(text)) parts.imports.push(text.trim())
    else if (statement && /^(type|foreign)\s|^@/.test(text)) parts.definitions.push(...lines, '')
    else if (statement instanceof Ast.FunctionDef) {
      // `Number.from (that : X) = …` is an extension method; `f a = …` a local function; and
      // `x =` followed by an indented block, which has no arguments, a value like any other.
      if (/^[A-Z]\w*(\.\w+)+\s/.test(text)) {
        parts.definitions.push(...lines, '')
        parts.value = undefined
      } else {
        parts.body.push(...lines)
        parts.value = statement.argumentDefinitions.length ? undefined : statement.name.code()
      }
    } else if (statement instanceof Ast.Assignment) {
      parts.body.push(...lines)
      parts.value = statement.pattern.code()
    } else if (statement) {
      const name = `docs_value_${++bare}`
      const oneLine = lines.filter((line) => line.trim() && !line.trim().startsWith('#')).length < 2
      if (oneLine) parts.body.push(`${name} = ${lines[0]}`, ...lines.slice(1))
      else parts.body.push(`${name} =`, ...lines.map((line) => '    ' + line))
      parts.value = name
    }
  }
  return parts
}

/** The examples of a function's page. */
function pageExamples(page: Page): Example[] {
  const { sections } = splitSections(page.doc.documentation)
  const section = sections.find((s) => s.heading === 'Examples')?.text ?? ''
  return fencedCode(section).map((code, i) => ({
    id: `${page.module}.${page.title} ${i + 1}`,
    library: page.library,
    n: i + 1,
    code,
    result: statedResult(section, i + 1),
    ...splitExample(code),
  }))
}

/**
 * The examples of the private functions of a source file, which no catalogue carries: those of a doc
 * comment marked `private: true`, or of a private module. Named `<module>.<name> (private) <n>`.
 */
export function privateExamples(library: string, module: string, source: string): Example[] {
  const lines = source.replaceAll('\r', '').split('\n')
  const indentOf = (line: string) => line.length - line.trimStart().length
  const privateModule =
    lines.find((line) => line.trim() && !line.startsWith('#'))?.trim() === 'private'
  const counts = new Map<string, number>()
  const examples: Example[] = []
  for (let i = 0; i < lines.length;) {
    const first = lines[i++]!
    if (!first.trimStart().startsWith('##')) continue
    const block: string[] = []
    while (i < lines.length && (!lines[i]!.trim() || indentOf(lines[i]!) > indentOf(first)))
      block.push(lines[i++]!)
    if (!privateModule && !block.some((line) => line.trim() === 'private: true')) continue
    const declaration = lines.slice(i).find((line) => line.trim() && !/^\s*@/.test(line))
    const name = /^\s*(?:type\s+|private\s+)?(\S+)/.exec(declaration ?? '')?.[1] ?? 'module'
    // the `## Examples` section of the comment
    let inExamples = false
    let inCode = false
    const section: string[] = []
    for (const line of block) {
      if (line.trim().startsWith('```')) inCode = !inCode
      // a `##` line inside the code is a comment of that code, not a heading
      if (!inCode && /^## [A-Z]/.test(line.trim())) inExamples = line.trim() === '## Examples'
      else if (inExamples) section.push(line)
    }
    const text = section.join('\n')
    let code: string[] | undefined
    let i_ = 0
    for (const line of section) {
      if (line.trim().startsWith('```')) {
        if (code) {
          const n = (counts.get(name) ?? 0) + 1
          counts.set(name, n)
          const written = code.join('\n')
          examples.push({
            id: `${module}.${name} (private) ${n}`,
            library,
            n,
            code: written,
            result: statedResult(text, ++i_),
            ...splitExample(written),
          })
        }
        code = code ? undefined : []
      } else if (code) code.push(line)
    }
  }
  return examples
}

/** Every example of a public function, of every library that has a catalogue. */
export function libraryExamples(model: SiteModel): Example[] {
  return model.pages.flatMap((page) => (isFunctionPage(page) ? pageExamples(page) : []))
}

/**
 * How the examples say they reach outside the process. Such an example is compiled and not run, and
 * has to be in the exceptions list.
 */
const SIDE_EFFECTS: Record<SideEffect, RegExp> = {
  network:
    /\bData\.(fetch|fetch_many|post|download)\b|\.fetch\b|\bHTTP\.(new|fetch)\b|(?<!Request)\.post\b|\.send\b|\bExamples\.(get_geo|get_response|geo_data|xls|csv_2500)|\bsigned_post\b/,
  files:
    /\.write\b|\bwrite_|\bData\.write\b|(?<!Request)\.delete\b|\bdelete_|\bmove_to\b|\bcopy_to\b|\bcreate_directory\b|\bwith_output_stream\b/,
  process:
    /\breadln\b|\b(Runtime|System)\.exit\b|\bsleep\b|\bProcess\.(run|new_builder)\b|\badd_to_class_path\b/,
  database:
    /\b(Database|Generic_JDBC_Connection)\.connect\b(?! \(?(DuckDB|SQLite)\.In_Memory\b)|\bEnso_(Secret|User|File)\b/,
}

/**
 * A line without its comment. A `#` inside a text starts none; a `'` after a name is part of the
 * name and opens no text.
 */
function withoutComment(line: string): string {
  let quote: string | undefined
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!
    if (quote) {
      // only a single-quoted text has escapes
      if (char === '\\' && quote === "'") i++
      else if (char === quote) quote = undefined
    } else if (char === '#') return line.slice(0, i)
    else if (char === '"' || (char === "'" && !/\w/.test(line[i - 1] ?? ''))) quote = char
  }
  return line
}

/** The side effects an example's code shows. */
export function sideEffects(example: Example): SideEffect[] {
  const code = [...example.definitions, ...example.body].map(withoutComment).join('\n')
  return (Object.keys(SIDE_EFFECTS) as SideEffect[]).filter((kind) => SIDE_EFFECTS[kind].test(code))
}

/** The markers around each example's output; `<i>` is the example's index in the project. */
export const START_MARKER = '@@docs-example'
export const VALUE_MARKER = '@@docs-value'
export const PANIC_MARKER = '@@docs-panic'
export const END_MARKER = '@@docs-example-end'

/**
 * The helpers of the generated `Main.enso`. A value is printed in the forms a stated result may take,
 * one per line: its `to_text`, its `to_display_text` and its `pretty`; a `Text` in double quotes,
 * as an example would write it; a dataflow error as `Error: ` and its payload's `to_display_text`, and its
 * payload's type; a table or a column as its names and rows. The type's name comes first.
 */
const PRELUDE = `
docs_check_row cells = cells.map (x-> x.to_display_text) . to_vector . join '\\t'

# the rows shown of a column, and the first one beyond them that a comparison would fail on
docs_check_column values =
    values.take 100 + (values.drop (..First 100) . filter (x-> x != True) . take 1)

docs_check_table names rows =
    lines = [docs_check_row names] + (rows.map docs_check_row).to_vector
    ["TABLE " + (lines.join '\\n')]

docs_check_forms value =
    # the type's name first
    if value.is_error then ["error", "Error: " + value.catch.to_display_text, (Meta.type_of value.catch).to_text] else
        case value of
            # first: a table or column with one value is a Text value too
            _ : Table -> ["Table"] + (docs_check_table value.column_names (value.rows.take 100 . map .to_vector))
            _ : Column -> ["Column"] + (docs_check_table [value.name] (docs_check_column value.to_vector . map x-> [x]))
            _ : Text -> ["Text", '"' + value + '"', value, value.pretty]
            # pretty is how the value is written: ['a'], where to_text gives [a]
            _ -> [(Meta.type_of value).to_text, value.to_text, value.to_display_text, value.pretty]

docs_check_value value =
    IO.println "${VALUE_MARKER}"
    (docs_check_forms value).each form->
        IO.println (form.replace '\\\\' '\\\\\\\\' . replace '\\n' '\\\\n' . replace '\\r' '')

docs_check_run index run_example =
    IO.println "${START_MARKER} "+index.to_text
    Panic.catch Any (run_example (value-> docs_check_value value)) caught->
        IO.println "${PANIC_MARKER} "+(caught.payload.to_display_text.replace '\\n' ' ')
    IO.println "${END_MARKER}"
`

export interface GeneratedProject {
  /** The text of each file under `src/`, by its name. */
  files: Map<string, string>
}

/** The names of the example's module. */
const moduleName = (index: number) => `Docs_Example_${index}`

/** The names the example's own `import` lines bind. */
function importedNames(imports: readonly string[]): Set<string> {
  return new Set(
    imports.flatMap((line) => {
      const names = /^from\s.*?\simport\s+(.*)$/.exec(line)?.[1]
      if (names) return names.split(',').map((name) => name.trim())
      const module = /^import\s+(\S+)(?:\s+as\s+(\w+))?/.exec(line)
      return module ? [module[2] ?? module[1]!.slice(module[1]!.lastIndexOf('.') + 1)] : []
    }),
  )
}

/**
 * The imports pasting an example into the graph adds: of each public type its code names, does not
 * define and does not import itself. `publicTypes` is the import line for each name.
 */
function pastedImports(example: Example, publicTypes: ReadonlyMap<string, string>): string[] {
  const code = [...example.definitions, ...example.body]
    .map((line) => withoutComment(line).replace(/'[^']*'|"[^"]*"/g, ''))
    .join('\n')
  const defined = new Set([...code.matchAll(/^type (\w+)/gm)].map((match) => match[1]!))
  const imported = importedNames(example.imports)
  const named = new Set([...code.matchAll(/(?<![.\w])([A-Z]\w*)/g)].map((match) => match[1]!))
  return [...named].flatMap((name) => {
    const line = publicTypes.get(name)
    return line && !defined.has(name) && !imported.has(name) ? [line] : []
  })
}

/** The `public-types` of a library's `package.yaml`: what its `Main.enso` exports by name. */
export function declaredPublicTypes(packageYaml: string): string[] {
  const config = parse(packageYaml) as { 'public-types'?: string[] }
  return config['public-types'] ?? []
}

/** The names `export project.….Name` lines of a library's `Main.enso` give to `import all`. */
export function exportedNames(mainSource: string): Set<string> {
  return new Set(
    [...mainSource.matchAll(/^export\s+project\.(?:\w+\.)*(\w+)\s*$/gm)].map((match) => match[1]!),
  )
}

/**
 * The import pasting adds for each type an example of `library` can name: those of a new project's
 * libraries and of its own where only one module has the name, and the rest of what its
 * `package.yaml` declares, which the IDE knows before the library is imported. A name in `imported`
 * is in the module already, so pasting adds nothing for it.
 */
export function publicTypeNames(
  model: SiteModel,
  library: string,
  declared: readonly string[] = [],
  imported: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const libraries = [...CORE_LIBRARIES, library]
  const paths = new Map<string, string[]>()
  for (const [path, page] of model.types) {
    if (!libraries.includes(page.library)) continue
    const name = path.slice(path.lastIndexOf('.') + 1)
    paths.set(name, [...(paths.get(name) ?? []), path])
  }
  const lines = new Map([
    ...declared.map((name) => [name, `from ${library} import ${name}`] as const),
    ...[...paths].flatMap(([name, [path, ...others]]) =>
      others.length ? [] : [[name, `import ${path}`] as const],
    ),
  ])
  for (const name of imported) lines.delete(name)
  return lines
}

const indent = (line: string) => (line ? '    ' + line : '')

/** The module that holds one example, in a method `run_example` that reports its values. */
export function exampleModule(
  example: Example,
  publicTypes: ReadonlyMap<string, string> = new Map(),
): string {
  // A new project imports these; only an example that needs one gets it here.
  const usesTable = example.library === 'Standard.Table' || /\b(Table|Column)\b/.test(example.code)
  const usesDatabase =
    example.library === 'Standard.Database' ||
    /\bDB_(Table|Column)\b|\bDatabase\./.test(example.code)
  return [
    'from Standard.Base import all',
    ...(usesTable ? ['from Standard.Table import all'] : []),
    ...(usesDatabase ? ['from Standard.Database import all'] : []),
    ...new Set([...pastedImports(example, publicTypes), ...example.imports]),
    '',
    ...example.definitions,
    'run_example docs_report =',
    ...[...example.body, `docs_report ${example.value ?? 'Nothing'}`].map(indent),
    '',
  ].join('\n')
}

/**
 * A project that compiles every one of `examples` and runs those whose index is in `run`, printing
 * what each gives between markers.
 */
export function generateProject(
  examples: ReadonlyMap<number, Example>,
  run: readonly number[],
  publicTypes: (library: string) => ReadonlyMap<string, string> = () => new Map(),
): GeneratedProject {
  const files = new Map<string, string>()
  const main = [
    'from Standard.Base import all',
    'from Standard.Table import all',
    ...[...examples.keys()].map((i) => `import project.${moduleName(i)}`),
    ...PRELUDE.split('\n'),
    'main =',
  ]
  for (const [i, example] of examples)
    files.set(`${moduleName(i)}.enso`, exampleModule(example, publicTypes(example.library)))
  for (const i of run) main.push(`    docs_check_run ${i} ${moduleName(i)}.run_example`)
  if (!run.length) main.push('    Nothing')
  files.set('Main.enso', main.join('\n') + '\n')
  return { files }
}

/** What one example printed: the forms of each of its values, or the panic that ended it. */
export interface Printed {
  values: string[][]
  panic?: string
  /** Whether it got to its end: one that did not took the whole run with it. */
  ended: boolean
}

/** What each example printed (by index), from the project's standard output. */
export function parseOutput(stdout: string): Map<number, Printed> {
  const results = new Map<number, Printed>()
  let current: Printed | undefined
  for (const line of stdout.split(/\r?\n/)) {
    const start =
      line.startsWith(START_MARKER + ' ') ? Number(line.slice(START_MARKER.length)) : NaN
    if (!Number.isNaN(start)) {
      current = { values: [], ended: false }
      results.set(start, current)
    } else if (line === END_MARKER && current) {
      current.ended = true
      current = undefined
    } else if (line === VALUE_MARKER) current?.values.push([])
    else if (line.startsWith(PANIC_MARKER + ' ') && current)
      current.panic = line.slice(PANIC_MARKER.length + 1)
    else
      current?.values
        .at(-1)
        ?.push(line.replace(/\\(\\|n)/g, (_, escaped: string) => (escaped === 'n' ? '\n' : '\\')))
  }
  return results
}

/**
 * Why a run that reports nothing wrong is still not to be believed, if it is not: the engine
 * stopped with an error, there is nothing left to run, and no example ended the run.
 */
export function unexplainedFailure(
  status: number | null,
  run: ReadonlyMap<number, Printed>,
  left: readonly number[],
): string | undefined {
  if (status === 0 || left.length || [...run.values()].some((result) => !result.ended)) return
  const how = status == null ? 'a signal' : `status ${status}`
  return `The engine stopped with ${how}, and no example explains it`
}

/** The first compile error of each example (by index) that has one. */
export function compileErrors(output: string): Map<number, string> {
  const errors = new Map<number, string>()
  for (const match of output.matchAll(/Docs_Example_(\d+)\.enso:\[?\d+[^\n]*?error: (.*)/g)) {
    const index = Number(match[1])
    if (!errors.has(index)) errors.set(index, (match[2] ?? '').trim())
  }
  return errors
}

/** A number in one form, however it was written (`1.5E2`, `150.0`, `Decimal.new "150"`). */
function asNumber(text: string): string | undefined {
  const written = /^Decimal\.new\s+["']?([^"']*)["']?$/.exec(text)?.[1] ?? text
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(written.replaceAll('_', ''))
  if (!match) return undefined
  const [, sign, whole, fraction = '', exponent = '0'] = match
  let digits = (whole + fraction).replace(/^0+/, '')
  let power = Number(exponent) - fraction.length
  const trailing = digits.length - digits.replace(/0+$/, '').length
  digits = digits.slice(0, digits.length - trailing)
  power += trailing
  return digits ? `${sign}${digits}e${power}` : '0'
}

/** Whether a value that prints as `forms` is the one stated as `expected`. */
function gives(forms: readonly string[], expected: string): boolean {
  const number = asNumber(expected)
  // either spelling of a text, also of one inside a vector or an atom
  const written = doubleQuoted(expected)
  // 'a "quoted" text' states a text, which prints in double quotes.
  const quoted = /^'(.*)'$/s.exec(expected)?.[1]
  return forms.some(
    (form) =>
      doubleQuoted(form) === written ||
      (number != null && asNumber(form) === number) ||
      (quoted != null && form === `"${quoted}"`),
  )
}

/** A table's cell, as a result table and a printed value can both be read. */
function cell(text: string): string {
  const plain = text.replace(/^_(.*)_$/, '$1').replace(/^(["'])(.*)\1$/, '$2')
  return /^(true|false)$/i.test(plain) ? plain.toLowerCase() : (asNumber(plain) ?? plain)
}

export type Outcome =
  { kind: 'match' } | { kind: 'differs'; message: string } | { kind: 'failed'; message: string }

/** Whether a printed value is the stated one: a table's rows, or any way of writing the value. */
function givesValue(forms: readonly string[], value: readonly string[]): boolean {
  if (!value[0]?.startsWith('|')) return gives(forms, value.join('\n'))
  const printed = forms[0]?.startsWith('TABLE ') ? forms[0].slice(6) : undefined
  if (printed == null) return gives(forms, value.join('\n'))
  const rows = value
    .map((line) =>
      line
        .replace(/^\||\|$/g, '')
        // a `|` in a cell is written `\|`
        .split(/(?<!\\)\|/)
        .map((text) => text.replaceAll('\\|', '|').trim()),
    )
    .filter((row) => !row.every((text) => /^:?-+:?$/.test(text)))
  const same = (table: string[][]) => JSON.stringify(table.map((row) => row.map(cell)))
  return same(printed.split('\n').map((row) => row.split('\t'))) === same(rows)
}

/** Whether an error with this message, and maybe this type, is the stated one. */
function statesError(value: readonly string[], message: string, type?: string): boolean {
  const stated = value.join('\n')
  return !stated || stated === message || stated === type
}

/** What is wrong between the "Returns" line and the value, if anything. */
function unlikeStated(stated: Stated, type: string, forms: readonly string[]): string | undefined {
  if (stated.kind === 'action') return
  const shown = JSON.stringify(forms[0])
  if (stated.kind === 'error') {
    if (type !== 'error') return `states an error, gives a ${type}: ${shown}`
    return statesError(stated.value, forms[0]!.replace(/^Error: /, ''), forms[1]) ? undefined : (
        `states the error ${JSON.stringify(stated.value.join('\n'))}, gives ${shown}`
      )
  }
  if (type !== stated.type) return `states a ${stated.type}, gives a ${type}: ${shown}`
  if (stated.varies || !stated.value.length || givesValue(forms, stated.value)) return
  return `states ${JSON.stringify(stated.value.join('\n'))}, gives ${shown}`
}

/** What came of an example that ran. */
export function compare(example: Example, printed: Printed | undefined): Outcome {
  const code = [...example.definitions, ...example.body]
  if (!code.some((line) => line.trim() && !line.trim().startsWith('#')))
    return { kind: 'failed', message: 'it has no code' }
  if (!printed) return { kind: 'failed', message: 'it did not run' }
  const stated = example.result
  if (printed.panic != null)
    return stated?.kind === 'error' && statesError(stated.value, printed.panic) ?
        { kind: 'match' }
      : { kind: 'failed', message: printed.panic }
  if (!printed.ended) return { kind: 'failed', message: 'it ended the whole run' }
  const [type = '', ...forms] = printed.values[0] ?? []
  // An error value nothing states is a failure, as a panic is.
  if (type === 'error' && stated?.kind !== 'error') return { kind: 'failed', message: forms[0]! }
  const unlike = stated && unlikeStated(stated, type, forms)
  return unlike ? { kind: 'differs', message: unlike } : { kind: 'match' }
}

export interface Finding {
  id: string
  message: string
}

/** What the run of one example came to, and whether it was run at all. */
export interface Result {
  example: Example
  /** Absent for an example that was compiled and not run. */
  outcome: Outcome | undefined
}

/**
 * What is wrong: an example that fails or differs without an entry that says so, and an entry that
 * names no example, says nothing or is no longer needed.
 */
export function findings(
  results: readonly Result[],
  exceptions: readonly ExampleException[],
  wholeSet = true,
): Finding[] {
  const found: Finding[] = []
  const entries = new Map<string, ExampleException>()
  for (const entry of exceptions) {
    const report = (message: string) => found.push({ id: entry.example, message })
    if (entries.has(entry.example)) report('is in the exceptions list twice')
    entries.set(entry.example, entry)
    const kinds = [entry.notRun, entry.fails, entry.differs].filter((kind) => kind != null)
    if (kinds.length !== 1) report('its entry needs exactly one of notRun, fails and differs')
    if (!entry.reason.trim()) report('its entry gives no reason')
  }
  for (const { example, outcome } of results) {
    const entry = entries.get(example.id)
    entries.delete(example.id)
    const report = (message: string) => found.push({ id: example.id, message })
    const effects = sideEffects(example)
    const excused = entry != null || example.id.includes(' (private) ')
    const format = resultViolation(example.code, example.result, excused)
    if (format) report(format)
    if (!outcome) {
      // not run
      if (!entry?.notRun)
        report(
          `reaches outside the process (${effects.join(', ')}), so it is not run: ` +
            'add a `notRun` entry',
        )
      else if (!effects.includes(entry.notRun))
        report(`its \`notRun: '${entry.notRun}'\` entry no longer fits it: remove or change it`)
    } else if (entry?.notRun) {
      // one that does not compile never gets to run, whatever it would reach
      if (outcome.kind === 'failed') report(outcome.message)
      else report('its `notRun` entry is no longer needed: it reaches nothing outside')
    } else if (entry?.fails != null) {
      if (outcome.kind !== 'failed') report('no longer fails: remove its entry')
      else if (!outcome.message.includes(entry.fails))
        report(`fails, but not as its entry says (${entry.fails}): ${outcome.message}`)
    } else if (entry?.differs) {
      if (outcome.kind === 'match') report('now gives what it states: remove its entry')
      else if (outcome.kind === 'failed') report(outcome.message)
    } else if (outcome.kind !== 'match') report(outcome.message)
  }
  if (wholeSet)
    for (const id of entries.keys())
      found.push({ id, message: 'is in the exceptions list, but there is no such example' })
  return found
}

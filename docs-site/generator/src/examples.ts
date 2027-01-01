/**
 * @file The example result check: each example of the style-checked modules that states its result
 * (`# → value`) is run against a built engine, and the value it gives is compared with the stated
 * one. This module is the pure part: it extracts the examples, writes one Enso project per module,
 * and reads that project's output; `checkExamples.ts` runs the engine.
 */
import { exampleToNodes, RESULT_LINE, splitSections } from './gui'
import { isFunctionPage, type SiteModel } from './model'
import { fencedCode, STYLE_CHECKED_MODULES } from './style'

/**
 * A result line starting with this is illustrative: the example's value differs from run to run
 * (today's date, a file path), so it is run but not compared.
 */
export const ILLUSTRATIVE = 'e.g.'

export interface Example {
  /** The page's title (`Date.new`). */
  page: string
  library: string
  module: string
  /** 1-based, as the style check counts them. */
  n: number
  /** The example's statements: `name = expression`, or a bare expression. */
  statements: string[]
  /** The name the last statement binds, which is the example's value; none for a bare expression. */
  value: string | undefined
  /** The text after `→`, the lines of several result lines joined by `\n`. */
  expected: string
}

/**
 * The examples of `modules` (default the style-checked ones) that state a result, and the labels
 * (`Date.new example 2`) of those that do not, which the check reports as not run.
 */
export function resultExamples(
  model: SiteModel,
  modules: readonly string[] = STYLE_CHECKED_MODULES,
): { examples: Example[]; unstated: string[] } {
  const examples: Example[] = []
  const unstated: string[] = []
  for (const page of model.pages) {
    if (!isFunctionPage(page) || !modules.includes(page.module)) continue
    const { sections } = splitSections(page.doc.documentation)
    const text = sections.find((s) => s.heading === 'Examples')?.text ?? ''
    fencedCode(text).forEach((code, i) => {
      const results = code.split('\n').filter((line) => RESULT_LINE.test(line))
      const nodes = exampleToNodes(code)
      // An example that does not parse, or has an import, is the style check's to report.
      if (!nodes || nodes.some((node) => node.imports)) return
      if (!results.length) {
        unstated.push(`${page.title} example ${i + 1}`)
        return
      }
      examples.push({
        page: page.title,
        library: page.library,
        module: page.module,
        n: i + 1,
        statements: nodes.map((node) =>
          node.binding ? `${node.binding} = ${node.expression}` : node.expression,
        ),
        value: nodes.at(-1)?.binding,
        expected: results.map((line) => line.replace(RESULT_LINE, '').trim()).join('\n'),
      })
    })
  }
  return { examples, unstated }
}

/** The markers around each example's output; `<i>` is the example's index in the project. */
export const START_MARKER = '@@docs-example'
export const END_MARKER = '@@docs-example-end'

/**
 * The helpers of every generated project. An example's value is printed in the forms a result line
 * may take, one per line: its `to_text` and its `to_display_text` (either matches); a `Text` in
 * double quotes, as the example would write it; a dataflow error as `Error: ` and its payload's
 * `to_display_text`. A panic prints `Panic: …`, which never matches.
 */
const PRELUDE = `
docs_check_forms value =
    if value.is_error then ["Error: " + value.catch.to_display_text] else
        case value of
            _ : Text -> ['"' + value + '"']
            _ -> [value.to_text, value.to_display_text]

docs_check_run index ~action =
    forms = Panic.catch Any (docs_check_forms action) caught-> ["Panic: " + caught.payload.to_display_text]
    IO.println "${START_MARKER} "+index.to_text
    forms.each form->
        IO.println (form.replace '\\n' '\\\\n')
    IO.println "${END_MARKER}"
`

export interface GeneratedProject {
  /** The text of `src/Main.enso`. */
  main: string
  /** The 1-based lines of `main` of each example (by index), for its compile errors. */
  lines: { from: number; to: number }[]
}

const indent = (code: string) => '    ' + code.replaceAll('\n', '\n    ')

/** The `Main.enso` of a project that runs `examples` and prints their values between markers. */
export function generateProject(examples: readonly Example[]): GeneratedProject {
  const libraries = [...new Set(['Standard.Base', ...examples.map((e) => e.library)])]
  const out = [...libraries.map((lib) => `from ${lib} import all`), ...PRELUDE.split('\n')]
  const lines = examples.map((example, i) => {
    const from = out.length + 1
    out.push(
      `docs_example_${i} =`,
      ...example.statements.map(indent),
      ...(example.value ? [indent(example.value)] : []),
      '',
    )
    return { from, to: out.length }
  })
  out.push('main =')
  examples.forEach((_, i) => out.push(`    docs_check_run ${i} docs_example_${i}`))
  if (!examples.length) out.push('    Nothing')
  return { main: out.join('\n') + '\n', lines }
}

/** The forms each example printed (by index), from the project's standard output. */
export function parseOutput(stdout: string): Map<number, string[]> {
  const results = new Map<number, string[]>()
  let current: { index: number; forms: string[] } | undefined
  for (const line of stdout.split(/\r?\n/)) {
    const start =
      line.startsWith(START_MARKER + ' ') ? Number(line.slice(START_MARKER.length)) : NaN
    if (!Number.isNaN(start)) current = { index: start, forms: [] }
    else if (line === END_MARKER && current) {
      results.set(current.index, current.forms)
      current = undefined
    } else if (current) current.forms.push(line.replaceAll('\\n', '\n'))
  }
  return results
}

/**
 * The indices of the examples a compile error points into (`Main.enso:<line>:<col>: error: …`),
 * each with its first message.
 */
export function compileErrors(output: string, project: GeneratedProject): Map<number, string> {
  const errors = new Map<number, string>()
  for (const match of output.matchAll(/Main\.enso:(\d+):\d+: error: (.*)/g)) {
    const line = Number(match[1])
    const index = project.lines.findIndex((range) => line >= range.from && line < range.to)
    if (index >= 0 && !errors.has(index)) errors.set(index, (match[2] ?? '').trim())
  }
  return errors
}

export type Outcome =
  | { kind: 'match' }
  | { kind: 'illustrative' }
  | { kind: 'mismatch'; got: string[] }
  | { kind: 'failed'; reason: string }

/** How an example's printed forms compare with its stated result. */
export function compare(example: Example, forms: readonly string[] | undefined): Outcome {
  if (!forms) return { kind: 'failed', reason: 'the example printed no result' }
  const panic = forms.find((form) => form.startsWith('Panic: '))
  if (panic) return { kind: 'failed', reason: panic }
  if (example.expected.startsWith(ILLUSTRATIVE)) {
    const error = forms.find((form) => form.startsWith('Error: '))
    return error ? { kind: 'failed', reason: error } : { kind: 'illustrative' }
  }
  return forms.includes(example.expected) ?
      { kind: 'match' }
    : { kind: 'mismatch', got: [...forms] }
}

/**
 * @file The documentation style check: the functions of the opted-in modules must follow the house
 * style (design: `docs/superpowers/specs/2026-11-15-function-documentation-style-design.md`, section
 * 1; the checks are its section 4). It runs over the built catalogues, on the same Lezer tree the
 * help panel reads, and reports each breach as a `{ page, rule }` pair for `main.ts` to print.
 */
import { argumentDescriptions, ensoMarkdownParser, exampleToNodes, splitSections } from './gui'
import { isFunctionPage, type SiteModel } from './model'
import { resultViolation, statedResult } from './results'

/** Modules whose functions must follow the house style. */
export const STYLE_CHECKED_MODULES: readonly string[] = [
  'Standard.Base.Data.Time.Date',
  'Standard.Base.Data.Time.Date_Range',
  'Standard.Base.Data.Time.Date_Time',
  'Standard.Base.Data.Time.Duration',
  'Standard.Base.Data.Time.Period',
  'Standard.Base.Data.Time.Time_Of_Day',
]

export interface StyleViolation {
  /** The page's title (`Date.new`). */
  page: string
  rule: string
}

/** The fully qualified `Any`, which the catalogue gives for an argument with no ascription too. */
const ANY = 'Standard.Base.Any.Any'

/** The code of each fenced block of a section's text. */
export function fencedCode(text: string): string[] {
  const blocks: string[] = []
  ensoMarkdownParser.parse(text).iterate({
    enter: (node) => {
      if (node.name !== 'FencedCode') return
      const code = node.node.getChild('CodeText')
      blocks.push(code ? text.slice(code.from, code.to) : '')
      return false
    },
  })
  return blocks
}

/** The text of the `###` headings of a section. */
function subsectionTitles(text: string): string[] {
  const titles: string[] = []
  ensoMarkdownParser.parse(text).iterate({
    enter: (node) => {
      if (node.name === 'ATXHeading3')
        titles.push(text.slice(node.from, node.to).replace(/^###\s*/, ''))
    },
  })
  return titles
}

/** Whether `title` names `argument` as a word (in a code span or plain). */
const names = (title: string, argument: string) =>
  new RegExp(`(^|[^\\w])${argument}([^\\w]|$)`).test(title)

function exampleRules(code: string, n: number): string[] {
  const label = `example ${n}`
  const lines = code.split('\n').filter((line) => line.trim() !== '')
  const rules: string[] = []
  const imports = lines.some((line) => /^\s*(import|from)\s/.test(line))
  if (imports) rules.push(`${label} imports`)
  // With an import, the example is to be changed anyway: what its nodes are says nothing more.
  if (!imports) {
    const nodes = exampleToNodes(code)
    if (!nodes) rules.push(`${label} does not parse`)
    else if (nodes.some((node) => node.binding?.startsWith('example_')))
      rules.push(`${label} binds example_*`)
  }
  return rules
}

/**
 * The style violations of the functions of `modules` (default {@link STYLE_CHECKED_MODULES}).
 *
 * The catalogue cannot tell an argument typed `Any` from one with no ascription, so `Any` counts as
 * untyped; it is allowed only when the doc's `## Remarks` has a `###` subsection naming the
 * argument, which says why it takes anything.
 */
export function styleViolations(
  model: SiteModel,
  modules: readonly string[] = STYLE_CHECKED_MODULES,
): StyleViolation[] {
  const violations: StyleViolation[] = []
  for (const page of model.pages) {
    if (!isFunctionPage(page) || !modules.includes(page.module)) continue
    const report = (rule: string) => violations.push({ page: page.title, rule })
    const entry = page.entry
    const args = ('arguments' in entry ? entry.arguments : []).filter((a) => a.name !== 'self')
    const { sections } = splitSections(page.doc.documentation)
    const section = (heading: string) => sections.find((s) => s.heading === heading)?.text ?? ''
    const remarkTitles = subsectionTitles(section('Remarks'))

    for (const a of args) {
      if (a.reprType === ANY && !remarkTitles.some((title) => names(title, a.name)))
        report(`argument ${a.name} has no type`)
    }
    const { byName, unmatched } = argumentDescriptions(
      section('Arguments'),
      args.map((a) => a.name),
    )
    for (const a of args) if (!byName.has(a.name)) report(`argument ${a.name} is not documented`)
    for (const text of unmatched) {
      const named = /^[-*]\s*`+\s*([^`]+?)\s*`+/.exec(text)?.[1]
      if (named) report(`## Arguments names ${named}, which is not an argument`)
    }

    const blocks = fencedCode(section('Examples'))
    if (!blocks.length) report('no example')
    blocks.forEach((code, i) => {
      for (const rule of exampleRules(code, i + 1)) report(rule)
    })
  }
  return violations
}

/**
 * How the examples of every function of every library state their results (`results.ts`), which the
 * example check also does, but this needs no engine. `excused` names the examples that need not
 * state one: those of the check's exceptions list.
 */
export function resultViolations(model: SiteModel, excused: ReadonlySet<string>): StyleViolation[] {
  return model.pages.filter(isFunctionPage).flatMap((page) => {
    const { sections } = splitSections(page.doc.documentation)
    const section = sections.find((s) => s.heading === 'Examples')?.text ?? ''
    return fencedCode(section).flatMap((code, i) => {
      const id = `${page.module}.${page.title} ${i + 1}`
      const rule = resultViolation(code, statedResult(section, i + 1), excused.has(id))
      return rule ? [{ page: page.title, rule: `example ${i + 1} ${rule}` }] : []
    })
  })
}

// @vitest-environment node
import { expect, test } from 'vitest'
import type { CatalogueEntry } from './catalogue'
import {
  compare,
  compileErrors,
  END_MARKER,
  generateProject,
  parseOutput,
  resultExamples,
  START_MARKER,
  type Example,
} from './examples'
import { buildModel } from './model'

const DATE = 'Standard.Base.Data.Time.Date'

const DOC = [
  'Adds a number of days to this date.',
  '',
  '## Examples',
  '### Add a week',
  '```',
  'date = Date.new 2020 12 23',
  'later = date.add_days 7',
  '# → 2020-12-30',
  '```',
  '',
  '### No result stated',
  '```',
  'date = Date.new 2020 12 23',
  '```',
  '',
  '### A bare expression',
  '```',
  '(Date.new 2020 12 23).add_days 1',
  '# → 2020-12-24',
  '```',
].join('\n')

function modelOf(documentation: string, module = DATE) {
  const entries = [
    { type: 'module', module: 'Standard.Base.Main', reexports: [] },
    {
      type: 'method',
      module,
      name: 'add_days',
      arguments: [],
      selfType: `${module}.Date`,
      returnType: `${module}.Date`,
      isStatic: false,
      documentation,
      annotations: [],
      reexports: [],
    },
  ] as CatalogueEntry[]
  return buildModel([
    {
      name: 'Standard.Base',
      dir: '',
      groups: [],
      catalogue: {
        format: 1,
        library: 'Standard.Base',
        version: '0.0.0-dev',
        engineVersion: '0.0.0-dev',
        sourceHash: 'test',
        entries,
      },
    },
  ])
}

const example = (expected: string): Example => ({
  page: 'Date.add_days',
  library: 'Standard.Base',
  module: DATE,
  n: 1,
  statements: ['date = Date.new 2020 12 23'],
  value: 'date',
  expected,
})

test('the examples that state a result, numbered as the style check numbers them', () => {
  const { examples, unstated } = resultExamples(modelOf(DOC))
  expect(unstated).toEqual(['Date.add_days example 2'])
  expect(examples.map((e) => [e.n, e.statements, e.value, e.expected])).toEqual([
    [1, ['date = Date.new 2020 12 23', 'later = date.add_days 7'], 'later', '2020-12-30'],
    [3, ['(Date.new 2020 12 23).add_days 1'], undefined, '2020-12-24'],
  ])
})

test('only the given modules are checked', () => {
  expect(resultExamples(modelOf(DOC, 'Standard.Base.Data.Other')).examples).toEqual([])
})

test('the project returns each example’s last binding and maps lines to examples', () => {
  const project = generateProject(resultExamples(modelOf(DOC)).examples)
  expect(project.main).toContain(
    'docs_example_0 =\n    date = Date.new 2020 12 23\n    later = date.add_days 7\n    later\n',
  )
  expect(project.main).toContain('docs_example_1 =\n    (Date.new 2020 12 23).add_days 1\n')
  expect(project.main).toContain('    docs_check_run 1 docs_example_1')
  const lines = project.main.split('\n')
  expect(lines[project.lines[1]!.from - 1]).toBe('docs_example_1 =')
})

test('output between markers, with escaped newlines restored', () => {
  const stdout = [
    'a warning',
    `${START_MARKER} 0`,
    '2020-12-30',
    `${END_MARKER}`,
    `${START_MARKER} 1`,
    'first\\nsecond',
    `${END_MARKER}`,
  ].join('\r\n')
  expect(parseOutput(stdout)).toEqual(
    new Map([
      [0, ['2020-12-30']],
      [1, ['first\nsecond']],
    ]),
  )
})

test('compile errors are attributed to the example they are in', () => {
  const project = generateProject(resultExamples(modelOf(DOC)).examples)
  const line = project.lines[1]!.from + 1
  const output = `C:\\tmp\\Docs_Examples\\src\\Main.enso:${line}:5: error: The name \`x\` could not be found.`
  expect(compileErrors(output, project)).toEqual(new Map([[1, 'The name `x` could not be found.']]))
})

test('comparison', () => {
  expect(compare(example('11M 8D'), ['(Period.Value P11M8D)', '11M 8D'])).toEqual({
    kind: 'match',
  })
  expect(compare(example('Period.Value P11M8D'), ['(Period.Value P11M8D)', '11M 8D'])).toEqual({
    kind: 'mismatch',
    got: ['(Period.Value P11M8D)', '11M 8D'],
  })
  expect(compare(example('e.g. 2026-11-15'), ['2026-12-05'])).toEqual({ kind: 'illustrative' })
  expect(compare(example('e.g. 2026-11-15'), ['Error: bad'])).toEqual({
    kind: 'failed',
    reason: 'Error: bad',
  })
  expect(compare(example('1'), ['Panic: x'])).toEqual({ kind: 'failed', reason: 'Panic: x' })
  expect(compare(example('1'), undefined).kind).toBe('failed')
})

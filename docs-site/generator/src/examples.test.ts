// @vitest-environment node
import { expect, test } from 'vitest'
import type { CatalogueEntry } from './catalogue'
import type { ExampleException } from './exampleExceptions'
import {
  compare,
  compileErrors,
  declaredPublicTypes,
  END_MARKER,
  exampleModule,
  exportedNames,
  findings,
  generateProject,
  libraryExamples,
  PANIC_MARKER,
  parseOutput,
  privateExamples,
  publicTypeNames,
  sideEffects,
  splitExample,
  START_MARKER,
  unexplainedFailure,
  VALUE_MARKER,
  type Example,
  type Printed,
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
  '### A comparison',
  '```',
  '(Date.new 2020 12 23).add_days 1 == Date.new 2020 12 24',
  '```',
  'Returns a Table',
  '',
  '    | a | b |',
  '    |---|---|',
  '    | 1 | _Nothing_ |',
].join('\n')

function modelOf(documentation: string, library = 'Standard.Base') {
  const entries = [
    { type: 'module', module: `${library}.Main`, reexports: [] },
    { type: 'type', module: DATE, name: 'Date', params: [], documentation: '', reexports: [] },
    {
      type: 'method',
      module: DATE,
      name: 'add_days',
      arguments: [],
      selfType: `${DATE}.Date`,
      returnType: `${DATE}.Date`,
      isStatic: false,
      documentation,
      annotations: [],
      reexports: [],
    },
  ] as CatalogueEntry[]
  return buildModel([
    {
      name: library,
      dir: '',
      groups: [],
      catalogue: {
        format: 1,
        library,
        version: '0.0.0-dev',
        engineVersion: '0.0.0-dev',
        sourceHash: 'test',
        entries,
      },
    },
  ])
}

const examples = () => libraryExamples(modelOf(DOC))

test('every example of a function, numbered and with its table', () => {
  expect(examples().map((e) => [e.id, e.n, e.table])).toEqual([
    [`${DATE}.Date.add_days 1`, 1, undefined],
    [
      `${DATE}.Date.add_days 2`,
      2,
      [
        ['a', 'b'],
        ['1', '_Nothing_'],
      ],
    ],
  ])
})

test('a new library is checked without being listed anywhere', () => {
  expect(libraryExamples(modelOf(DOC, 'Standard.Other'))).toHaveLength(2)
})

test('an example is taken apart statement by statement', () => {
  const parts = splitExample(
    [
      '     import Standard.Examples',
      '     Number.from (that:Complex) = that.re',
      '     double x = x * 2',
      '     a = double 1',
      '     # → 2',
      '     double a == 4',
      '     [1].map x->',
      '         x % 2 == 0',
      '     # => [False]',
    ].join('\n'),
  )
  expect(parts.imports).toEqual(['import Standard.Examples'])
  expect(parts.definitions).toEqual(['Number.from (that:Complex) = that.re', ''])
  expect(parts.body).toEqual([
    'double x = x * 2',
    'a = double 1',
    'docs_value_1 = double a == 4',
    'docs_value_2 =',
    '    [1].map x->',
    '        x % 2 == 0',
  ])
  expect(parts.value).toBe('docs_value_2')
  expect(parts.claims).toEqual([
    { name: 'a', kind: 'result', text: '2' },
    { name: 'docs_value_1', kind: 'comparison', text: 'double a == 4' },
    { name: 'docs_value_2', kind: 'result', text: '[False]' },
  ])
})

test('a name given to an indented block is a value, and a function is not', () => {
  expect(splitExample('total =\n    a = 1\n    a + 1').value).toBe('total')
  expect(splitExample('double x =\n    x * 2').value).toBeUndefined()
})

test('a module imports what pasting the example would, and reports its value and claims', () => {
  const model = modelOf(DOC)
  const [example] = libraryExamples(model)
  const module = exampleModule(example!, publicTypeNames(model, 'Standard.Base'))
  expect(module).toContain(`import ${DATE}.Date\n`)
  expect(module).toContain(
    'run_example docs_report =\n    date = Date.new 2020 12 23\n    later = date.add_days 7\n    docs_report later\n    docs_report later\n',
  )
})

test('a type the model leaves out is imported as the library declares it', () => {
  const declared = declaredPublicTypes('name: Other\npublic-types: [Layout, Date]\n')
  expect(declared).toEqual(['Layout', 'Date'])
  const types = publicTypeNames(modelOf(DOC), 'Standard.Other', declared)
  expect(types.get('Layout')).toBe('from Standard.Other import Layout')
  // one the model knows is imported from where it is defined
  expect(types.get('Date')).toBe(`import ${DATE}.Date`)
})

test('a name every module already has gets no import', () => {
  const main = 'export project.Data.Time.Date.Date\nfrom project.Data.Boolean export True\n'
  expect(exportedNames(main)).toEqual(new Set(['Date']))
  const types = publicTypeNames(modelOf(DOC), 'Standard.Base', [], exportedNames(main))
  expect(types.has('Date')).toBe(false)
})

const SOURCE = [
  'type Builder',
  '    ## ---',
  '       private: true',
  '       ---',
  '       Makes a builder.',
  '',
  '       ## Examples',
  '       ### One',
  '       ```',
  '             Builder.new 1',
  '       ```',
  '    @capacity x',
  '    new capacity = capacity',
  '',
  '    ## Public, so it comes from the catalogue.',
  '',
  '       ## Examples',
  '       ```',
  '             Builder.other',
  '       ```',
  '    other = 1',
  '',
  '    ## ---',
  '       private: true',
  '       ---',
  '       ## Examples',
  '       ```',
  '             Builder.new 2',
  '       ```',
  '    new self = self',
].join('\n')

test('the examples of private functions come from the sources, each with its own name', () => {
  const found = privateExamples('Standard.Base', 'Standard.Base.Builder', SOURCE)
  expect(found.map((e) => [e.id, e.body])).toEqual([
    ['Standard.Base.Builder.new (private) 1', ['docs_value_1 = Builder.new 1']],
    ['Standard.Base.Builder.new (private) 2', ['docs_value_1 = Builder.new 2']],
  ])
})

test('the project compiles every example and runs those asked for', () => {
  const all = new Map(examples().entries())
  const { files } = generateProject(all, [1])
  expect([...files.keys()]).toEqual(['Docs_Example_0.enso', 'Docs_Example_1.enso', 'Main.enso'])
  expect(files.get('Main.enso')).toContain('import project.Docs_Example_0\n')
  expect(files.get('Main.enso')).toContain(
    'main =\n    docs_check_run 1 Docs_Example_1.run_example\n',
  )
})

test('output between markers: the forms of each value, or a panic', () => {
  const stdout = [
    'a warning',
    `${START_MARKER} 0`,
    VALUE_MARKER,
    'first\\nsecond \\\\ third',
    VALUE_MARKER,
    'True',
    END_MARKER,
    `${START_MARKER} 1`,
    `${PANIC_MARKER} boom`,
    END_MARKER,
    `${START_MARKER} 2`,
  ].join('\r\n')
  expect(parseOutput(stdout)).toEqual(
    new Map<number, Printed>([
      [0, { values: [['first\nsecond \\ third'], ['True']], ended: true }],
      [1, { values: [], panic: 'boom', ended: true }],
      [2, { values: [], ended: false }],
    ]),
  )
})

test('compile errors are attributed to the module they are in', () => {
  const output = [
    '/tmp/Docs_Examples/src/Docs_Example_7.enso:3:5: error: The name `x` could not be found.',
    'C:\\tmp\\src\\Docs_Example_9.enso:[8:1-9:29]: error: Redefining atoms.',
  ].join('\n')
  expect(compileErrors(output)).toEqual(
    new Map([
      [7, 'The name `x` could not be found.'],
      [9, 'Redefining atoms.'],
    ]),
  )
})

const example = (parts: Partial<Example>): Example => ({
  id: 'M.f 1',
  library: 'Standard.Base',
  n: 1,
  code: '',
  table: undefined,
  imports: [],
  definitions: [],
  body: ['x = 1'],
  value: 'x',
  claims: [],
  ...parts,
})

const printed = (...values: string[][]): Printed => ({ values, ended: true })

const stating = (text: string) => example({ claims: [{ name: 'x', kind: 'result', text }] })

test('a stated result matches any form of the value, and any way of writing a number', () => {
  expect(compare(stating('11M 8D'), printed(['x'], ['(P)', '11M 8D']))).toEqual({ kind: 'match' })
  expect(compare(stating('123456789.5'), printed(['x'], ['1.234567895E8']))).toEqual({
    kind: 'match',
  })
  expect(compare(stating('Decimal.new "30.60"'), printed(['x'], ['30.6']))).toEqual({
    kind: 'match',
  })
  expect(compare(stating('\'a "b"\''), printed(['x'], ['"a "b""', 'a "b"']))).toEqual({
    kind: 'match',
  })
  expect(compare(stating('13'), printed(['x'], ['-13']))).toEqual({
    kind: 'differs',
    message: 'states "13", gives "-13"',
  })
})

test('a comparison has to be true, and a table as stated', () => {
  const claim = example({ claims: [{ name: 'x', kind: 'comparison', text: 'a == b' }] })
  expect(compare(claim, printed(['True'], ['True']))).toEqual({ kind: 'match' })
  expect(compare(claim, printed(['False'], ['False']))).toEqual({
    kind: 'differs',
    message: '`a == b` is False',
  })
  const table = example({
    table: [
      ['a', 'b'],
      ['1', '_Nothing_'],
      ['true', '""'],
    ],
  })
  expect(compare(table, printed(['TABLE a\tb\n1\tNothing\nTrue\t']))).toEqual({ kind: 'match' })
  expect(compare(table, printed(['TABLE a\n1'])).kind).toBe('differs')
})

test('a panic, an unstated error and an example that never ended fail', () => {
  expect(compare(example({ body: ['# → 1'] }), printed(['Nothing']))).toEqual({
    kind: 'failed',
    message: 'it has no code',
  })
  expect(compare(example({}), { values: [], panic: 'boom', ended: true })).toEqual({
    kind: 'failed',
    message: 'boom',
  })
  expect(compare(example({}), printed(['Error: bad', 'Bad']))).toEqual({
    kind: 'failed',
    message: 'Error: bad',
  })
  expect(compare(stating('Bad'), printed(['Error: bad', 'Bad'], ['Error: bad', 'Bad']))).toEqual({
    kind: 'match',
  })
  expect(compare(stating('e.g. 1'), printed(['Error: bad'], ['Error: bad'])).kind).toBe('failed')
  expect(compare(example({}), { values: [], ended: false }).kind).toBe('failed')
  expect(compare(example({}), undefined).kind).toBe('failed')
})

const entry = (parts: Partial<ExampleException>): ExampleException => ({
  example: 'M.f 1',
  reason: 'because',
  ...parts,
})

const failed = { kind: 'failed', message: 'The name `table` could not be found.' } as const
const match = { kind: 'match' } as const

test('a failure needs an entry, and an entry has to be needed', () => {
  const messages = (...args: Parameters<typeof findings>) => findings(...args).map((f) => f.message)
  const ran = (outcome: typeof failed | typeof match) => [{ example: example({}), outcome }]
  expect(messages(ran(failed), [])).toEqual([failed.message])
  expect(messages(ran(failed), [entry({ fails: 'name `table`' })])).toEqual([])
  expect(messages(ran(failed), [entry({ fails: 'other' })])[0]).toContain('not as its entry says')
  expect(messages(ran(match), [entry({ fails: 'x' })])).toEqual([
    'no longer fails: remove its entry',
  ])
  expect(messages(ran(match), [entry({ differs: true })])).toEqual([
    'now gives what it states: remove its entry',
  ])
  expect(messages([], [entry({ differs: true })])[0]).toContain('no such example')
  expect(messages([], [entry({ differs: true })], false)).toEqual([])
  expect(messages(ran(match), [entry({})])).toContain(
    'its entry needs exactly one of notRun, fails and differs',
  )
})

test('an example that reaches outside is not run, and needs an entry that says so', () => {
  const writing = example({ body: ['x = table.write file # Data.fetch'] })
  expect(sideEffects(writing)).toEqual(['files'])
  const result = [{ example: writing, outcome: undefined }]
  expect(findings(result, [])[0]?.message).toContain('reaches outside the process (files)')
  expect(findings(result, [entry({ notRun: 'files' })])).toEqual([])
  expect(findings(result, [entry({ notRun: 'network' })])[0]?.message).toContain('no longer fits')
  expect(
    findings([{ example: example({}), outcome: match }], [entry({ notRun: 'files' })])[0]?.message,
  ).toContain('no longer needed')
})

test('a `#` in a text hides no call that reaches outside', () => {
  const effects = (line: string) => sideEffects(example({ body: [line] }))
  expect(effects('x = (data.replace "#" "").write file')).toEqual(['files'])
  expect(effects("x = (data.replace 'it\\'s #1' '').write file")).toEqual(['files'])
  expect(effects("primed' = data # then: primed'.write file")).toEqual([])
  expect(effects('x = "a" # data.write file')).toEqual([])
})

test('a column comparison is judged on every row, and a stated table needs a table', () => {
  // the engine prints the rows shown and the first failing one after them
  const main = generateProject(new Map(examples().entries()), [0]).files.get('Main.enso')!
  expect(main).toContain('values.drop (..First 100) . filter (x-> x != True) . take 1')
  expect(main).toContain('docs_check_column value.to_vector')
  const claim = example({ claims: [{ name: 'x', kind: 'comparison', text: 'a == b' }] })
  const rows = ['TABLE a == b', ...Array<string>(100).fill('True'), 'False'].join('\n')
  expect(compare(claim, printed([rows], [rows])).kind).toBe('differs')
  const table = example({ table: [['a'], ['1']] })
  expect(compare(table, printed(['Nothing']))).toEqual({
    kind: 'differs',
    message: 'states the table | a | | 1 |, gives "Nothing"',
  })
})

test('a run that stopped with nothing to show for it is not believed', () => {
  const ran = new Map<number, Printed>([[0, printed(['1'])]])
  const cut = new Map<number, Printed>([[0, { values: [], ended: false }]])
  expect(unexplainedFailure(0, ran, [])).toBeUndefined()
  // a run that compiled nothing: the engine failed before it got there
  expect(unexplainedFailure(1, new Map(), [])).toContain('status 1')
  expect(unexplainedFailure(null, ran, [])).toContain('a signal')
  // explained by an example, or to be run again
  expect(unexplainedFailure(1, cut, [])).toBeUndefined()
  expect(unexplainedFailure(1, ran, [1])).toBeUndefined()
})

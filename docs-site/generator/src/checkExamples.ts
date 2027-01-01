/**
 * @file `check-examples`: compile every example of a function, public or private, of every library
 * on a built engine distribution, run the self-contained ones and compare what they give with what they
 * state (`examples.ts`); the exceptions are in `exampleExceptions.ts`. Usage:
 * `corepack pnpm --filter docs-site run check-examples -- --dist <distribution> [--only <example>]`,
 * where `<distribution>` is the engine package (`built-distribution/enso-engine-…/enso-<version>`,
 * the directory holding `bin/` and `lib/`) and `<example>` is the name a failure gives it. Exits 1
 * when anything is wrong.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readLibraries } from './catalogue'
import { EXAMPLE_EXCEPTIONS } from './exampleExceptions'
import {
  compare,
  compileErrors,
  declaredPublicTypes,
  exportedNames,
  findings,
  generateProject,
  libraryExamples,
  parseOutput,
  privateExamples,
  publicTypeNames,
  sideEffects,
  unexplainedFailure,
  type Example,
  type Outcome,
  type Printed,
} from './examples'
import { buildModel } from './model'

/** A generous bound for one run of the engine (about a minute on four cores). */
const RUN_TIMEOUT_MS = 10 * 60 * 1000

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: { dist: { type: 'string' }, only: { type: 'string' }, keep: { type: 'boolean' } },
})
if (!values.dist) {
  console.error('Give the engine distribution (--dist <dir with bin/ and lib/>).')
  process.exit(2)
}
const dist = resolve(values.dist)
const windows = process.platform === 'win32'
const launcher = join(dist, 'bin', windows ? 'enso.bat' : 'enso')

/**
 * The JVM options of every run: UTC and US English, so that a result that depends on the machine's
 * timezone or locale is the same on every machine.
 */
const MACHINE_OPTIONS = '-Duser.timezone=UTC -Duser.language=en -Duser.country=US'

/** Runs a project and returns its standard output and error, and the status it ended with. */
function runProject(projectDir: string): { stdout: string; stderr: string; status: number | null } {
  const options = {
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 256 * 1024 * 1024,
    env: {
      ...process.env,
      JAVA_TOOL_OPTIONS: `${process.env.JAVA_TOOL_OPTIONS ?? ''} ${MACHINE_OPTIONS}`.trim(),
    },
  } as const
  // A `.bat` runs only in a shell, which takes one command line. The launcher starts the JVM in the
  // project's parent directory itself.
  const result =
    windows ?
      spawnSync(`"${launcher}" --run "${projectDir}"`, { ...options, shell: true })
    : spawnSync(launcher, ['--run', projectDir], options)
  // A run that was cut off still says which examples it got through.
  if (result.error && !result.stdout) throw result.error
  return { stdout: result.stdout, stderr: result.stderr, status: result.status }
}

function writeProject(projectDir: string, files: ReadonlyMap<string, string>) {
  rmSync(projectDir, { recursive: true, force: true })
  mkdirSync(join(projectDir, 'src'), { recursive: true })
  writeFileSync(
    join(projectDir, 'package.yaml'),
    'name: Docs_Examples\nnamespace: local\nversion: 0.0.1\nlicense: ""\nenso-version: default\n',
  )
  for (const [name, text] of files) writeFileSync(join(projectDir, 'src', name), text)
}

const libraries = readLibraries([join(dist, 'lib')])
const model = buildModel(libraries)
// Every example module has `from Standard.Base import all`.
const baseMain = libraries.find((library) => library.name === 'Standard.Base')!.dir
const inEveryModule = exportedNames(readFileSync(join(baseMain, 'src', 'Main.enso'), 'utf8'))
const typesOf = new Map(
  libraries.map(({ name, dir }) => {
    const declared = declaredPublicTypes(readFileSync(join(dir, 'package.yaml'), 'utf8'))
    return [name, publicTypeNames(model, name, declared, inEveryModule)] as const
  }),
)
const publicTypes = (library: string) => typesOf.get(library)!

/** The private examples of a library, from the sources the distribution carries. */
function sourceExamples({ name, dir }: (typeof libraries)[number]): Example[] {
  const src = join(dir, 'src')
  if (!existsSync(src)) return []
  return (readdirSync(src, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.enso'))
    .sort()
    .flatMap((file) => {
      const module = `${name}.${file.slice(0, -'.enso'.length).replaceAll(/[\\/]/g, '.')}`
      return privateExamples(name, module, readFileSync(join(src, file), 'utf8'))
    })
}

const all = [...libraryExamples(model), ...libraries.flatMap(sourceExamples)]
const examples = values.only ? all.filter((example) => example.id === values.only) : all
if (!examples.length) {
  console.error(
    values.only ?
      `No example is called ${JSON.stringify(values.only)}.`
    : 'No example was found: is the catalogue empty?',
  )
  process.exit(1)
}

const workDir = mkdtempSync(join(tmpdir(), 'docs-examples-'))
const projectDir = join(workDir, 'Docs_Examples')
const remaining = new Map<number, Example>(examples.entries())
const outcomes = new Map<number, Outcome>()
const printed = new Map<number, Printed>()
let pending = [...remaining.keys()].filter((i) => !sideEffects(remaining.get(i)!).length)
let launches = 0
// why the run cannot be judged; the temporary project is still removed
let broken: string | undefined
try {
  // One launch, unless something does not compile or ends the run: that is left out, and the rest
  // go again.
  for (;;) {
    const project = generateProject(remaining, pending, publicTypes)
    writeProject(projectDir, project.files)
    const { stdout, stderr, status } = runProject(projectDir)
    launches++
    const errors = compileErrors(`${stdout}\n${stderr}`)
    if (errors.size) {
      for (const [index, message] of errors) {
        outcomes.set(index, { kind: 'failed', message: `does not compile: ${message}` })
        remaining.delete(index)
      }
      pending = pending.filter((i) => !errors.has(i))
      continue
    }
    const run = parseOutput(stdout)
    for (const [index, result] of run) printed.set(index, result)
    const left = pending.filter((i) => !run.has(i))
    if (left.length && !run.size) {
      broken = `${stdout}\n${stderr}\nThe generated project did not run (output above).`
      break
    }
    const failure = unexplainedFailure(status, run, left)
    if (failure) {
      broken = `${stdout}\n${stderr}\n${failure} (output above).`
      break
    }
    if (!left.length) break
    pending = left
  }
  if (values.only) {
    for (const [name, text] of generateProject(remaining, pending, publicTypes).files)
      if (name !== 'Main.enso') console.info(`--- src/${name}\n${text}`)
    for (const result of printed.values()) console.info('--- printed', JSON.stringify(result))
  }
} finally {
  if (values.keep) console.info(`The project is in ${projectDir}`)
  else rmSync(workDir, { recursive: true, force: true })
}
if (broken) {
  console.error(broken)
  process.exit(1)
}

const results = examples.map((example, i) => {
  const ran = !sideEffects(example).length
  const outcome = outcomes.get(i) ?? (ran ? compare(example, printed.get(i)) : undefined)
  return { example, outcome }
})
const wrong = findings(results, EXAMPLE_EXCEPTIONS, !values.only)
for (const { id, message } of wrong) {
  console.error(`${id}: ${message}`)
  console.error(
    `    run it: corepack pnpm --filter docs-site run check-examples -- --dist <distribution> --only '${id}'`,
  )
}
const count = (test: (result: (typeof results)[number]) => boolean) => results.filter(test).length
for (const { name } of libraries) {
  const checked = count((r) => r.example.library === name)
  const hidden = count((r) => r.example.library === name && r.example.id.includes(' (private) '))
  if (checked) console.info(`${name}: ${checked} (${hidden} private)`)
}
console.info(
  `${results.length} examples: ${count((r) => r.outcome?.kind === 'match')} give what they state, ` +
    `${count((r) => r.outcome?.kind === 'differs')} differ, ` +
    `${count((r) => r.outcome?.kind === 'failed')} fail, ` +
    `${count((r) => !r.outcome)} compiled only; ${EXAMPLE_EXCEPTIONS.length} exceptions, ` +
    `${launches} engine launch(es).`,
)
if (wrong.length) {
  console.error(
    `${wrong.length} problem(s). Fix the example, or add it to docs-site/generator/src/exampleExceptions.ts.`,
  )
  process.exit(1)
}

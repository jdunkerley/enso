/**
 * @file `check-examples`: run the examples of the style-checked modules that state a result
 * (`# → value`) on a built engine distribution and compare (`examples.ts`). Usage:
 * `corepack pnpm --filter docs-site run check-examples -- --dist <distribution>`, where
 * `<distribution>` is the engine package (`built-distribution/enso-engine-…/enso-<version>`, the
 * directory holding `bin/` and `lib/`). Exits 1 when an example's result differs or it fails.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readLibraries } from './catalogue'
import {
  compare,
  compileErrors,
  generateProject,
  parseOutput,
  resultExamples,
  type Example,
  type Outcome,
} from './examples'
import { buildModel } from './model'

/** A generous bound for one module's run (a few seconds on a warm machine). */
const RUN_TIMEOUT_MS = 10 * 60 * 1000

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: { dist: { type: 'string' } },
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

/** Runs a project and returns its standard output and error together. */
function runProject(projectDir: string): string {
  const options = {
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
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
  if (result.error) throw result.error
  return `${result.stdout}\n${result.stderr}`
}

/**
 * Runs one module's examples in one generated project. An example that does not compile stops the
 * whole module from running, so it is reported and left out, and the rest run again.
 */
function checkModule(examples: Example[], workDir: string): Outcome[] {
  const outcomes = new Map<Example, Outcome>()
  let remaining = examples
  const projectDir = join(workDir, 'Docs_Examples')
  mkdirSync(join(projectDir, 'src'), { recursive: true })
  writeFileSync(
    join(projectDir, 'package.yaml'),
    'name: Docs_Examples\nnamespace: local\nversion: 0.0.1\nlicense: ""\nenso-version: default\n',
  )
  while (remaining.length) {
    const project = generateProject(remaining)
    writeFileSync(join(projectDir, 'src', 'Main.enso'), project.main)
    const output = runProject(projectDir)
    const errors = compileErrors(output, project)
    if (errors.size) {
      for (const [index, message] of errors) {
        outcomes.set(remaining[index]!, { kind: 'failed', reason: `does not compile: ${message}` })
      }
      remaining = remaining.filter((_, index) => !errors.has(index))
      continue
    }
    const printed = parseOutput(output)
    if (!printed.size) {
      console.error(output)
      for (const example of remaining)
        outcomes.set(example, { kind: 'failed', reason: 'the module did not run (output above)' })
      break
    }
    remaining.forEach((example, index) =>
      outcomes.set(example, compare(example, printed.get(index))),
    )
    break
  }
  return examples.map((example) => outcomes.get(example)!)
}

const model = buildModel(readLibraries([join(dist, 'lib')]))
const { examples, unstated } = resultExamples(model)
const byModule = new Map<string, Example[]>()
for (const example of examples)
  byModule.set(example.module, [...(byModule.get(example.module) ?? []), example])
const workRoot = mkdtempSync(join(tmpdir(), 'docs-examples-'))
const counts = { match: 0, illustrative: 0, mismatch: 0, failed: 0 }
try {
  for (const [module, moduleExamples] of byModule) {
    const outcomes = checkModule(moduleExamples, join(workRoot, module))
    console.info(`${module}: ${moduleExamples.length} examples`)
    outcomes.forEach((outcome, i) => {
      const example = moduleExamples[i]!
      counts[outcome.kind] += 1
      const label = `${example.page} example ${example.n}`
      if (outcome.kind === 'illustrative')
        console.info(`  ${label}: not compared (# → ${example.expected})`)
      else if (outcome.kind === 'mismatch')
        console.error(
          `  ${label}: states ${JSON.stringify(example.expected)}, gives ${outcome.got.map((g) => JSON.stringify(g)).join(' or ')}`,
        )
      else if (outcome.kind === 'failed') console.error(`  ${label}: ${outcome.reason}`)
    })
  }
} finally {
  rmSync(workRoot, { recursive: true, force: true })
}
console.info(
  `${examples.length} examples with a result: ${counts.match} match, ${counts.illustrative} not compared (illustrative), ${counts.mismatch} differ, ${counts.failed} failed.`,
)
if (unstated.length) console.info(`Not run, as they state no result: ${unstated.join(', ')}.`)
if (!examples.length) {
  console.error('No example states a result: is the catalogue empty?')
  process.exit(1)
}
if (counts.mismatch || counts.failed) process.exit(1)

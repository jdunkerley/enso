#!/usr/bin/env node
// Workflow policy: the rules that the retired Rust CI generator's unit tests enforced (the
// generator was removed in Phase 1 of the build simplification), checked against the hand-written
// workflows and composite actions instead.
// `.github/workflows/workflow-lint.yml` runs it after actionlint:
//
//     node tools/ci/check-workflows.mjs [repo-root]
//
// It prints one line per violation and exits 1 if there is any.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import {
  GRAALVM_RELEASE_PIN,
  readToolchainPins,
  TOOLCHAIN_PIN_FILES,
  TOOLCHAIN_PINS,
} from './toolchain-pins.mjs'

/** Specs and plans: a pull request that changes only these starts no workflow. */
export const SPEC_PATHS = 'docs/superpowers/**'

/**
 * Test fixtures keyed by `component/truffle-*-<graalMavenPackagesVersion>.jar`; see
 * `checkNativeLibsFixtures`.
 */
export const NATIVE_LIBS_FILES = [
  'test/Base_Tests/data/native_libs.json',
  'test/Cloud_Tests/data/native_libs.json',
]

/** Where the `wasm-bindgen` CLI version is pinned; see `checkWasmBindgenPins`. */
export const WASM_BINDGEN_SOURCE = 'app/rust-ffi/build-wasm.mjs'

/** Files outside `.github` that a rule reads: the toolchain pins, and the build's own copies. */
export const ROOT_FILES = [
  'build-config.yaml',
  ...TOOLCHAIN_PIN_FILES,
  ...NATIVE_LIBS_FILES,
  WASM_BINDGEN_SOURCE,
]

/** The TypeScript package whose commands workflows run with `corepack pnpm --filter build-scripts`. */
export const BUILD_SCRIPTS = 'tools/build-scripts'

/** The standard library test map; see `checkStdlibTestMap`. */
export const STDLIB_TEST_MAP = 'tools/ci/stdlib-test-map.yaml'

/** The database test suite's sources; see `checkSuiteIgnoresBackendNames`. */
export const DATABASE_TEST_SUITE = 'distribution/lib/Standard/Database_Test_Suite'

/**
 * A spec line that decides by the backend's name: a test of the group prefix (`prefix ==`,
 * `prefix.contains …`), of a group's name, of the dialect's name, or of `backend.name`.
 */
const BACKEND_NAME_TEST =
  /\bprefix\s*(?:==|!=|\.)|\bgroup_builder\s*\.\s*name\b|\bdialect_name\b|\bbackend\s*\.\s*name\b/

/** An Enso text literal, which the rule blanks out before it looks at a line. */
const ENSO_TEXT_LITERAL = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g

/**
 * A top-level import of a standard library or of a test project. An indented one is an example in
 * a doc comment and does not count.
 */
const ENSO_IMPORT = /^(?:from|import)\s+(?:Standard\.(\w+)|enso_dev\.(\w+))/gm

/** The standard libraries every project gets; the others declare `public-types:`. */
export const CORE_LIBRARIES = ['Base', 'Database', 'Table', 'Test', 'Visualization']

/**
 * A top-level export of `Main.enso`: `export a.b.C`, `export a.b.C as D` or `from a.b export C, D`.
 * Indented lines are examples in doc comments and do not count.
 */
const ENSO_EXPORT =
  /^(?:export\s+(?:[\w.]*\.)?(\w+)(?:\s+as\s+(\w+))?|from\s+[\w.]+\s+export\s+([\w, ]+?))\s*$/gm

/** The capitalised names a `Main.enso` exports: what its library declares in `public-types:`. */
export function exportedTypes(mainSource) {
  const names = new Set()
  for (const [, last, alias, list] of mainSource.matchAll(ENSO_EXPORT)) {
    const exported = list != null ? list.split(',').map((name) => name.trim()) : [alias ?? last]
    for (const name of exported) if (/^[A-Z]/.test(name)) names.add(name)
  }
  return [...names].sort()
}

/**
 * The types a `Main.enso` exports whose own doc comment says `private: true`: a reader can name them
 * and finds no help for them. `readModule` gives the source of a module by its path under `src/`.
 */
export function privateExportedTypes(mainSource, readModule) {
  const exports = []
  for (const line of mainSource.split(/\r?\n/)) {
    const single = /^export\s+project\.([\w.]+)\.(\w+)(?:\s+as\s+\w+)?\s*$/.exec(line)
    if (single) exports.push([single[1], single[2]])
    const list = /^from\s+project\.([\w.]+)\s+export\s+([\w, ]+?)\s*$/.exec(line)
    if (list) for (const name of list[2].split(',')) exports.push([list[1], name.trim()])
  }
  return exports
    .filter(([module, name]) => {
      const lines = readModule(module.split('.'))?.split(/\r?\n/) ?? []
      const at = lines.findIndex((line) => new RegExp(`^type ${name}( |$)`).test(line))
      // its doc comment: the lines above, up to the `##` that starts it
      for (let i = at - 1, isPrivate = false; at >= 0 && i >= 0; i--) {
        isPrivate ||= lines[i].trim() === 'private: true'
        if (lines[i].startsWith('##')) return isPrivate
        if (lines[i].trim() !== '' && !/^[\s@]/.test(lines[i])) break
      }
      return false
    })
    .map(([, name]) => name)
}

/**
 * The top-level exports of a `Main.enso` that `exportedTypes` cannot read, as `<line>: <reason>`:
 * `export all` (the names it exports are not in the source), a list split over several lines
 * (only the first would be read), and any other form. Without this they would be skipped, and a
 * library could export a type its `public-types:` does not list.
 */
export function unreadableExports(mainSource) {
  const lines = mainSource.split('\n')
  const problems = []
  lines.forEach((line, i) => {
    if (!/^(?:export\s|from\s+\S+\s+export\b)/.test(line)) return
    const continued = line.trimEnd().endsWith(',') || /^\s+[^\s#]/.test(lines[i + 1] ?? '')
    if (/\bexport\s+all\b/.test(line)) {
      problems.push(`${i + 1}: \`export all\` (list the exported names)`)
    } else if (continued) {
      problems.push(`${i + 1}: an export list split over several lines (keep it on one line)`)
    } else if (!new RegExp(ENSO_EXPORT.source).test(line)) {
      problems.push(`${i + 1}: an export the check cannot read`)
    }
  })
  return problems
}

/** Every `.ts` file under `dir`, as paths relative to `base` with `/` separators. */
function typeScriptFiles(dir, base) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return typeScriptFiles(full, base)
    return entry.name.endsWith('.ts') ? [path.relative(base, full).split(path.sep).join('/')] : []
  })
}

/**
 * `tools/build-scripts`: its `package.json` scripts and its `src/**\/*.ts` sources (paths relative
 * to the package), or `null` when the package does not exist.
 */
function loadBuildScripts(root) {
  const dir = path.join(root, BUILD_SCRIPTS)
  const manifest = path.join(dir, 'package.json')
  if (!existsSync(manifest)) return null
  const scripts = JSON.parse(readFileSync(manifest, 'utf8')).scripts ?? {}
  const sources = {}
  for (const file of typeScriptFiles(path.join(dir, 'src'), dir)) {
    sources[file] = readFileSync(path.join(dir, file), 'utf8')
  }
  return { scripts, sources }
}

/** The names of the directories in `dir`, sorted; none when it does not exist. */
function subdirectories(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

/** Every `.enso` file under `dir`. */
function ensoFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return ensoFiles(full)
    return entry.name.endsWith('.enso') ? [full] : []
  })
}

/** The libraries and the test projects that the `.enso` files under `dir` import, but `self`. */
function ensoImports(dir, self) {
  const libraries = new Set()
  const tests = new Set()
  for (const file of ensoFiles(dir)) {
    for (const [, library, project] of readFileSync(file, 'utf8').matchAll(ENSO_IMPORT)) {
      if (library != null && library !== self) libraries.add(library)
      if (project != null && project !== self) tests.add(project)
    }
  }
  return { libraries: [...libraries].sort(), tests: [...tests].sort() }
}

/** The `.enso` sources of the database test suite, by path relative to `root`, with `/`. */
function loadSuiteSources(root) {
  const sources = {}
  for (const file of ensoFiles(path.join(root, DATABASE_TEST_SUITE))) {
    sources[path.relative(root, file).split(path.sep).join('/')] = readFileSync(file, 'utf8')
  }
  return sources
}

/**
 * What `checkStdlibTestMap` compares the map with: the libraries under
 * `distribution/lib/Standard` (their first version directory with a `package.yaml`), the
 * `std-bits` directories and the `test/*_Tests` projects with a `package.yaml`, the last as
 * `tools/build-scripts`' `discoverProjects` finds them.
 */
function loadStdlib(root) {
  const mapFile = path.join(root, STDLIB_TEST_MAP)
  const map = existsSync(mapFile) ? parse(readFileSync(mapFile, 'utf8')) : null
  const standard = path.join(root, 'distribution', 'lib', 'Standard')
  const libraries = {}
  const publicTypes = {}
  for (const name of subdirectories(standard)) {
    const version = subdirectories(path.join(standard, name)).find((dir) =>
      existsSync(path.join(standard, name, dir, 'package.yaml')),
    )
    libraries[name] =
      version == null ? [] : ensoImports(path.join(standard, name, version, 'src'), name).libraries
    const dir = version == null ? null : path.join(standard, name, version)
    const main = dir == null ? null : path.join(dir, 'src', 'Main.enso')
    const mainSource = main != null && existsSync(main) ? readFileSync(main, 'utf8') : ''
    publicTypes[name] =
      dir == null ?
        null
      : {
          declared: parse(readFileSync(path.join(dir, 'package.yaml'), 'utf8'))?.['public-types'],
          exported: exportedTypes(mainSource),
          documentedPrivate: privateExportedTypes(mainSource, (module) => {
            const file = `${path.join(dir, 'src', ...module)}.enso`
            return existsSync(file) ? readFileSync(file, 'utf8') : null
          }),
          unreadable: unreadableExports(mainSource),
          source: path.posix.join('distribution/lib/Standard', name, version, 'package.yaml'),
          mainSource: path.posix.join('distribution/lib/Standard', name, version, 'src/Main.enso'),
        }
  }
  const testDir = path.join(root, 'test')
  const testProjects = {}
  for (const name of subdirectories(testDir)) {
    if (!name.endsWith('_Tests') || !existsSync(path.join(testDir, name, 'package.yaml'))) continue
    testProjects[name] = ensoImports(path.join(testDir, name, 'src'), name)
  }
  return {
    map,
    libraries,
    publicTypes,
    stdBits: subdirectories(path.join(root, 'std-bits')),
    testProjects,
  }
}

/**
 * Loads every workflow and every local composite action under `root/.github`, the `ROOT_FILES`
 * (`null` when absent), `tools/build-scripts` (`null` when absent) and the standard library test
 * map with what it describes.
 */
export function loadRepo(root) {
  const read = (file) => {
    const text = readFileSync(file, 'utf8')
    return { text, doc: parse(text) }
  }
  const workflows = {}
  const workflowsDir = path.join(root, '.github', 'workflows')
  for (const file of readdirSync(workflowsDir).sort()) {
    if (/\.ya?ml$/.test(file)) workflows[file] = read(path.join(workflowsDir, file))
  }
  const actions = {}
  const actionsDir = path.join(root, '.github', 'actions')
  if (existsSync(actionsDir)) {
    for (const name of readdirSync(actionsDir).sort()) {
      const file = path.join(actionsDir, name, 'action.yml')
      if (existsSync(file)) actions[name] = read(file)
    }
  }
  const files = {}
  for (const file of ROOT_FILES) {
    const target = path.join(root, file)
    files[file] = existsSync(target) ? readFileSync(target, 'utf8') : null
  }
  return {
    workflows,
    actions,
    files,
    buildScripts: loadBuildScripts(root),
    stdlib: loadStdlib(root),
    suiteSources: loadSuiteSources(root),
  }
}

function triggers(doc) {
  const on = doc?.on
  if (typeof on === 'string') return { [on]: null }
  if (Array.isArray(on)) return Object.fromEntries(on.map((event) => [event, null]))
  return on ?? {}
}

const MATRIX_EXPRESSION = /^\s*\$\{\{\s*matrix\.([\w-]+)\s*\}\}\s*$/

/**
 * What `${{ matrix.<key> }}` can be in `job`, from its `strategy.matrix` (a key of the matrix, and
 * the `include` entries), or `null` when it cannot be read: no such matrix, a matrix computed with
 * `fromJSON`, or a leg that does not define the key.
 */
function matrixValues(job, key) {
  const matrix = job?.strategy?.matrix
  if (matrix == null || typeof matrix !== 'object' || Array.isArray(matrix)) return null
  const include = matrix.include ?? []
  if (!Array.isArray(include)) return null
  const entries = include.filter((entry) => entry != null && typeof entry === 'object')
  const base = key !== 'include' && key !== 'exclude' && Array.isArray(matrix[key]) ? matrix[key] : null
  if (base == null && (entries.length === 0 || entries.some((entry) => !(key in entry)))) return null
  return [...(base ?? []), ...entries.filter((entry) => key in entry).map((entry) => entry[key])]
}

/**
 * The values of one `runs-on` / `with` value of `job`: a `${{ matrix.<key> }}` is read from the
 * job's matrix (`null` when it cannot be), any other value stands for itself. Nested lists are
 * flattened, so a leg's runner may be a list of labels.
 */
function resolveMatrix(job, value) {
  const key = typeof value === 'string' ? MATRIX_EXPRESSION.exec(value)?.[1] : undefined
  if (key === undefined) return [value].flat(Infinity)
  return matrixValues(job, key)?.flat(Infinity) ?? null
}

/** Every label `runs-on` can take, over all the legs of a matrix (the unreadable ones left out). */
const runsOnLabels = (job) =>
  [job?.['runs-on'] ?? []]
    .flat()
    .flatMap((label) => resolveMatrix(job, label) ?? [])
    .map(String)
const isMacos = (job) => runsOnLabels(job).some((label) => /^macos/i.test(label))
const isWindowsOnly = (job) =>
  runsOnLabels(job).length > 0 && runsOnLabels(job).every((label) => /^windows/i.test(label))

/** A file under `SPEC_PATHS`, to ask whether a `paths` filter would start a workflow for it. */
const SAMPLE_SPEC = 'docs/superpowers/specs/sample.md'

/**
 * Whether a GitHub Actions filter pattern matches `file`, by the documented filter pattern cheat
 * sheet: `*` zero or more characters but not `/`, `**` zero or more of any character (`**\/` also
 * matches none), `?` zero or one of the preceding character, `+` one or more of the preceding
 * character, `[…]` one character of a set or range. Braces and every other character are literal,
 * and so is a `[` with no closing `]`. A `?` or `+` with nothing before it is literal too.
 */
export function globMatches(pattern, file) {
  const atoms = []
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    const last = atoms.at(-1)
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        i++
        if (pattern[i + 1] === '/') {
          i++
          atoms.push({ re: '(?:.*/)?', single: false })
        } else {
          atoms.push({ re: '.*', single: false })
        }
      } else {
        atoms.push({ re: '[^/]*', single: false })
      }
    } else if ((c === '?' || c === '+') && last?.single) {
      last.re += c
      last.single = false
    } else if (c === '[' && pattern.indexOf(']', i + 2) > i) {
      const end = pattern.indexOf(']', i + 2)
      const set = pattern.slice(i + 1, end).replace(/[\\^[\]]/g, '\\$&')
      atoms.push({ re: `[${set}]`, single: true })
      i = end
    } else {
      atoms.push({ re: escape(c), single: true })
    }
  }
  try {
    return new RegExp(`^${atoms.map((atom) => atom.re).join('')}$`).test(file)
  } catch {
    throw new Error(`cannot read the filter pattern \`${pattern}\` as a glob`)
  }
}

/**
 * Whether a `paths` / `paths-ignore` list selects `file`: a pattern matching includes it and a
 * later `!` pattern that matches excludes it again (a `!` before any match does nothing).
 */
export function pathsMatch(patterns, file) {
  let matched = false
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matched && globMatches(pattern.slice(1), file)) matched = false
    } else if (globMatches(pattern, file)) {
      matched = true
    }
  }
  return matched
}

/**
 * Every `pull_request` trigger ignores specs and plans (CLAUDE.md, "PR CI skips ..."): its
 * `paths-ignore` globs match a spec file, or its `paths` whitelist does not (a `'**'` would).
 */
export function checkPullRequestsIgnoreSpecs({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    const on = triggers(doc)
    for (const event of ['pull_request', 'pull_request_target']) {
      if (!(event in on)) continue
      const filter = on[event] ?? {}
      const ignored = filter['paths-ignore'] ?? []
      const only = filter.paths
      let ignoresSpecs
      try {
        ignoresSpecs =
          pathsMatch(ignored.map(String), SAMPLE_SPEC) ||
          (Array.isArray(only) && !pathsMatch(only.map(String), SAMPLE_SPEC))
      } catch (error) {
        problems.push(`${file}: its \`${event}\` trigger: ${error.message}`)
        continue
      }
      if (!ignoresSpecs) {
        problems.push(`${file}: its \`${event}\` trigger lacks \`paths-ignore: ["${SPEC_PATHS}"]\``)
      }
    }
  }
  return problems
}

/**
 * `actions/setup-node` caches the package manager's store by default (v5, from `packageManager`),
 * which needs `pnpm` on the PATH. A `setup-node` step that runs before `pnpm/action-setup` must
 * turn that off (the generator's `setup_node_steps_disable_package_manager_cache`).
 */
export function checkSetupNodeCache({ workflows, actions }) {
  const problems = []
  let checked = 0
  const check = (where, steps) => {
    let pnpmReady = false
    for (const step of steps ?? []) {
      const uses = String(step?.uses ?? '')
      if (uses.startsWith('pnpm/action-setup@')) pnpmReady = true
      if (!uses.startsWith('actions/setup-node@') || pnpmReady) continue
      checked++
      const cache = step.with?.['package-manager-cache']
      if (cache !== false && cache !== 'false') {
        problems.push(
          `${where}: \`${step.name ?? uses}\` runs before pnpm is set up, so it needs \`package-manager-cache: false\``,
        )
      }
    }
  }
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) check(`${file} › ${id}`, job?.steps)
  }
  for (const [name, { doc }] of Object.entries(actions)) {
    check(`.github/actions/${name}`, doc?.runs?.steps)
  }
  if (checked === 0) problems.push('no `setup-node` step runs before pnpm is set up: nothing was checked')
  return problems
}

const RELEASE_FORBIDDEN = [
  'deploy-runtime',
  'dispatch-build-image',
  'upload-backend',
  'ARTEFACT_S3',
  'ECR_PUSH',
  'CI_PRIVATE_TOKEN',
  'Download Edition File',
  '--backend-source release',
]
const RELEASE_REQUIRED = [
  'run release create-draft',
  'run release upload-ide',
  'run release publish',
  'run release update-latest-version',
  'ENSO_BUILD_UPDATE_INFO',
]
/**
 * The workflow token, the self-hosted Mac's status check, and the macOS signing and notarization
 * secrets electron-builder reads (Note [Signing The Installers] in `release.yml`). The fork ships
 * without Sentry (build simplification, Phase 4).
 */
const RELEASE_SECRETS = new Set([
  'GITHUB_TOKEN',
  'RUNNER_STATUS_TOKEN',
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'APPLEID',
  'APPLEIDPASS',
  'APPLETEAMID',
])

/** Releases are IDE-only GitHub releases and need no cloud secrets (`release_is_ide_only_...`). */
export function checkReleaseIsIdeOnly({ workflows }) {
  const release = workflows['release.yml']
  if (!release) return ['release.yml: missing']
  const problems = []
  for (const text of RELEASE_FORBIDDEN) {
    if (release.text.includes(text)) problems.push(`release.yml: still contains \`${text}\``)
  }
  for (const text of RELEASE_REQUIRED) {
    if (!release.text.includes(text)) problems.push(`release.yml: lacks \`${text}\``)
  }
  const secrets = new Set([...release.text.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))
  for (const secret of secrets) {
    if (!RELEASE_SECRETS.has(secret)) problems.push(`release.yml: reads secret \`${secret}\``)
  }
  return problems
}

/** The macOS jobs of `release.yml`: the Mac builds the backend and the IDE, nothing else. */
const MACOS_RELEASE_JOBS = ['build-backend-macos', 'upload-ide-macos']

/**
 * The macOS jobs of `release.yml` are required (#258): a release without the `.dmg` is not worth
 * making, so no job may set `continue-on-error` (a failed Mac build then fails the release and
 * `publish-release` does not run), and the runner check must fail, not skip, when the Mac is
 * offline.
 */
export function checkMacosReleaseJobsAreRequired({ workflows }) {
  const jobs = Object.entries(workflows['release.yml']?.doc?.jobs ?? {})
  const problems = []
  for (const [id, job] of jobs) {
    if (job?.['continue-on-error'] === true) {
      problems.push(
        `release.yml › ${id}: must not set \`continue-on-error\` (the macOS jobs are required)`,
      )
    }
    if (id === 'check-the-mac-os-runner') {
      const script = (job?.steps ?? []).map((step) => String(step?.run ?? '')).join(' ')
      if (!/wait-for-macos-runner\.sh\s+\d+\s+fail/.test(script)) {
        problems.push(`release.yml › ${id}: must run \`wait-for-macos-runner.sh <minutes> fail\``)
      }
    }
  }
  const macosIds = jobs.filter(([, job]) => isMacos(job)).map(([id]) => id)
  for (const required of MACOS_RELEASE_JOBS) {
    if (!macosIds.includes(required)) problems.push(`release.yml: has no macOS job \`${required}\``)
  }
  for (const id of macosIds) {
    if (!MACOS_RELEASE_JOBS.includes(id)) problems.push(`release.yml › ${id}: unexpected macOS job`)
  }
  return problems
}

/** A job that calls a reusable workflow for macOS (`with: { os: macos }`). */
const isMacosCaller = (job) => (resolveMatrix(job, job?.with?.os) ?? []).includes('macos')

/**
 * The jobs of `file` that run on the Mac, or call a workflow for it, but do not wait for
 * `check-the-mac-os-runner` and run only when it reports the Mac online.
 */
function ungatedMacosJobs(file, jobs) {
  const problems = []
  const macos = (job) => isMacos(job) || isMacosCaller(job)
  if (!('check-the-mac-os-runner' in jobs) && Object.values(jobs).some(macos)) {
    problems.push(`${file}: has macOS jobs but no \`check-the-mac-os-runner\` gate job`)
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (!macos(job)) continue
    const needs = [job.needs ?? []].flat()
    if (
      !needs.includes('check-the-mac-os-runner') ||
      !String(job.if ?? '').includes('outputs.online')
    ) {
      problems.push(
        `${file} › ${id}: a macOS job must need \`check-the-mac-os-runner\` and run only when it reports the Mac online`,
      )
    }
  }
  return problems
}

/**
 * What `publish-release`'s `if` must test: the `publish` input (a release can stop at a checked
 * draft), and every job's result, macOS's included.
 */
const PUBLISH_REQUIRES = [
  'inputs.publish',
  "needs.draft-release.result == 'success'",
  "needs.license-check.result == 'success'",
  "needs.upload-ide.result == 'success'",
  "needs.upload-ide-macos.result == 'success'",
]

/**
 * With the self-hosted Mac (#288), every macOS job waits for `check-the-mac-os-runner` and is
 * skipped while the Mac is offline. The nightly checks go ahead without it; the release publishes
 * only when the macOS jobs succeeded (#258). The latest-version update
 * tests the publish job's result itself: by default a job is skipped when any job before it
 * failed, a macOS one included.
 */
export function checkMacosJobsAreGated({ workflows }) {
  const problems = []
  const nightly = workflows['engine-checks-nightly.yml']?.doc?.jobs
  if (nightly) {
    if (!Object.values(nightly).some(isMacosCaller)) {
      problems.push('engine-checks-nightly.yml: has no job that runs the platform checks on macOS')
    }
    problems.push(...ungatedMacosJobs('engine-checks-nightly.yml', nightly))
  }
  const release = workflows['release.yml']?.doc?.jobs
  if (!release) return problems
  problems.push(...ungatedMacosJobs('release.yml', release))
  const publish = release['publish-release']
  if (!publish) return [...problems, 'release.yml: has no `publish-release` job']
  const condition = String(publish.if ?? '')
  if (![publish.needs ?? []].flat().includes('upload-ide-macos')) {
    problems.push('release.yml › publish-release: must still need the macOS IDE upload')
  }
  for (const required of PUBLISH_REQUIRES) {
    if (!condition.includes(required)) {
      problems.push(`release.yml › publish-release: its \`if\` lacks \`${required}\``)
    }
  }
  const update = release['update-latest-release-version']
  if (!update) return [...problems, 'release.yml: has no `update-latest-release-version` job']
  if (!String(update.if ?? '').includes("needs.publish-release.result == 'success'")) {
    problems.push(
      "release.yml › update-latest-release-version: its `if` must test `needs.publish-release.result == 'success'`",
    )
  }
  return problems
}

/**
 * The suites `macos-checks.yml` runs on `inputs.libraries`, as the retired build CLI did on the
 * Mac.
 */
const MACOS_LIBRARY_SUITES = ['standard-library', 'std-aws']

/**
 * `macos-checks.yml` (#288) runs only what its inputs ask for (`macos_checks_run_only_...`): it is
 * one call of `engine-checks-platform.yml` on the self-hosted Mac, which always builds the engine
 * distribution, runs the JVM tests on `inputs.engine`, and the two library suites on
 * `inputs.libraries` (else none, `[]`).
 */
export function checkMacosChecksRunWhatIsRequested({ workflows }) {
  const jobs = workflows['macos-checks.yml']?.doc?.jobs
  if (!jobs) return []
  const entries = Object.entries(jobs)
  if (entries.length !== 1) {
    return ['macos-checks.yml: must be one call of `engine-checks-platform.yml`']
  }
  const [[id, job]] = entries
  const where = `macos-checks.yml › ${id}`
  const problems = []
  if (job?.uses !== './.github/workflows/engine-checks-platform.yml') {
    problems.push(`${where}: must call \`engine-checks-platform.yml\``)
  }
  if (job?.if !== undefined) {
    problems.push(`${where}: the engine distribution must always be built`)
  }
  const inputs = job?.with ?? {}
  const runner = String(inputs.runner ?? '')
  if (!isMacosCaller(job) || !runner.includes('self-hosted') || !runner.includes('macOS')) {
    problems.push(`${where}: must run on the self-hosted Mac`)
  }
  if (String(inputs['jvm-tests'] ?? '').replace(/\s/g, '') !== '${{inputs.engine}}') {
    problems.push(`${where}: \`jvm-tests\` must be \`inputs.engine\``)
  }
  const suites = String(inputs['stdlib-suites'] ?? '').trim()
  const named = [...suites.matchAll(/"suite":\s*"([^"]+)"/g)].map((match) => match[1])
  if (
    !/^\$\{\{\s*inputs\.libraries\s*&&/.test(suites) ||
    !/\|\|\s*'\[\]'\s*\}\}$/.test(suites) ||
    named.join() !== MACOS_LIBRARY_SUITES.join()
  ) {
    problems.push(
      `${where}: \`stdlib-suites\` must be ${MACOS_LIBRARY_SUITES.join(', ')} on \`inputs.libraries\`, else \`[]\``,
    )
  }
  return problems
}

const IDE_FORBIDDEN = [
  'ENSO_TEST_USER',
  'ENSO_CLOUD_TEST_ACCOUNT',
  '.enso/credentials',
  'playwright/.auth',
  'MAPBOX',
]

/**
 * The IDE is local-only: packaging and the GUI end-to-end job need no Enso Cloud account
 * (`ide_jobs_need_no_cloud_account`).
 */
export function checkIdePackagingNeedsNoCloudAccount({ workflows }) {
  const problems = []
  for (const file of ['ide-packaging.yml', 'gui-checks.yml']) {
    const workflow = workflows[file]
    if (!workflow) {
      problems.push(`${file}: missing`)
      continue
    }
    for (const text of IDE_FORBIDDEN) {
      if (workflow.text.includes(text)) problems.push(`${file}: mentions \`${text}\``)
    }
  }
  return problems
}

/**
 * Windows packaging installs, starts and uninstalls the installer after uploading it, and only on
 * Windows (`windows_packaging_smoke_tests_the_installer`, #251).
 */
export function checkWindowsInstallerSmokeTest({ workflows }) {
  const jobs = Object.entries(workflows['ide-packaging.yml']?.doc?.jobs ?? {})
  const problems = []
  let found = false
  for (const [id, job] of jobs) {
    const steps = job?.steps ?? []
    steps.forEach((step, index) => {
      if (!String(step?.run ?? '').includes('tools/ci/windows-installer-smoke.ps1')) return
      found = true
      if (!/windows/i.test(String(step.if ?? '')) && !isWindowsOnly(job)) {
        problems.push(
          `ide-packaging.yml › ${id}: the installer smoke test must run only on Windows`,
        )
      }
      if (
        !steps
          .slice(0, index)
          .some((earlier) => String(earlier?.name ?? '').startsWith('Upload ide'))
      ) {
        problems.push(
          `ide-packaging.yml › ${id}: the installer must be uploaded before it is smoke-tested`,
        )
      }
    })
  }
  if (!found) problems.push('ide-packaging.yml: no step runs tools/ci/windows-installer-smoke.ps1')
  return problems
}

/**
 * `.github/actions/setup-jvm` installs the versions pinned under `toolchain:` in
 * `build-config.yaml`, read by `readToolchainPins` (`toolchain-pins.mjs`) exactly as its awk does.
 * sbt enforces its own copies (`Running on GraalVM version X. Expected GraalVM version Y.`, the
 * `flatc` version check, `sbt.version`), so each pin must equal the build's: `graalvm` the
 * release (`graalMavenPackagesVersion`), `graalvm-jdk` the JDK (`graalVersion`), `graalpy`
 * `graalPyVersion`. They are compared as text, so a five-part innovation version
 * (`25.5.5.0.3`) needs nothing special. A pin is a bare version: `setup-jvm` reads it with awk,
 * which does not unquote.
 */
export function checkToolchainPins({ files }) {
  const config = files?.['build-config.yaml']
  if (config == null) return ['build-config.yaml: missing']
  const toolchain = readToolchainPins(config)
  const problems = []
  const reported = new Set()
  for (const { pin, name, file, pattern } of TOOLCHAIN_PINS) {
    const pinned = toolchain[pin]
    if (reported.has(pin)) {
      // Already reported as missing or malformed.
    } else if (!pinned) {
      problems.push(`build-config.yaml: no \`toolchain.${pin}\` pin`)
      reported.add(pin)
    } else if (!/^[0-9][^\s"']*$/.test(pinned)) {
      problems.push(
        `build-config.yaml: \`toolchain.${pin}\` must be a bare version (setup-jvm reads it with awk), not ${pinned}`,
      )
      reported.add(pin)
    }
    if (reported.has(pin)) continue
    const found = files[file]?.match(pattern)?.[1]
    if (found == null) {
      problems.push(`${file}: no \`${name}\` found`)
    } else if (pinned !== found) {
      problems.push(
        `build-config.yaml: \`toolchain.${pin}\` is ${pinned}, but \`${name}\` in ${file} is ${found}`,
      )
    }
  }
  return problems
}

/**
 * The `native_libs.json` test fixtures list the native libraries inside GraalVM's Truffle jars and
 * are keyed by jar name (`component/truffle-api-<version>.jar`). Jars carry the GraalVM release's
 * Maven version, which on the innovation line is not the JDK's. A GraalVM bump that leaves them
 * behind fails only in the Standard Library test jobs, ~20 minutes in. So every key must name the
 * `graalMavenPackagesVersion` in `project/Dependencies.scala`, and there must be a `truffle-api`
 * key.
 */
export function checkNativeLibsFixtures({ files }) {
  const { name, pattern } = GRAALVM_RELEASE_PIN
  const release = files?.['project/Dependencies.scala']?.match(pattern)?.[1]
  if (release == null) return [`project/Dependencies.scala: no \`${name}\` found`]
  const problems = []
  for (const file of NATIVE_LIBS_FILES) {
    let keys
    try {
      keys = Object.keys(JSON.parse(files[file]))
    } catch {
      problems.push(`${file}: missing or not a JSON object`)
      continue
    }
    for (const key of keys) {
      const version = key.match(/-(\d[^/]*)\.jar$/)?.[1]
      if (version !== release) {
        problems.push(
          `${file}: \`${key}\` is not for \`${name}\` ${release} in project/Dependencies.scala`,
        )
      }
    }
    if (!keys.some((key) => key.includes('/truffle-api-'))) {
      problems.push(`${file}: no \`component/truffle-api-${release}.jar\` key`)
    }
  }
  return problems
}

// An inline `VAR=value ` assignment before a command.
const ASSIGN = String.raw`[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+`
// A wrapper's option or argument: `-x`, `--x=y`, a number or duration (`10`, `90m`), a quoted
// string, or an assignment (`env A=1`).
const WRAPPER_ARG = String.raw`(?:-\S+|\d+[smhd]?|"[^"]*"|'[^']*'|[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*))`
// A command that runs the rest of the line as a command. Not `command`: `command -v sbt` only asks.
const WRAPPER = String.raw`(?:time|timeout|nice|nohup|env|xvfb-run|stdbuf|exec|sudo)(?:\s+${WRAPPER_ARG})*\s+`
// Where a command starts: a line, after `;`, `&`, `|`, `(`, `{`, a backquote, `!`, `$(`, or a
// shell keyword.
const START = String.raw`(?:^|[;&|({\x60!]|\$\(|\b(?:then|do|else|if|elif|while|until)\s)`
// `sbt`, `sbt.bat` or `sbt.cmd`, perhaps behind a path (`./sbt`, `"$SBT_HOME/bin/sbt"`), perhaps
// quoted, and followed by the end of the command word.
const SBT_WORD = String.raw`"?(?:[^\s;&|()'"\x60]*[\\/])?sbt(?:\.bat|\.cmd)?"?(?=\s|$|[;&|)\x60])`

/**
 * A script line that calls `sbt` itself, as a command: at a command's start, optionally after
 * PowerShell's `&`, inline `VAR=value` assignments (`LC_ALL=C.UTF-8 sbt …`, the shape of the
 * retired build CLI's own call), wrappers (`timeout 90m`, `time`, `nice -n 10`, `env A=1`,
 * `xvfb-run -a`, …) and `cmd /c`. An argument named `sbt` is not a call: neither the retired build
 * CLI's `backend sbt` (the retired build CLI provisions sbt) nor `command -v sbt`.
 */
export const SBT_CALL = new RegExp(
  String.raw`${START}\s*(?:&\s*)?(?:${ASSIGN})*(?:${WRAPPER})*(?:cmd(?:\.exe)?\s+\/c\s+)?${SBT_WORD}`,
  'im',
)

/** A script handed to a shell: `bash -c "…"`, `sh -lc '…'`, `pwsh -Command "…"`. */
const SHELL_C =
  /\b(?:ba|z)?sh(?:\.exe)?\s+(?:-\w+\s+)*-\w*c\w*\s+(?:"([^"]*)"|'([^']*)')|\b(?:pwsh|powershell)(?:\.exe)?\s+(?:-\w+\s+)*-(?:c|Command)\s+(?:"([^"]*)"|'([^']*)')/gi

/** A `tools/build-scripts` command run from a workflow: `corepack pnpm --filter build-scripts run <command>`. */
const BUILD_SCRIPTS_RUN =
  /\bpnpm\b[^\n;&|]*?(?:--filter[= ]|-F\s*)build-scripts\b[^\n;&|]*?\brun\s+([\w:-]+)/g

/**
 * A `tools/build-scripts` source run with plain node, as its package scripts run it:
 * `node tools/build-scripts/src/commands/<command>.ts`, after any node options. Captures the path
 * within the package (`src/commands/<command>.ts`).
 */
const BUILD_SCRIPTS_NODE =
  /\bnode(?:\.exe)?\s+(?:-[-\w]+(?:=\S+)?\s+)*(?:\S*\/)?tools\/build-scripts\/(src\/[^\s'"`;&|]+\.ts)\b/g

/** The one module in `tools/build-scripts` that may start sbt. */
export const BUILD_SCRIPTS_SBT_HELPER = 'src/lib/sbt.ts'

/** A relative import or re-export in a TypeScript source: `from './x.ts'`, `import('./x.ts')`. */
const RELATIVE_IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]|\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g

/**
 * A direct spawn of sbt: `spawn('sbt', …)`, `execFileSync("sbt.bat", …)`, `invocation('sbt', …)`
 * (`src/lib/repo.ts`' shell decision, which `src/lib/sbt.ts` itself uses) and the like.
 */
const SPAWNS_SBT =
  /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|capture|runInherited|invocation)\s*\(\s*['"`]sbt(?:\.bat|\.cmd)?['"`]/

/**
 * The `tools/build-scripts` commands that start sbt: those whose script (`node src/….ts`) reaches
 * `src/lib/sbt.ts` through relative imports. `checkBuildScriptsSpawnSbtThroughHelper` makes that
 * module the only way to start sbt, so this cannot miss one that starts sbt by name.
 */
export function buildScriptsSbtCommands(buildScripts) {
  const commands = new Set()
  if (buildScripts == null) return commands
  const reachesSbt = sbtReacher(buildScripts.sources)
  for (const [name, command] of Object.entries(buildScripts.scripts)) {
    const entry = String(command).match(/\bnode\s+(src\/\S+\.ts)\b/)?.[1]
    if (entry != null && reachesSbt(entry)) commands.add(name)
  }
  return commands
}

/**
 * The `tools/build-scripts` sources (`src/….ts`) that reach `src/lib/sbt.ts` through relative
 * imports: a step that runs one with plain node (`node tools/build-scripts/src/commands/<x>.ts`)
 * starts sbt, as the package script for it would.
 */
export function buildScriptsSbtEntries(buildScripts) {
  if (buildScripts == null) return new Set()
  const reachesSbt = sbtReacher(buildScripts.sources)
  return new Set(Object.keys(buildScripts.sources).filter((file) => reachesSbt(file)))
}

/** Whether a source in `sources` reaches `src/lib/sbt.ts` through relative imports. */
function sbtReacher(sources) {
  const reachesSbt = (file, seen) => {
    if (file === BUILD_SCRIPTS_SBT_HELPER) return true
    if (seen.has(file) || sources[file] == null) return false
    seen.add(file)
    for (const match of sources[file].matchAll(RELATIVE_IMPORT)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1] ?? match[2]))
      if (reachesSbt(target, seen)) return true
    }
    return false
  }
  return (file) => reachesSbt(file, new Set())
}

/**
 * Whether a `run:` script calls sbt: directly (`SBT_CALL`), inside a `bash -c`/`pwsh -Command`
 * script, through a `tools/build-scripts` command in `sbtCommands`, or by running one of the
 * package's sources in `sbtEntries` with plain node.
 *
 * The recognised wrappers are a closed list (see `SBT_CALL`). Shapes it does not see: sbt behind a
 * variable used as the command (`$SBT_CALL compile`), a line continuation after an assignment or
 * wrapper, `xargs sbt`, and `/usr/bin/env sbt`.
 */
export function callsSbt(script, sbtCommands = new Set(), sbtEntries = new Set()) {
  if (SBT_CALL.test(script)) return true
  for (const match of script.matchAll(SHELL_C)) {
    const inner = match[1] ?? match[2] ?? match[3] ?? match[4]
    if (inner != null && callsSbt(inner, sbtCommands, sbtEntries)) return true
  }
  for (const match of script.matchAll(BUILD_SCRIPTS_RUN)) {
    if (sbtCommands.has(match[1])) return true
  }
  for (const match of script.matchAll(BUILD_SCRIPTS_NODE)) {
    if (sbtEntries.has(match[1])) return true
  }
  return false
}

/**
 * In `tools/build-scripts`, only `src/lib/sbt.ts` starts sbt. That is what lets the workflow
 * policy see which commands need `setup-jvm` (`buildScriptsSbtCommands`). Unit tests
 * (`*.test.ts`) are exempt: no command imports them, and `src/lib/repo.test.ts` checks the command
 * line `invocation('sbt', …)` builds without starting it.
 */
export function checkBuildScriptsSpawnSbtThroughHelper({ buildScripts = null }) {
  if (buildScripts == null) return []
  return Object.entries(buildScripts.sources)
    .filter(
      ([file, text]) =>
        file !== BUILD_SCRIPTS_SBT_HELPER && !file.endsWith('.test.ts') && SPAWNS_SBT.test(text),
    )
    .map(
      ([file]) =>
        `${BUILD_SCRIPTS}/${file}: starts sbt itself; use \`${BUILD_SCRIPTS_SBT_HELPER}\`, so the workflow policy sees it`,
    )
}

/** The local composite action a step uses (`./.github/actions/<name>`), or `null`. */
const localAction = (step) =>
  String(step?.uses ?? '').match(/^\.\/\.github\/actions\/([^/@]+)$/)?.[1] ?? null

/**
 * Whether running `steps` calls sbt before `setup-jvm`: directly, or through a local composite
 * action that itself does. `seen` guards against an action that uses itself.
 */
function sbtBeforeSetupJvm(steps, actions, sbt, seen = new Set()) {
  const late = []
  let ready = false
  // A `setup-jvm` with an `if:` may be skipped: it covers only the steps under the same condition.
  const readyUnder = new Set()
  const condition = (step) => String(step?.if ?? '').trim()
  for (const step of steps ?? []) {
    const action = localAction(step)
    if (action === 'setup-jvm') {
      if (step.if === undefined) ready = true
      else readyUnder.add(condition(step))
      continue
    }
    let runs = callsSbt(String(step?.run ?? ''), sbt.commands, sbt.entries)
    if (!runs && action && !seen.has(action) && actions[action]) {
      const inner = sbtBeforeSetupJvm(
        actions[action].doc?.runs?.steps,
        actions,
        sbt,
        new Set([...seen, action]),
      )
      runs = inner.length > 0
    }
    if (runs && !ready && !readyUnder.has(condition(step))) late.push(step)
  }
  return late
}

/**
 * A job that calls `sbt` directly sets up GraalVM and sbt with `.github/actions/setup-jvm` in an
 * earlier step: the hosted images have no sbt, and their default JDK fails the build's GraalVM
 * check. A job that uses a local composite action calling sbt counts as calling sbt, unless the
 * action sets up the JVM first; an action that uses setup-jvm must do so before its own sbt calls.
 * A `tools/build-scripts` command that starts sbt (`buildScriptsSbtCommands`), or one of its
 * sources that does, run with plain node (`buildScriptsSbtEntries`), counts as calling it.
 */
export function checkSbtRunsAfterSetupJvm({ workflows, actions = {}, buildScripts = null }) {
  const problems = []
  const sbt = {
    commands: buildScriptsSbtCommands(buildScripts),
    entries: buildScriptsSbtEntries(buildScripts),
  }
  const describe = (step) => step.name ?? step.uses ?? step.run
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      for (const step of sbtBeforeSetupJvm(job?.steps, actions, sbt)) {
        problems.push(
          `${file} › ${id}: \`${describe(step)}\` runs sbt before \`./.github/actions/setup-jvm\``,
        )
      }
    }
  }
  for (const [name, { doc }] of Object.entries(actions)) {
    // An action without setup-jvm leaves it to its callers, which the loop above checks.
    if (!(doc?.runs?.steps ?? []).some((step) => localAction(step) === 'setup-jvm')) continue
    for (const step of sbtBeforeSetupJvm(doc?.runs?.steps, actions, sbt, new Set([name]))) {
      if (localAction(step)) continue // Reported where that action's own steps run sbt.
      problems.push(
        `actions/${name}: \`${describe(step)}\` runs sbt before \`./.github/actions/setup-jvm\``,
      )
    }
  }
  return problems
}

/**
 * A job left without `timeout-minutes` runs for GitHub's default of 6 hours when it hangs (#406's
 * JVM tests hung for 2 hours until cancelled). Jobs that call a reusable workflow cannot set it;
 * the called workflow's jobs do.
 */
export function checkJobsHaveTimeouts({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      if (job?.uses || job?.['timeout-minutes'] !== undefined) continue
      problems.push(`${file}: job \`${id}\` has no \`timeout-minutes\` (the default is 6 hours)`)
    }
  }
  return problems
}

/**
 * A workflow with no top-level `permissions:` runs with the repository's default token, which here
 * is read and write (#304). Every workflow declares its own, `{}` or `contents: read` at least;
 * a job that needs more says so in its own block. A reusable workflow's token cannot exceed its
 * caller's, so a caller grants the union of what the workflows it calls need.
 */
export function checkWorkflowsDeclarePermissions({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    if (doc?.permissions !== undefined) continue
    problems.push(`${file}: no top-level \`permissions:\` (the default token can write)`)
  }
  return problems
}

/**
 * The `changed-files` action's `any_changed` and `all_changed_files` cover added, copied, modified
 * and renamed files (ACMR) and leave out deleted ones, so a pull request that only deletes files
 * would start none of the checks gated on them (#441). A workflow reads `any_modified` and
 * `all_modified_files` (ACMRD) from a `changed-files` step instead. Job and workflow outputs that
 * are themselves named `any_changed` are the gates' public interface and stay.
 */
export function checkChangedFilesCountDeletions({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      const steps = Array.isArray(job?.steps) ? job.steps : []
      const stepIds = steps
        .filter((step) => /\bchanged-files@/.test(String(step?.uses ?? '')) && step.id)
        .map((step) => String(step.id))
      const text = JSON.stringify(job)
      for (const stepId of stepIds) {
        const escaped = stepId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const read = new RegExp(`steps\\.${escaped}\\.outputs\\.(any_changed|all_changed_files)\\b`, 'g')
        for (const output of new Set([...text.matchAll(read)].map((match) => match[1]))) {
          const instead = output === 'any_changed' ? 'any_modified' : 'all_modified_files'
          problems.push(
            `${file}: job \`${id}\` reads \`${output}\` from the \`changed-files\` step \`${stepId}\`, which leaves out deleted files; use \`${instead}\` so deletions count`,
          )
        }
      }
    }
  }
  return problems
}

/**
 * The prebuilt `wasm-bindgen` CLI that jobs install must be the version `build-wasm.mjs` pins:
 * with another one, `build-wasm.mjs` falls back to `cargo install` (minutes), or, if versions
 * drift the other way, emits bindings against the wrong ABI (`app/rust-ffi/CLAUDE.md`).
 */
export function checkWasmBindgenPins({ workflows, actions = {}, files }) {
  const source = files[WASM_BINDGEN_SOURCE]
  if (source == null) return []
  const pinned = /const WASM_BINDGEN_VERSION = '([^']+)'/.exec(source)?.[1]
  if (pinned == null) return [`${WASM_BINDGEN_SOURCE}: no \`const WASM_BINDGEN_VERSION = '…'\``]
  const problems = []
  const scan = (label, text) => {
    for (const [, version] of text.matchAll(/wasm-bindgen-cli@([\w.+-]+)/g)) {
      if (version !== pinned) {
        problems.push(
          `${label}: installs wasm-bindgen-cli@${version}, but ${WASM_BINDGEN_SOURCE} pins ${pinned}`,
        )
      }
    }
  }
  for (const [file, { text }] of Object.entries(workflows)) scan(file, text)
  for (const [name, { text }] of Object.entries(actions)) scan(`actions/${name}`, text)
  return problems
}

/**
 * The standard library test map (`tools/ci/stdlib-test-map.yaml`) decides which test projects a
 * pull request runs (spec 2a), so a library or test project missing from it, or an import it does
 * not know, would silently skip tests. It must name every library, `std-bits` directory and test
 * project, and its import lists must equal the sources' top-level imports.
 */
export function checkStdlibTestMap({ stdlib }) {
  const { map, libraries, stdBits, testProjects } = stdlib
  const at = `${STDLIB_TEST_MAP}:`
  if (map == null) {
    if (Object.keys(libraries).length === 0) return []
    return [`${at} missing (every library under distribution/lib/Standard needs an entry)`]
  }
  const problems = []
  const compare = (label, declared, actual, source, prefix) => {
    for (const name of actual) {
      if (!(declared ?? []).includes(name)) {
        problems.push(`${at} \`${label}\` lacks \`${name}\`: ${source} imports ${prefix}${name}`)
      }
    }
    for (const name of declared ?? []) {
      if (!actual.includes(name)) {
        problems.push(`${at} \`${label}\` lists \`${name}\`, which ${source} does not import`)
      }
    }
  }
  const declaredLibraries = map.libraries ?? {}
  for (const [name, imports] of Object.entries(libraries)) {
    const entry = declaredLibraries[name]
    const source = `distribution/lib/Standard/${name}`
    if (entry == null) problems.push(`${at} no entry for library \`${name}\` (${source})`)
    else compare(`libraries.${name}.dependsOn`, entry.dependsOn, imports, source, 'Standard.')
  }
  for (const name of Object.keys(declaredLibraries)) {
    if (!(name in libraries)) {
      problems.push(`${at} \`libraries.${name}\` names no directory under distribution/lib/Standard`)
    }
  }
  const owned = new Set([
    ...(map.everything?.stdBits ?? []),
    ...Object.values(declaredLibraries).flatMap((entry) => entry?.stdBits ?? []),
  ])
  for (const dir of stdBits) {
    if (!owned.has(dir)) {
      problems.push(
        `${at} std-bits/${dir} belongs to no library (add it to a library's \`stdBits\` or to \`everything.stdBits\`)`,
      )
    }
  }
  for (const dir of owned) {
    if (!stdBits.includes(dir)) problems.push(`${at} std-bits/${dir} is listed but does not exist`)
  }
  const declaredTests = map.testProjects ?? {}
  for (const [name, imports] of Object.entries(testProjects)) {
    const entry = declaredTests[name]
    const source = `test/${name}`
    if (entry == null) {
      problems.push(`${at} no entry for test project \`${name}\` (${source})`)
      continue
    }
    for (const loaded of entry.loads ?? []) {
      if (!(loaded in libraries)) {
        problems.push(`${at} \`testProjects.${name}.loads\` names \`${loaded}\`, which is not a library`)
      } else if (imports.libraries.includes(loaded)) {
        problems.push(
          `${at} \`testProjects.${name}.loads\` lists \`${loaded}\`, which ${source} imports (list it in \`imports\`)`,
        )
      }
    }
    compare(`testProjects.${name}.imports`, entry.imports, imports.libraries, source, 'Standard.')
    compare(`testProjects.${name}.testImports`, entry.testImports, imports.tests, source, 'enso_dev.')
  }
  for (const name of Object.keys(declaredTests)) {
    if (!(name in testProjects)) {
      problems.push(`${at} \`testProjects.${name}\` names no test project under test/`)
    }
  }
  for (const name of map.everything?.libraries ?? []) {
    if (!(name in libraries)) {
      problems.push(`${at} \`everything.libraries\` names \`${name}\`, which is not a library`)
    }
  }
  const shards = map.shards ?? []
  if (shards.at(-1)?.projects !== '*') {
    problems.push(
      `${at} the last shard must have \`projects: "*"\` (the projects no other shard names)`,
    )
  }
  const runBy = new Map()
  for (const shard of shards.slice(0, -1)) {
    for (const project of Array.isArray(shard.projects) ? shard.projects : []) {
      if (!(project in testProjects)) {
        problems.push(
          `${at} shard \`${shard.name}\` names \`${project}\`, which is not a test project`,
        )
      } else if (runBy.has(project)) {
        problems.push(
          `${at} shard \`${shard.name}\` names \`${project}\`, which shard \`${runBy.get(project)}\` already runs`,
        )
      } else {
        runBy.set(project, shard.name)
      }
    }
  }
  for (const shard of shards) {
    if (shard.needs == null) continue
    if (shard.needs !== 'postgres') {
      problems.push(
        `${at} shard \`${shard.name}\` has \`needs: ${shard.needs}\`; only \`postgres\` is known`,
      )
    }
    if (shard.projects === '*') {
      problems.push(`${at} the "*" shard cannot have \`needs\` (its projects would run nowhere)`)
    }
  }
  for (const shard of shards) {
    if (shard.split == null) continue
    const parts = Array.isArray(shard.split) ? shard.split : []
    if (!Array.isArray(shard.projects) || shard.projects.length !== 1) {
      problems.push(`${at} shard \`${shard.name}\` has a \`split\` but does not name exactly one project`)
    }
    if (parts.length === 0 || parts.some((part, i) => (part?.groups == null) !== (i === parts.length - 1))) {
      problems.push(
        `${at} shard \`${shard.name}\`'s \`split\` must end in exactly one part without \`groups\`, and no other part may lack it`,
      )
    }
    for (const part of parts) {
      if (part?.needs != null && part.needs !== 'postgres') {
        problems.push(
          `${at} shard \`${shard.name}\`'s part \`${part.name}\` has \`needs: ${part.needs}\`; only \`postgres\` is known`,
        )
      }
    }
  }
  return problems
}

/**
 * Every library outside the core set declares, in `package.yaml`'s `public-types:`, exactly the
 * capitalised names its `Main.enso` exports, so that the IDE can find a type's library without
 * loading it (spec 2026-10-30-postgres-sqlite-libraries, Amendment 1).
 */
export function checkPublicTypes({ stdlib }) {
  const problems = []
  for (const [name, entry] of Object.entries(stdlib.publicTypes ?? {})) {
    if (entry == null || CORE_LIBRARIES.includes(name)) continue
    const { declared, exported, documentedPrivate, unreadable, source, mainSource } = entry
    for (const problem of unreadable ?? []) problems.push(`${mainSource}:${problem}`)
    for (const type of documentedPrivate ?? []) {
      problems.push(
        `${mainSource}: exports \`${type}\`, whose doc comment says \`private: true\`, so it has no help`,
      )
    }
    if (!Array.isArray(declared)) {
      problems.push(
        `${source}: no \`public-types:\` list (its Main.enso exports [${exported.join(', ')}])`,
      )
      continue
    }
    const sorted = [...declared].map(String).sort()
    if (sorted.join(',') !== exported.join(',')) {
      problems.push(
        `${source}: \`public-types\` is [${sorted.join(', ')}] but Main.enso exports [${exported.join(', ')}]`,
      )
    }
  }
  return problems
}

/**
 * The database test suite asks the backend what it supports (its dialect, through the setup's
 * `flagged`, `is_feature_supported`, `is_operation_supported` and `is_aggregate_supported`) or
 * what is broken (`has_known_issue`), never its name (spec 2026-10-31-database-test-suite,
 * section 2). Only code counts: comment lines, doc blocks (a `##` line and the lines indented
 * under it) and text literals are skipped.
 */
export function checkSuiteIgnoresBackendNames({ suiteSources }) {
  const problems = []
  for (const [file, text] of Object.entries(suiteSources ?? {})) {
    let docIndent = null
    text.split('\n').forEach((line, i) => {
      const indent = line.length - line.trimStart().length
      if (/^\s*##/.test(line)) {
        docIndent = indent
        return
      }
      if (docIndent != null && (line.trim() === '' || indent > docIndent)) return
      docIndent = null
      if (/^\s*#/.test(line)) return
      if (!BACKEND_NAME_TEST.test(line.replace(ENSO_TEXT_LITERAL, '""'))) return
      problems.push(
        `${file}:${i + 1}: decides by the backend's name; ask the setup (\`flagged\`, \`is_feature_supported\`, \`is_operation_supported\`, \`is_aggregate_supported\`) or list a \`Known_Issue\``,
      )
    })
  }
  return problems
}

/**
 * The group filter reaches every standard library test job that the plan (`stdlib-test-plan`)
 * builds: a step that runs `stdlib-test` for `matrix.only` must set `ENSO_TEST_GROUP_FILTER` from
 * `matrix.group-filter`, or a split job (Table_Tests by database backend) would silently run its
 * whole project and the parts would repeat each other's tests. The scope is the plan's matrix:
 * `extra-nightly-tests.yml` runs `stdlib-test <suite>` from its own matrix, with no `--only`,
 * and never splits a project, so it has no filter to pass.
 */
export function checkStdlibTestsGetTheGroupFilter({ workflows }) {
  const wanted = "${{ matrix.group-filter || '' }}"
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      for (const step of job?.steps ?? []) {
        const run = String(step?.run ?? '')
        if (!/run stdlib-test\s/.test(run) || !run.includes('matrix.only')) continue
        if (String(step.env?.ENSO_TEST_GROUP_FILTER ?? '').trim() !== wanted) {
          problems.push(
            `${file} › ${id}: the step that runs stdlib-test for the plan's \`matrix.only\` must set \`ENSO_TEST_GROUP_FILTER: ${wanted}\``,
          )
        }
      }
    }
  }
  return problems
}

/**
 * The open-time steps (Note [Open Time In CI] in `ide-packaging.yml`) warn and never fail, and run
 * after the package tests; and the IDE pull-request workflow treats `CI: Open perf` as a related
 * label wherever it treats `CI: Build IDE` as one, or adding the label would start an inert run.
 */
export function checkOpenPerf({ workflows }) {
  const problems = []
  const job = workflows['ide-packaging.yml']?.doc?.jobs?.['package-ide']
  const steps = job?.steps ?? []
  const lastTests = steps.findLastIndex((s) => String(s?.name ?? '') === 'Run Package Tests')
  const measures = steps.some((s) => String(s?.run ?? '').includes('perf:open'))
  if (measures && lastTests < 0) {
    problems.push(
      'ide-packaging.yml › package-ide: measures the open time but has no "Run Package Tests" step',
    )
  }
  // An open-time step is one that measures, or one that only serves the measuring (it is gated on
  // `env.OPEN_PERF`): finding, downloading and uploading the baseline.
  const isOpenTime = (step) =>
    String(step?.run ?? '').includes('perf:open') || String(step?.if ?? '').includes('env.OPEN_PERF')
  steps.forEach((step, index) => {
    if (!isOpenTime(step)) return
    const name = step.name ?? `step ${index}`
    if (step['continue-on-error'] !== true) {
      problems.push(
        `ide-packaging.yml › package-ide: the open-time step "${name}" must continue on error`,
      )
    }
    // A step's own timeout is absorbed by `continue-on-error`; the job's would fail packaging.
    if (step['timeout-minutes'] == null) {
      problems.push(
        `ide-packaging.yml › package-ide: the open-time step "${name}" needs its own timeout-minutes`,
      )
    }
    if (String(step?.run ?? '').includes('perf:open') && index < lastTests) {
      problems.push(
        'ide-packaging.yml › package-ide: the open time is measured after the package tests',
      )
    }
  })
  // Measuring is not allowed to lengthen the runs that do not measure.
  if (measures && !/inputs\.open_perf/.test(String(job?.['timeout-minutes'] ?? ''))) {
    problems.push(
      'ide-packaging.yml › package-ide: the job timeout must be raised only when measuring (an expression on inputs.open_perf)',
    )
  }
  const text = workflows['ide-pull-request.yml']?.text ?? ''
  const buildIde = (text.match(/!= 'CI: Build IDE'/g) ?? []).length
  const both = (
    text.match(/!= 'CI: Build IDE' && github\.event\.label\.name != 'CI: Open perf'/g) ?? []
  ).length
  if (buildIde !== both) {
    problems.push(
      `ide-pull-request.yml: ${buildIde - both} unrelated-label test(s) do not exempt 'CI: Open perf'`,
    )
  }
  return problems
}

/**
 * A step that uses a local composite action (`./.github/actions/...`) needs the repository on the
 * runner, so `actions/checkout` runs before it in the same job.
 */
export function checkLocalActionsFollowCheckout({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      let checkedOut = false
      for (const step of Array.isArray(job?.steps) ? job.steps : []) {
        if (String(step?.uses ?? '').startsWith('actions/checkout@')) checkedOut = true
        if (localAction(step) == null || checkedOut) continue
        problems.push(
          `${file} › ${id}: \`${step.name ?? step.uses}\` uses a local action before \`actions/checkout\` (the action is not on the runner until then)`,
        )
      }
    }
  }
  return problems
}

/** The `git-clean` steps of a job, with their position among the job's `git-clean` steps. */
const gitCleanSteps = (job) =>
  (Array.isArray(job?.steps) ? job.steps : []).filter((step) => localAction(step) === 'git-clean')

/**
 * The cleanup after a job's work (a `git-clean` step named "Clean after", or any `git-clean` step
 * but the job's first) runs `if: always()`: without it a failed job leaves its working tree for the
 * next job on a self-hosted runner.
 */
export function checkCleanAfterAlwaysRuns({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      gitCleanSteps(job).forEach((step, index) => {
        const after = index > 0 || /^clean after\b/i.test(String(step.name ?? ''))
        if (!after || /\balways\(\)/.test(String(step.if ?? ''))) return
        problems.push(
          `${file} › ${id}: \`${step.name ?? step.uses}\` runs after the job's work, so it needs \`if: always()\` (a failed job would skip it)`,
        )
      })
    }
  }
  return problems
}

/**
 * `git-clean` cleans only when `env.ENSO_CI_CLEAN_BUILD == 'true'`, so a workflow that uses it
 * defines the variable, at its top or on the job, as a string (`"true"`, or an expression): a YAML
 * boolean would be a different type from what the action's comparison expects.
 */
export function checkCleanBuildVariableIsDefined({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      if (gitCleanSteps(job).length === 0) continue
      const value = job?.env?.ENSO_CI_CLEAN_BUILD ?? doc?.env?.ENSO_CI_CLEAN_BUILD
      if (value === undefined) {
        problems.push(
          `${file} › ${id}: uses \`git-clean\` but defines no \`ENSO_CI_CLEAN_BUILD\` (at the top of the workflow or on the job)`,
        )
      } else if (typeof value !== 'string') {
        problems.push(
          `${file} › ${id}: \`ENSO_CI_CLEAN_BUILD\` must be a string (\`"true"\`), not ${value}`,
        )
      }
    }
  }
  return problems
}

/**
 * The macOS rules read `runs-on` and a caller's `with.os` (`isMacos`, `isMacosCaller`). When these
 * are `${{ matrix.<key> }}`, the rules see only what the job's own `strategy.matrix` says, so every
 * leg must define the key there; otherwise a macOS leg could slip past them.
 */
export function checkRunsOnResolvesAgainstItsMatrix({ workflows }) {
  const problems = []
  for (const [file, { doc }] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
      const values = [
        ...[job?.['runs-on'] ?? []].flat().map((value) => ['runs-on', value]),
        ['with.os', job?.with?.os],
      ]
      for (const [where, value] of values) {
        if (typeof value !== 'string' || !MATRIX_EXPRESSION.test(value)) continue
        if (resolveMatrix(job, value) != null) continue
        problems.push(
          `${file} › ${id}: \`${where}\` reads \`${value.replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/g, '')}\`, which the job's \`strategy.matrix\` does not define for every leg (or computes), so the macOS rules cannot see it`,
        )
      }
    }
  }
  return problems
}

export const CHECKS = [
  checkPullRequestsIgnoreSpecs,
  checkLocalActionsFollowCheckout,
  checkCleanAfterAlwaysRuns,
  checkCleanBuildVariableIsDefined,
  checkRunsOnResolvesAgainstItsMatrix,
  checkSetupNodeCache,
  checkReleaseIsIdeOnly,
  checkMacosReleaseJobsAreRequired,
  checkMacosJobsAreGated,
  checkMacosChecksRunWhatIsRequested,
  checkIdePackagingNeedsNoCloudAccount,
  checkWindowsInstallerSmokeTest,
  checkToolchainPins,
  checkNativeLibsFixtures,
  checkWasmBindgenPins,
  checkSbtRunsAfterSetupJvm,
  checkBuildScriptsSpawnSbtThroughHelper,
  checkJobsHaveTimeouts,
  checkWorkflowsDeclarePermissions,
  checkChangedFilesCountDeletions,
  checkStdlibTestMap,
  checkPublicTypes,
  checkSuiteIgnoresBackendNames,
  checkStdlibTestsGetTheGroupFilter,
  checkOpenPerf,
]

/** Every violation in the repository at `root`, one message each. */
export function checkRepo(root) {
  const repo = loadRepo(root)
  return CHECKS.flatMap((check) => check(repo))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkRepo(path.resolve(process.argv[2] ?? '.'))
  for (const problem of problems) console.log(problem)
  if (problems.length > 0) {
    console.log(`\n${problems.length} workflow policy violation(s).`)
    process.exit(1)
  }
  console.log('Workflow policy: OK')
}

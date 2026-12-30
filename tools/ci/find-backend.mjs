#!/usr/bin/env node
// Finds the develop run whose backend the commit being packaged can reuse, for `find-backend` in
// `ide-packaging.yml` (Note [Reusing Develop's Backend]). It has no dependencies, so that job
// installs nothing.
//
//     REPO=<owner>/<name> HEAD_SHA=<commit being packaged> node tools/ci/find-backend.mjs
//
// It needs `gh` and a git clone holding HEAD_SHA, and writes `run-id=<id>` to `GITHUB_OUTPUT`,
// empty when the backend has to be built. Only in Actions does it fetch the candidates' commits.
// Elsewhere it leaves the clone as it is (a `--depth` fetch cuts a shallow clone's history, for
// every worktree of it) and compares only the commits already there.

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const IDE_WORKFLOW = '.github/workflows/ide-pull-request.yml'

/** The steps whose `files` and `files_ignore` name what the backend is built from. */
export const BACKEND_INPUTS = [
  { workflow: '.github/workflows/engine-changed-files.yml', step: 'engine-changed-files' },
  { workflow: '.github/workflows/ide-changed-files.yml', step: 'backend-changed-files' },
]

/** The non-blank lines of the `<key>: |` block of the step with `id: <step>` in `yaml`. */
function blockLines(yaml, { workflow, step }, key) {
  const lines = yaml.split(/\r?\n/)
  const indentOf = (line) => line.search(/\S/)
  const id = lines.findIndex((line) => line.trim() === `id: ${step}`)
  if (id < 0) throw new Error(`${workflow}: no step with \`id: ${step}\``)
  // The step ends where the indentation drops below that of its keys.
  const end = lines.findIndex(
    (line, i) => i > id && line.trim() !== '' && indentOf(line) < indentOf(lines[id]),
  )
  const body = lines.slice(id + 1, end < 0 ? lines.length : end)
  const header = new RegExp(`^\\s*${key}:\\s*\\|\\s*$`)
  const start = body.findIndex((line) => header.test(line))
  if (start < 0) throw new Error(`${workflow}: step \`${step}\` has no \`${key}: |\``)
  const block = []
  for (const line of body.slice(start + 1)) {
    if (line.trim() === '') continue
    if (indentOf(line) <= indentOf(body[start])) break
    block.push(line.trim())
  }
  return block
}

/** A step's `files` and `files_ignore`, as git pathspecs. */
export function stepPathspecs(yaml, input) {
  const specs = (key, magic) =>
    blockLines(yaml, input, key).map((pattern) => {
      // Git's globs have no negations or braces: fail rather than match something else.
      if (/^!|[{}]/.test(pattern)) {
        throw new Error(`${input.workflow}: \`${key}\` has a pattern git cannot read: ${pattern}`)
      }
      return `:(${magic})${pattern}`
    })
  return [...specs('files', 'top,glob'), ...specs('files_ignore', 'top,exclude,glob')]
}

/** The pathspecs of each of `BACKEND_INPUTS`, read from the checkout in `cwd`. */
export function readPathspecs(cwd) {
  return BACKEND_INPUTS.map((input) =>
    stepPathspecs(readFileSync(path.join(cwd, input.workflow), 'utf8'), input),
  )
}

/** A command's output. A diff or an API answer can pass Node's default 1 MB limit. */
const output = (command, args, options) =>
  execFileSync(command, args, {
    ...options,
    encoding: 'utf8',
    // A failure's message then holds what the command said.
    stdio: 'pipe',
    maxBuffer: 256 * 1024 * 1024,
  }).trim()

// A partial clone would fetch a missing object by itself: not in a clone that must not change.
const git = (cwd, args, env = process.env) =>
  output('git', args, {
    cwd,
    env: env.GITHUB_ACTIONS === 'true' ? env : { ...env, GIT_NO_LAZY_FETCH: '1' },
  })

/**
 * The files that differ between two commits, a renamed one under both paths. Each of `pathspecs`
 * has a diff of its own, so that the files one ignores still count for another.
 */
export function backendChanges(cwd, from, to, pathspecs) {
  const files = pathspecs.flatMap((specs) =>
    git(cwd, ['diff', '--name-only', '--no-renames', from, to, '--', ...specs]).split('\n'),
  )
  return [...new Set(files.filter(Boolean))]
}

/** The develop runs of this repository (not a fork's `develop`) with a `backend-linux` artifact. */
export function developCandidates(artifacts) {
  return artifacts
    .filter(
      ({ expired, workflow_run: run }) =>
        !expired && run.head_branch === 'develop' && run.head_repository_id === run.repository_id,
    )
    .slice(0, 30)
    .map(({ workflow_run: run }) => ({ runId: run.id, sha: run.head_sha }))
}

/**
 * The first of `candidates` (newest first) that is a push run of the IDE's pull-request workflow
 * (only that workflow builds a backend; `release.yml` also runs on develop) at an ancestor of the
 * commit being packaged, has a Windows backend too, and was built from the same files as that
 * commit's would be; else `null`.
 */
export function findBackend(candidates, probes, log) {
  for (const candidate of candidates) {
    const { runId, sha } = candidate
    try {
      if (probes.workflowOf(runId) !== IDE_WORKFLOW) continue
      if (!probes.isAncestor(sha)) continue
      if (!probes.hasWindows(runId)) continue
      const changes = probes.changesSince(sha)
      if (changes.length === 0) return candidate
      log(
        `Run ${runId} at ${sha} is stale: ${changes.length} file(s) of the backend differ, such as ${changes[0]}`,
      )
    } catch (error) {
      log(`::warning::Cannot use run ${runId} at ${sha}: ${error.message}`)
    }
  }
  return null
}

/** Fetches `sha` in Actions, whose checkout has no history; elsewhere requires it to be there. */
function ensureCommit(cwd, sha, env) {
  if (env.GITHUB_ACTIONS === 'true') {
    if (git(cwd, ['rev-parse', '--is-shallow-repository'], env) === 'true') {
      git(cwd, ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', sha], env)
    }
    return
  }
  try {
    git(cwd, ['cat-file', '-e', `${sha}^{commit}`], env)
  } catch {
    throw new Error(
      `its commit is not in this clone, so it cannot be compared (to fetch it: git fetch origin ${sha})`,
    )
  }
}

/** Picks the run for the commit `env.HEAD_SHA`, checked out in `cwd`; `gh` runs `gh`. */
export function main({ env, cwd, gh, log }) {
  const { REPO: repo, HEAD_SHA: head, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = env
  if (!repo || !head) throw new Error('REPO and HEAD_SHA must be set')
  const api = (...args) => JSON.parse(gh('api', ...args))
  // Read before the search, so that a list this cannot read fails the job.
  const pathspecs = readPathspecs(cwd)
  const { artifacts } = api(
    '-X',
    'GET',
    `repos/${repo}/actions/artifacts`,
    '-f',
    'name=backend-linux',
    '-f',
    'per_page=100',
  )
  const probes = {
    // A pull request's run reports its branch's sha for a build of the merge commit.
    workflowOf: (runId) => {
      const run = api(`repos/${repo}/actions/runs/${runId}`)
      return run.event === 'push' ? run.path : null
    },
    isAncestor: (sha) =>
      // Only the status: the whole answer lists every commit and file between the two.
      ['ahead', 'identical'].includes(
        gh('api', `repos/${repo}/compare/${sha}...${head}`, '--jq', '.status'),
      ),
    hasWindows: (runId) =>
      api(`repos/${repo}/actions/runs/${runId}/artifacts`).artifacts.some(
        (a) => a.name === 'backend-windows' && !a.expired,
      ),
    changesSince: (sha) => {
      ensureCommit(cwd, sha, env)
      return backendChanges(cwd, sha, head, pathspecs)
    },
  }

  const found = findBackend(developCandidates(artifacts), probes, log)
  const message =
    found ?
      `Backend not built: develop run [${found.runId}](https://github.com/${repo}/actions/runs/${found.runId}) at \`${found.sha}\` was built from the same files as \`${head}\` would be.`
    : `Building the backend: no develop run has one for \`${head}\` (the commit being packaged).`
  log(message)
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${message}\n`)
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `run-id=${found?.runId ?? ''}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const gh = (...args) => output('gh', args)
  main({ env: process.env, cwd: process.cwd(), gh, log: console.log })
}

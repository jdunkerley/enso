#!/usr/bin/env node
// Finds the develop run whose backend the commit being packaged can reuse, for `find-backend` in
// `ide-packaging.yml` (Note [Reusing Develop's Backend]). It has no dependencies, so that job
// installs nothing.
//
//     REPO=<owner>/<name> HEAD_SHA=<commit being packaged> node tools/ci/find-backend.mjs
//
// It needs `gh` and a git clone holding HEAD_SHA (a shallow or partial one will do). It writes
// `run-id=<id>` to `GITHUB_OUTPUT`, empty when the backend has to be built.

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ENGINE_GATE = '.github/workflows/engine-changed-files.yml'
export const IDE_WORKFLOW = '.github/workflows/ide-pull-request.yml'

/** The non-blank lines of the only `<key>: |` block in `yaml`. */
function blockLines(yaml, key) {
  const lines = yaml.split(/\r?\n/)
  const header = new RegExp(`^\\s*${key}:\\s*\\|\\s*$`)
  const starts = lines.flatMap((line, i) => (header.test(line) ? [i] : []))
  if (starts.length !== 1) {
    throw new Error(`${ENGINE_GATE}: expected one \`${key}: |\`, found ${starts.length}`)
  }
  const indent = lines[starts[0]].search(/\S/)
  const block = []
  for (const line of lines.slice(starts[0] + 1)) {
    if (line.trim() === '') continue
    if (line.search(/\S/) <= indent) break
    block.push(line.trim())
  }
  return block
}

/** The engine gate's `files` and `files_ignore`, as git pathspecs. */
export function enginePathspecs(gate) {
  const specs = (key, magic) =>
    blockLines(gate, key).map((pattern) => {
      // Git's globs have no negations or braces: fail rather than match something else.
      if (/^!|[{}]/.test(pattern)) {
        throw new Error(`${ENGINE_GATE}: \`${key}\` has a pattern git cannot read: ${pattern}`)
      }
      return `:(${magic})${pattern}`
    })
  return [...specs('files', 'top,glob'), ...specs('files_ignore', 'top,exclude,glob')]
}

/** A command's output. A diff or an API answer can pass Node's default 1 MB limit. */
const output = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim()

const git = (cwd, ...args) => output('git', args, cwd)

/** The engine files that differ between two commits, a renamed one under both paths. */
export function engineChanges(cwd, from, to, pathspecs) {
  const diff = git(cwd, 'diff', '--name-only', '--no-renames', from, to, '--', ...pathspecs)
  return diff === '' ? [] : diff.split('\n')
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
 * The first of `candidates` (newest first) that is a run of the IDE's pull-request workflow (only
 * those build a backend; `release.yml` also runs on develop) at an ancestor of the commit being
 * packaged, has a Windows backend too, and has the engine files of that commit; else `null`.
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
        `Run ${runId} at ${sha} is older than the engine: ${changes.length} engine file(s) differ, such as ${changes[0]}`,
      )
    } catch (error) {
      log(`::warning::Cannot use run ${runId} at ${sha}: ${error.message}`)
    }
  }
  return null
}

function main() {
  const { REPO: repo, HEAD_SHA: head, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env
  if (!repo || !head) throw new Error('REPO and HEAD_SHA must be set')
  const root = process.cwd()
  const api = (...args) => JSON.parse(output('gh', ['api', ...args]))
  // Read before the search, so that a gate this cannot read fails the job.
  const pathspecs = enginePathspecs(readFileSync(path.join(root, ENGINE_GATE), 'utf8'))
  const shallow = git(root, 'rev-parse', '--is-shallow-repository') === 'true'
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
    workflowOf: (runId) => api(`repos/${repo}/actions/runs/${runId}`).path,
    isAncestor: (sha) =>
      // Only the status: the whole answer lists every commit and file between the two.
      ['ahead', 'identical'].includes(
        output('gh', ['api', `repos/${repo}/compare/${sha}...${head}`, '--jq', '.status']),
      ),
    hasWindows: (runId) =>
      api(`repos/${repo}/actions/runs/${runId}/artifacts`).artifacts.some(
        (a) => a.name === 'backend-windows' && !a.expired,
      ),
    changesSince: (sha) => {
      // A shallow clone lacks the candidate; its files are all a diff of two commits needs.
      if (shallow) git(root, 'fetch', '--quiet', '--no-tags', '--depth=1', 'origin', sha)
      return engineChanges(root, sha, head, pathspecs)
    },
  }

  const found = findBackend(developCandidates(artifacts), probes, console.log)
  const message =
    found ?
      `Backend not built: develop run [${found.runId}](https://github.com/${repo}/actions/runs/${found.runId}) at \`${found.sha}\` has the engine files of \`${head}\`.`
    : `Building the backend: no develop run has one with the engine files of \`${head}\` (the commit being packaged).`
  console.log(message)
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${message}\n`)
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `run-id=${found?.runId ?? ''}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

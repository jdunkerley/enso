import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import {
  BACKEND_INPUTS,
  backendChanges,
  developCandidates,
  findBackend,
  IDE_WORKFLOW,
  main,
  readPathspecs,
  stepPathspecs,
} from './find-backend.mjs'

// These tests run git in temporary repositories only: with `GIT_DIR` set (a git hook) it would
// work on the repository they were started from.
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key]

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (file) => readFileSync(path.join(repoRoot, file), 'utf8')
/** The workflows the script reads, as they are in this repository. */
const GATES = Object.fromEntries(BACKEND_INPUTS.map(({ workflow }) => [workflow, read(workflow)]))

test('the pathspecs are each step`s `files` and `files_ignore`, as a YAML parser reads them', () => {
  const lines = (block) => block.split('\n').filter(Boolean)
  for (const input of BACKEND_INPUTS) {
    const step = Object.values(parse(GATES[input.workflow]).jobs)
      .flatMap((job) => job.steps)
      .find((s) => s.id === input.step)
    assert.deepEqual(stepPathspecs(GATES[input.workflow], input), [
      ...lines(step.with.files).map((pattern) => `:(top,glob)${pattern}`),
      ...lines(step.with.files_ignore).map((pattern) => `:(top,exclude,glob)${pattern}`),
    ])
  }
})

test('a pattern git would read differently, or a missing step or list, is an error', () => {
  const input = { workflow: 'gate.yml', step: 'changed' }
  const step = (files) =>
    `steps:\n  - name: x\n    id: changed\n    with:\n      files: |\n        ${files}\n`
  const gate = (files) => `${step(files)}      files_ignore: |\n        a/**\n`
  assert.deepEqual(stepPathspecs(gate('b/**'), input), [
    ':(top,glob)b/**',
    ':(top,exclude,glob)a/**',
  ])
  assert.throws(() => stepPathspecs(gate('!distribution/**'), input), /cannot read/)
  assert.throws(() => stepPathspecs(gate('lib/{java,scala}/**'), input), /cannot read/)
  assert.throws(() => stepPathspecs(step('a'), input), /files_ignore/)
  // Another step's list is not this step's.
  const later = `${step('a')}  - id: other\n    with:\n      files_ignore: |\n        b\n`
  assert.throws(() => stepPathspecs(later, input), /files_ignore/)
  assert.throws(() => stepPathspecs('steps: []\n', input), /id: changed/)
})

/** A repository with one commit per entry of `commits`: `{ path: text | null (delete) }`. */
function history(t, commits) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'find-backend-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: root, encoding: 'utf8' },
    ).trim()
  git('init', '--quiet')
  const shas = commits.map((files, i) => {
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(root, file)
      if (text == null) rmSync(target)
      else {
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, text)
      }
    }
    git('add', '--all')
    git('commit', '--quiet', '--allow-empty', '-m', `${i}`)
    return git('rev-parse', 'HEAD')
  })
  return { root, shas }
}

const TREE = 'distribution/lib/Standard/Visualization/0.0.0-dev/src/Tree.enso'
const GUI = 'app/gui/src/tree.ts'
const PACKAGING = '.github/workflows/ide-packaging.yml'

/** What differs, between two commits of `root`, in what the backend is built from. */
const changes = (root, from, to) =>
  backendChanges(root, from, to, readPathspecs(repoRoot)).sort()

test('backend changes since a commit: files, deletions and both sides of a rename', (t) => {
  const { root, shas } = history(t, [
    { [GUI]: '1', 'engine/a.scala': 'a', 'lib/b.java': 'some text that moves', 'build.sbt': '1' },
    {
      [GUI]: '2',
      [TREE]: 'new',
      'engine/a.scala': null,
      'lib/b.java': null,
      'lib/c.java': 'some text that moves',
      'engine/runtime/CLAUDE.md': 'notes',
      'distribution/lib/CLAUDE.md': 'shipped',
    },
  ])
  assert.deepEqual(changes(root, shas[0], shas[1]), [
    'distribution/lib/CLAUDE.md',
    TREE,
    'engine/a.scala',
    'lib/b.java',
    'lib/c.java',
  ])
})

test('the manifests and `ide-packaging.yml` count too: the backend build reads them', (t) => {
  const inputs = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', PACKAGING]
  const { root, shas } = history(t, [
    { [GUI]: '1' },
    Object.fromEntries(inputs.map((file) => [file, '1'])),
    { [PACKAGING]: '2' },
    { 'app/gui/package.json': '1', '.github/workflows/gui-checks.yml': '1' },
  ])
  assert.deepEqual(changes(root, shas[0], shas[1]), [...inputs].sort())
  assert.deepEqual(changes(root, shas[1], shas[2]), [PACKAGING])
  assert.deepEqual(changes(root, shas[2], shas[3]), [])
})

const probes = (overrides) => ({
  workflowOf: () => IDE_WORKFLOW,
  isAncestor: () => true,
  hasWindows: () => true,
  changesSince: () => [],
  ...overrides,
})

// #774: #771 (GUI only) was packaged before develop's run for #768 had a backend, and got the
// one from before #768, which had no `Tree.enso`.
test('a backend older than an engine change on develop is not reused', (t) => {
  const { root, shas } = history(t, [
    { [GUI]: '1' },
    { [TREE]: 'the engine half' },
    { [GUI]: '2' },
  ])
  const [before, engineHalf, head] = shas
  const changesSince = (sha) => changes(root, sha, head)
  const older = { runId: 1, sha: before }
  const log = []

  assert.equal(findBackend([older], probes({ changesSince }), (line) => log.push(line)), null)
  assert.match(log.join('\n'), /Tree\.enso/)

  // Once develop's run for the engine half has its artifacts, that one is taken.
  const newer = { runId: 2, sha: engineHalf }
  assert.equal(findBackend([newer, older], probes({ changesSince }), () => {}), newer)
})

test('a candidate must be an IDE run of an ancestor, with a Windows backend', () => {
  const candidates = [1, 2, 3, 4, 5].map((runId) => ({ runId, sha: `sha${runId}` }))
  const found = findBackend(
    candidates,
    probes({
      workflowOf: (runId) => (runId === 1 ? '.github/workflows/release.yml' : IDE_WORKFLOW),
      isAncestor: (sha) => sha !== 'sha2',
      hasWindows: (runId) => runId !== 3,
      changesSince: (sha) => {
        if (sha === 'sha4') throw new Error('not fetchable')
        return []
      },
    }),
    () => {},
  )
  assert.equal(found, candidates[4])
  assert.equal(findBackend([], probes({}), () => {}), null)
})

test('candidates are the unexpired `backend-linux` artifacts of this repository`s develop', () => {
  const artifact = (id, { expired = false, branch = 'develop', fork = false } = {}) => ({
    expired,
    workflow_run: {
      id,
      head_sha: `sha${id}`,
      head_branch: branch,
      repository_id: 1,
      head_repository_id: fork ? 2 : 1,
    },
  })
  const artifacts = [
    artifact(1, { expired: true }),
    artifact(2, { branch: 'feature' }),
    artifact(3, { fork: true }),
    ...Array.from({ length: 40 }, (_, i) => artifact(10 + i)),
  ]
  const found = developCandidates(artifacts)
  assert.equal(found.length, 30)
  assert.deepEqual(found[0], { runId: 10, sha: 'sha10' })
})

/** What `gh api` answers for `runs`, all on develop and ancestors of the commit being packaged. */
function fakeGh(runs) {
  const artifact = ({ runId, sha }) => ({
    expired: false,
    workflow_run: {
      id: runId,
      head_sha: sha,
      head_branch: 'develop',
      repository_id: 1,
      head_repository_id: 1,
    },
  })
  return (...args) => {
    const url = args.find((arg) => arg.startsWith('repos/'))
    if (url.endsWith('/actions/artifacts')) {
      return JSON.stringify({ artifacts: runs.map(artifact) })
    }
    if (url.includes('/compare/')) return 'ahead'
    const [, runId, artifacts] = /\/runs\/(\d+)(\/artifacts)?$/.exec(url)
    if (artifacts != null) {
      return JSON.stringify({ artifacts: [{ name: 'backend-windows', expired: false }] })
    }
    const run = runs.find((r) => r.runId === Number(runId))
    return JSON.stringify({ path: IDE_WORKFLOW, event: run.event ?? 'push' })
  }
}

/** Runs the script in `cwd` for the commit `head`: the run it picks, and what it logs. */
function run(t, cwd, head, runs, env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'find-backend-out-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = path.join(dir, 'output')
  const log = []
  main({
    env: { REPO: 'owner/name', HEAD_SHA: head, GITHUB_OUTPUT: output, ...env },
    cwd,
    gh: fakeGh(runs),
    log: (line) => log.push(line),
  })
  return { runId: readFileSync(output, 'utf8'), log: log.join('\n') }
}

// A `--depth` fetch in a shallow clone cuts its history, for every worktree of it.
test('only in Actions does it change the clone it runs in', (t) => {
  const { root: origin, shas } = history(t, [{ ...GATES, [GUI]: '1' }, { [GUI]: '2' }])
  const [candidate, head] = shas
  const clone = mkdtempSync(path.join(os.tmpdir(), 'find-backend-clone-'))
  t.after(() => rmSync(clone, { recursive: true, force: true }))
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  git(clone, 'clone', '--quiet', '--depth=1', pathToFileURL(origin).href, '.')
  const shallow = () => readFileSync(path.join(clone, '.git', 'shallow'), 'utf8')
  const before = shallow()
  const runs = [{ runId: 7, sha: candidate }]

  const byHand = run(t, clone, head, runs)
  assert.equal(byHand.runId, 'run-id=\n')
  assert.equal(shallow(), before)
  assert.throws(() => git(clone, 'cat-file', '-e', `${candidate}^{commit}`))
  assert.match(byHand.log, new RegExp(`cannot be compared.*git fetch origin ${candidate}`))

  // The job's checkout has no history either: there the script fetches.
  assert.equal(run(t, clone, head, runs, { GITHUB_ACTIONS: 'true' }).runId, 'run-id=7\n')
  assert.notEqual(shallow(), before)
  // A commit that is already there is compared by hand too.
  assert.equal(run(t, clone, head, runs).runId, 'run-id=7\n')
})

// A pull request from develop reports develop's sha for a build of its merge commit.
test('only a push run`s backend is reused', (t) => {
  const { root, shas } = history(t, [{ ...GATES, [GUI]: '1' }])
  const runs = [
    { runId: 1, sha: shas[0], event: 'pull_request' },
    { runId: 2, sha: shas[0] },
  ]
  assert.equal(run(t, root, shas[0], runs).runId, 'run-id=2\n')
})

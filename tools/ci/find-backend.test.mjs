import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import {
  developCandidates,
  ENGINE_GATE,
  engineChanges,
  enginePathspecs,
  findBackend,
  IDE_WORKFLOW,
} from './find-backend.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const gate = readFileSync(path.join(repoRoot, ENGINE_GATE), 'utf8')

test('the pathspecs are the engine gate`s `files` and `files_ignore`, as a YAML parser reads them', () => {
  const step = parse(gate).jobs['engine-changed-files'].steps.find(
    (s) => s.id === 'engine-changed-files',
  )
  const lines = (block) => block.split('\n').filter(Boolean)
  assert.deepEqual(enginePathspecs(gate), [
    ...lines(step.with.files).map((pattern) => `:(top,glob)${pattern}`),
    ...lines(step.with.files_ignore).map((pattern) => `:(top,exclude,glob)${pattern}`),
  ])
})

test('a pattern git would read differently, or a missing list, is an error', () => {
  const block = (files) => `with:\n  files: |\n    ${files}\n  files_ignore: |\n    a/**\n`
  assert.throws(() => enginePathspecs(block('!distribution/**')), /cannot read/)
  assert.throws(() => enginePathspecs(block('lib/{java,scala}/**')), /cannot read/)
  assert.throws(() => enginePathspecs('with:\n  files: |\n    a\n'), /files_ignore/)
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

test('engine changes since a commit: files, deletions and both sides of a rename', (t) => {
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
  assert.deepEqual(engineChanges(root, shas[0], shas[1], enginePathspecs(gate)).sort(), [
    'distribution/lib/CLAUDE.md',
    TREE,
    'engine/a.scala',
    'lib/b.java',
    'lib/c.java',
  ])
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
  const changesSince = (sha) => engineChanges(root, sha, head, enginePathspecs(gate))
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

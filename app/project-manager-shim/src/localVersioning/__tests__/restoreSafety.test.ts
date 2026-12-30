/**
 * @file A restore never loses a file: whatever no saved version is sure to hold is left alone, by
 * refusing the restore before anything changes.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { runCommand } from '../../childProcess/runCommand.js'
import { runGit } from '../git.js'
import type { LocalVersioning } from '../index.js'
import { versioningFor, withTempRepo, writeFiles } from './testRepo.js'

// Real git processes, as in `localVersioning.test.ts`.
vi.setConfig({ testTimeout: 30_000 })

vi.mock('../git.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../git.js')>()
  return { ...actual, runGit: vi.fn(actual.runGit) }
})

const git = (cwd: string, ...args: string[]) =>
  runCommand('git', args, { cwd }).then(({ stdout }) => stdout.trim())

const read = (file: string) => fs.readFile(file, 'utf8')

/** A junction on Windows, which git goes through; elsewhere a symbolic link, which it does not. */
const linkFolder = (target: string, link: string) => fs.symlink(target, link, 'junction')

/** An enabled repository with the project `A`, and an identity. */
async function withRepo(
  body: (root: string, versioning: LocalVersioning, a: string) => Promise<void>,
) {
  await withTempRepo(async (root) => {
    await writeFiles(root, {
      'A/package.yaml': 'name: A\n',
      'A/src/Main.enso': 'main = 1\n',
      'A/.enso/project.json': '{}\n',
    })
    const versioning = versioningFor(root)
    await versioning.init(root)
    await git(root, 'config', 'user.name', 'Tester')
    await git(root, 'config', 'user.email', 'tester@example.com')
    await body(root, versioning, path.join(root, 'A'))
  })
}

async function save(versioning: LocalVersioning, project: string, message = 'saved') {
  return (await versioning.commit([project], message)).id!
}

/** Move the project `A` to `C`, and record it. */
async function moveToC(root: string, versioning: LocalVersioning) {
  const a = path.join(root, 'A')
  const moved = path.join(root, 'C')
  await fs.rename(a, moved)
  await versioning.commitMove(a, moved, 'A to C')
  return moved
}

/**
 * `A` saved with `files`; then they are removed from git and ignored by `rule`, as by a user who
 * stops versioning them. Returns that first version.
 */
async function thenIgnored(
  root: string,
  versioning: LocalVersioning,
  files: Record<string, string>,
  rule: string,
) {
  const a = path.join(root, 'A')
  await writeFiles(a, files)
  const first = await save(versioning, a)
  await git(root, 'rm', '-r', '-q', '--cached', '--', ...Object.keys(files).map((f) => `A/${f}`))
  await fs.appendFile(path.join(root, '.gitignore'), `${rule}\n`)
  await git(root, 'commit', '-q', '-m', 'ignored')
  return first
}

/** Restoring fails naming `name`, and neither adds a version nor changes anything. */
async function expectRefused(
  root: string,
  versioning: LocalVersioning,
  project: string,
  version: string,
  name: string,
) {
  await writeFiles(project, { 'src/Main.enso': 'unsaved' })
  const head = await git(root, 'rev-parse', 'HEAD')
  const staged = await git(root, 'diff', '--cached', '--name-only')
  await expect(versioning.restore(project, version)).rejects.toThrow(name)
  expect(await git(root, 'rev-parse', 'HEAD')).toBe(head)
  expect(await git(root, 'diff', '--cached', '--name-only')).toBe(staged)
  expect(await read(path.join(project, 'src', 'Main.enso'))).toBe('unsaved')
}

describe('files git ignores', () => {
  test('are never overwritten', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await thenIgnored(root, versioning, { 'data/x.csv': 'old' }, '*.csv')
      await writeFiles(a, { 'data/x.csv': 'mine' })
      await expectRefused(root, versioning, a, first, 'data/x.csv')
      expect(await read(path.join(a, 'data', 'x.csv'))).toBe('mine')
    })
  })

  test('do not stop a restore that has their content, checked by one process', async () => {
    await withRepo(async (root, versioning, a) => {
      const files = { 'data/x.csv': 'x', 'data/y.csv': 'y', 'data/z.csv': 'z' }
      const first = await thenIgnored(root, versioning, files, '*.csv')
      await writeFiles(a, { 'src/Main.enso': 'main = 2\n' })
      vi.mocked(runGit).mockClear()
      await versioning.restore(a, first)
      expect(await read(path.join(a, 'src', 'Main.enso'))).toBe('main = 1\n')
      expect(await read(path.join(a, 'data', 'y.csv'))).toBe('y')
      const hashes = vi.mocked(runGit).mock.calls.filter(([, args]) => args[0] === 'hash-object')
      expect(hashes).toHaveLength(1)
    })
  })

  test('are never removed to make way for a folder', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await thenIgnored(root, versioning, { 'out/x.txt': 'old' }, 'out')
      await fs.rm(path.join(a, 'out'), { recursive: true })
      await writeFiles(a, { out: 'mine' })
      await expectRefused(root, versioning, a, first, 'out')
      expect(await read(path.join(a, 'out'))).toBe('mine')
    })
  })

  test('are never removed, in a folder, to make way for a file', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await thenIgnored(root, versioning, { notes: 'old' }, 'notes')
      await fs.rm(path.join(a, 'notes'))
      await writeFiles(a, { 'notes/mine.txt': 'mine' })
      await expectRefused(root, versioning, a, first, 'notes/mine.txt')
      expect(await read(path.join(a, 'notes', 'mine.txt'))).toBe('mine')
    })
  })

  test('are never overwritten by a restore across a move', async () => {
    await withRepo(async (root, versioning) => {
      const first = await thenIgnored(root, versioning, { 'data/x.csv': 'old' }, '*.csv')
      const moved = await moveToC(root, versioning)
      await writeFiles(moved, { 'data/x.csv': 'mine' })
      await expectRefused(root, versioning, moved, first, 'data/x.csv')
      expect(await read(path.join(moved, 'data', 'x.csv'))).toBe('mine')
    })
  })

  test('that equal the version only once filtered are not the same', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(root, { '.gitattributes': '*.txt ident\n' })
      const first = await thenIgnored(root, versioning, { 'x.txt': '$Id$\n' }, '*.txt')
      await writeFiles(a, { 'x.txt': '$Id: mine $\n' })
      await expectRefused(root, versioning, a, first, 'x.txt')
      expect(await read(path.join(a, 'x.txt'))).toBe('$Id: mine $\n')
    })
  })

  test('are not replaced by a symbolic link whose target they hold', async () => {
    await withRepo(async (root, versioning, a) => {
      await save(versioning, a)
      const blob = await runCommand('git', ['hash-object', '-w', '--stdin'], {
        cwd: root,
        input: 'target',
      })
      const entry = `120000,${blob.stdout.trim()},A/link`
      await git(root, 'update-index', '--add', '--cacheinfo', entry)
      await git(root, 'commit', '-q', '-m', 'a link')
      const linked = await git(root, 'rev-parse', 'HEAD')
      await git(root, 'rm', '-q', '--cached', '--', 'A/link')
      await fs.appendFile(path.join(root, '.gitignore'), 'link\n')
      await git(root, 'commit', '-q', '-m', 'ignored')
      await writeFiles(a, { link: 'target' })
      await expectRefused(root, versioning, a, linked, 'link')
      expect((await fs.lstat(path.join(a, 'link'))).isFile()).toBe(true)
    })
  })

  test('are never removed by the .gitignore an older version brings back', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { '.gitignore': '*.log\n' })
      const first = await save(versioning, a)
      const moved = await moveToC(root, versioning)
      await writeFiles(moved, { '.gitignore': '*.log\n*.csv\n', 'data.csv': 'mine' })
      await versioning.restore(moved, first)
      expect(await read(path.join(moved, '.gitignore'))).toBe('*.log\n')
      expect(await read(path.join(moved, 'data.csv'))).toBe('mine')
    })
  })

  test.each([false, true])(
    'are never committed by a restore that stops ignoring them (moved: %s)',
    async (move) => {
      await withRepo(async (root, versioning, a) => {
        await writeFiles(a, { '.gitignore': '*.log\n' })
        const first = await save(versioning, a)
        const project = move ? await moveToC(root, versioning) : a
        const name = path.basename(project)
        await writeFiles(project, { '.gitignore': '*.csv\n', 'private.csv': 'secret' })
        const { id } = await versioning.restore(project, first)
        // The restored version is the version's tree, and nothing else.
        expect(await git(root, 'rev-parse', `${id}:${name}`)).toBe(
          await git(root, 'rev-parse', `${first}:A`),
        )
        expect(await git(root, 'status', '--porcelain', '--', name)).toBe(`?? ${name}/private.csv`)
        expect(await read(path.join(project, 'private.csv'))).toBe('secret')
      })
    },
  )
})

describe('files whose edits git does not look at', () => {
  describe.each(['--assume-unchanged', '--skip-worktree'])('%s', (flag) => {
    test('are never overwritten', async () => {
      await withRepo(async (root, versioning, a) => {
        await writeFiles(a, { 'x.txt': 'one' })
        const first = await save(versioning, a)
        await writeFiles(a, { 'x.txt': 'two' })
        await save(versioning, a)
        await git(root, 'update-index', flag, 'A/x.txt')
        await writeFiles(a, { 'x.txt': 'mine' })
        await expectRefused(root, versioning, a, first, 'x.txt')
        expect(await read(path.join(a, 'x.txt'))).toBe('mine')
      })
    })

    test('are never removed', async () => {
      await withRepo(async (root, versioning, a) => {
        const first = await save(versioning, a)
        await writeFiles(a, { 'added.txt': 'two' })
        await save(versioning, a)
        await git(root, 'update-index', flag, 'A/added.txt')
        await writeFiles(a, { 'added.txt': 'mine' })
        await expectRefused(root, versioning, a, first, 'added.txt')
        expect(await read(path.join(a, 'added.txt'))).toBe('mine')
      })
    })
  })
})

describe('a repository inside the project', () => {
  /** Make `directory` a repository with one commit of what is in it. */
  async function makeRepository(directory: string) {
    await git(directory, 'init', '-q')
    await git(directory, 'add', '-A')
    await git(directory, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x')
  }

  test('that has lost its .git keeps its files', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await save(versioning, a)
      await writeFiles(a, { 'lib/code.txt': 'code' })
      await makeRepository(path.join(a, 'lib'))
      await save(versioning, a)
      // Git still records a repository here, so nothing added to it is ever saved.
      await fs.rm(path.join(a, 'lib', '.git'), { recursive: true, force: true })
      await writeFiles(a, { 'lib/notes.txt': 'mine' })
      await versioning.restore(a, first)
      expect(await read(path.join(a, 'lib', 'code.txt'))).toBe('code')
      expect(await read(path.join(a, 'lib', 'notes.txt'))).toBe('mine')
    })
  })

  test('keeps its uncommitted edits where the version has plain files', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'lib/code.txt': 'one' })
      const first = await save(versioning, a)
      await makeRepository(path.join(a, 'lib'))
      await git(root, 'rm', '-q', '-r', '--cached', '--', 'A/lib')
      await git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', '--', 'A/lib')
      await git(root, 'commit', '-q', '-m', 'lib is a repository')
      await writeFiles(a, { 'lib/code.txt': 'mine' })
      await expectRefused(root, versioning, a, first, 'lib/code.txt')
      expect(await read(path.join(a, 'lib', 'code.txt'))).toBe('mine')
    })
  })

  test('is not replaced over an ignored file', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'lib/code.txt': 'code' })
      await makeRepository(path.join(a, 'lib'))
      const withRepository = await save(versioning, a)
      await fs.rm(path.join(a, 'lib'), { recursive: true, force: true })
      await git(root, 'rm', '-q', '--cached', '--', 'A/lib')
      await fs.appendFile(path.join(root, '.gitignore'), 'lib\n')
      await git(root, 'commit', '-q', '-m', 'ignored')
      await writeFiles(a, { lib: 'mine' })
      await expectRefused(root, versioning, a, withRepository, 'lib')
      expect(await read(path.join(a, 'lib'))).toBe('mine')
    })
  })
})

describe('a linked folder', () => {
  test('never has an ignored file behind it overwritten', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await thenIgnored(root, versioning, { 'data/x.csv': 'old' }, 'data')
      const outside = path.join(path.dirname(root), 'data')
      await writeFiles(outside, { 'x.csv': 'mine' })
      await fs.rm(path.join(a, 'data'), { recursive: true })
      await linkFolder(outside, path.join(a, 'data'))
      await expectRefused(root, versioning, a, first, 'data')
      expect((await fs.lstat(path.join(a, 'data'))).isSymbolicLink()).toBe(true)
      expect(await read(path.join(outside, 'x.csv'))).toBe('mine')
    })
  })

  // Only a junction is gone through by git.
  describe.runIf(process.platform === 'win32')('a junction', () => {
    /** `A/data` is a junction to a folder outside the repository, with `files` saved. */
    async function withJunction(
      files: Record<string, string>,
      body: (
        root: string,
        versioning: LocalVersioning,
        a: string,
        outside: string,
        first: string,
      ) => Promise<void>,
    ) {
      await withRepo(async (root, versioning, a) => {
        const outside = path.join(path.dirname(root), 'data')
        await writeFiles(outside, files)
        await linkFolder(outside, path.join(a, 'data'))
        await body(root, versioning, a, outside, await save(versioning, a))
      })
    }

    test('is restored through when nothing behind it would change', async () => {
      await withJunction({ 'x.txt': 'same' }, async (_root, versioning, a, outside, first) => {
        await writeFiles(a, { 'src/Main.enso': 'main = 2\n' })
        await save(versioning, a)
        await versioning.restore(a, first)
        expect(await read(path.join(a, 'src', 'Main.enso'))).toBe('main = 1\n')
        expect((await fs.lstat(path.join(a, 'data'))).isSymbolicLink()).toBe(true)
        expect(await read(path.join(outside, 'x.txt'))).toBe('same')
      })
    })

    test('never has a saved file behind it overwritten', async () => {
      await withJunction({ 'x.txt': 'old' }, async (root, versioning, a, outside, first) => {
        await writeFiles(outside, { 'x.txt': 'new' })
        await save(versioning, a)
        await expectRefused(root, versioning, a, first, 'data/x.txt')
        expect(await read(path.join(outside, 'x.txt'))).toBe('new')
      })
    })

    test('never has a file created behind it', async () => {
      const files = { 'x.txt': 'x', 'z.txt': 'z' }
      await withJunction(files, async (root, versioning, a, outside, first) => {
        await fs.rm(path.join(outside, 'z.txt'))
        await save(versioning, a)
        await expectRefused(root, versioning, a, first, 'data/z.txt')
        await expect(fs.access(path.join(outside, 'z.txt'))).rejects.toBeDefined()
      })
    })

    test('never has a file behind it removed, nor itself, by a restore across a move', async () => {
      await withJunction({ 'x.txt': 'x' }, async (root, versioning, a, outside, first) => {
        await writeFiles(outside, { 'y.txt': 'y' })
        await save(versioning, a)
        const moved = await moveToC(root, versioning)
        await expectRefused(root, versioning, moved, first, 'data/y.txt')
        expect((await fs.lstat(path.join(moved, 'data'))).isSymbolicLink()).toBe(true)
        expect(await read(path.join(moved, 'data', 'x.txt'))).toBe('x')
        expect(await read(path.join(outside, 'y.txt'))).toBe('y')
      })
    })
  })
})

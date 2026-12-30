/**
 * @file What stops a save or a restore before anything changes: older ignore rules that would expose
 * a file, contents staged and then edited again, and unresolved conflicts.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { CommandError, runCommand } from '../../childProcess/runCommand.js'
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

/** An enabled repository with the projects `A` and `B`, saved, and an identity. */
async function withRepo(
  body: (root: string, versioning: LocalVersioning, a: string) => Promise<void>,
) {
  await withTempRepo(async (root) => {
    await writeFiles(root, {
      'A/package.yaml': 'name: A\n',
      'A/x.txt': 'one\n',
      'B/package.yaml': 'name: B\n',
      'B/y.txt': 'one\n',
    })
    const versioning = versioningFor(root)
    await versioning.init(root)
    await git(root, 'config', 'user.name', 'Tester')
    await git(root, 'config', 'user.email', 'tester@example.com')
    await git(root, 'config', 'core.autocrlf', 'false')
    await versioning.commit([path.join(root, 'A')], 'A')
    await versioning.commit([path.join(root, 'B')], 'B')
    await git(root, 'add', '--', '.gitignore')
    await git(root, 'commit', '-q', '-m', 'ignore rules')
    await body(root, versioning, path.join(root, 'A'))
  })
}

async function save(versioning: LocalVersioning, project: string, message = 'saved') {
  return (await versioning.commit([project], message)).id
}

/** Stage `staged` as the content of `file`, then leave `disk` in it. */
async function stageThenEdit(root: string, file: string, staged = 'staged\n', disk = 'edited\n') {
  await writeFiles(root, { [file]: staged })
  await git(root, 'add', '--', file)
  await writeFiles(root, { [file]: disk })
}

/** `HEAD`, the index and the status: what a refusal must leave as it was. */
const state = async (root: string) => [
  await git(root, 'rev-parse', 'HEAD'),
  await git(root, 'ls-files', '-s'),
  await git(root, 'status', '--porcelain', '--untracked-files=all', '--ignored'),
]

describe('a restore that would bring back older ignore rules', () => {
  /** Restoring `version` is refused, naming `file`, and changes nothing. */
  async function expectExposed(
    root: string,
    versioning: LocalVersioning,
    project: string,
    version: string,
    file: string,
  ) {
    const before = await state(root)
    const error = await versioning.restore(project, version).then(
      () => '',
      (failure: Error) => failure.message,
    )
    expect(error).toContain('would be saved from then on')
    expect(error).toContain(file)
    expect(await state(root)).toEqual(before)
    return error
  }

  test.each([
    ['a .gitignore the restore removes', {}, '.gitignore'],
    ['rules the older .gitignore does not have', { '.gitignore': '*.log\n' }, '.gitignore'],
    ['a nested .gitignore', {}, 'data/.gitignore'],
  ])('is refused: %s', async (_name, older, ignoreFile) => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, older)
      await writeFiles(a, { 'x.txt': 'two\n' })
      const first = (await save(versioning, a))!
      await writeFiles(a, { [ignoreFile]: '*.csv\n', 'data/secret.csv': 'secret' })
      await save(versioning, a)
      const error = await expectExposed(root, versioning, a, first, 'data/secret.csv')
      expect(error).toContain('.git/info/exclude')
      // What the message says helps.
      await fs.appendFile(path.join(root, '.git', 'info', 'exclude'), '/A/data/secret.csv\n')
      await versioning.restore(a, first)
      await writeFiles(a, { 'x.txt': 'three\n' })
      await save(versioning, a)
      expect(await git(root, 'ls-files', '--', 'A')).not.toContain('secret')
      expect(await read(path.join(a, 'data', 'secret.csv'))).toBe('secret')
    })
  })

  test('says only to move the file when the older rules take it back by name', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { '.gitignore': '!secret.csv\n' })
      const first = (await save(versioning, a))!
      await writeFiles(a, { '.gitignore': '*.csv\n', 'secret.csv': 'secret' })
      await save(versioning, a)
      const error = await expectExposed(root, versioning, a, first, 'secret.csv')
      expect(error).toContain('Move')
      expect(error).not.toContain('info/exclude')
    })
  })

  test('is refused across a move too', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const first = (await save(versioning, a))!
      const c = path.join(root, 'C')
      await fs.rename(a, c)
      await versioning.commitMove(a, c, 'A to C')
      await writeFiles(c, { '.gitignore': '*.csv\n', 'secret.csv': 'secret' })
      await save(versioning, c)
      await expectExposed(root, versioning, c, first, 'secret.csv')
    })
  })

  test('goes ahead when folders are ignored by rules the version has too', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { '.gitignore': 'build/\n/top/\ndeep/**/cache/\n*.tmp\n!keep.tmp\n' })
      await writeFiles(a, { 'x.txt': 'two\n' })
      const first = (await save(versioning, a))!
      await writeFiles(a, { 'x.txt': 'three\n' })
      await save(versioning, a)
      const ignored = ['build/o.txt', 'src/build/o.txt', 'top/a/b.txt', 'deep/1/2/cache/c', 'a.tmp']
      await writeFiles(a, Object.fromEntries(ignored.map((file) => [file, file])))
      await versioning.restore(a, first)
      expect(await read(path.join(a, 'x.txt'))).toBe('two\n')
    })
  })

  test('goes ahead when a rule from outside the project goes on ignoring the file', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const first = (await save(versioning, a))!
      await fs.appendFile(path.join(root, '.gitignore'), '*.csv\n')
      await writeFiles(a, { '.gitignore': '*.tmp\n', 'secret.csv': 'secret' })
      await save(versioning, a)
      await versioning.restore(a, first)
      expect(await read(path.join(a, 'secret.csv'))).toBe('secret')
    })
  })
})

describe('contents staged and then edited again', () => {
  test('stop a save and a restore, which name the file, until it is dealt with', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = (await git(root, 'log', '-1', '--format=%H', '--', 'A'))!
      await writeFiles(a, { 'x.txt': 'two\n' })
      await save(versioning, a)
      await stageThenEdit(root, 'A/x.txt')
      const before = await state(root)
      await expect(save(versioning, a)).rejects.toThrow('A/x.txt')
      await expect(versioning.restore(a, first)).rejects.toThrow('A/x.txt')
      expect((await versioning.status(a)).blocked).toContain('A/x.txt')
      expect(await state(root)).toEqual(before)
      await git(root, 'add', '--', 'A/x.txt')
      expect((await versioning.status(a)).blocked).toBeNull()
      expect(await save(versioning, a)).toBeTruthy()
    })
  })

  test.each([
    ['put back as saved', 'staged\n', 'one\n'],
    ['deleted', 'staged\n', null],
  ])('include a file then %s', async (_name, staged, disk) => {
    await withRepo(async (root, versioning, a) => {
      await stageThenEdit(root, 'A/x.txt', staged, disk ?? '')
      if (disk == null) await fs.rm(path.join(a, 'x.txt'))
      await expect(save(versioning, a)).rejects.toThrow('A/x.txt')
    })
  })

  test('of another project do not stop this one', async () => {
    await withRepo(async (root, versioning, a) => {
      await stageThenEdit(root, 'B/y.txt')
      await writeFiles(a, { 'x.txt': 'two\n' })
      expect((await versioning.status(a)).blocked).toBeNull()
      expect(await save(versioning, a)).toBeTruthy()
      expect(await git(root, 'show', ':B/y.txt')).toBe('staged')
    })
  })

  test.each([
    [
      'only staged',
      async (root: string, a: string) => {
        await writeFiles(a, { 'x.txt': 'two\n' })
        await git(root, 'add', '--', 'A/x.txt')
      },
    ],
    ['only edited', (_root: string, a: string) => writeFiles(a, { 'x.txt': 'two\n' })],
    [
      'staged and checked out with other line endings',
      async (root: string, a: string) => {
        await git(root, 'config', 'core.autocrlf', 'true')
        await writeFiles(a, { 'x.txt': 'two\r\n' })
        await git(root, 'add', '--', 'A/x.txt')
      },
    ],
    [
      'staged with CRLF before git was told to convert it',
      async (root: string, a: string) => {
        await writeFiles(a, { 'x.txt': 'two\r\n' })
        await git(root, 'add', '--', 'A/x.txt')
        await git(root, 'config', 'core.autocrlf', 'true')
      },
    ],
    [
      'staged and then only its mode or time changed',
      async (root: string, a: string) => {
        await writeFiles(a, { 'x.txt': 'two\n' })
        await git(root, 'add', '--', 'A/x.txt')
        await fs.chmod(path.join(a, 'x.txt'), 0o755)
        await fs.utimes(path.join(a, 'x.txt'), new Date(0), new Date(0))
      },
    ],
    [
      'added with intent only',
      async (root: string, a: string) => {
        await writeFiles(a, { 'new.txt': 'new\n' })
        await git(root, 'add', '-N', '--', 'A/new.txt')
      },
    ],
    [
      'no longer tracked, by hand',
      async (root: string) => void (await git(root, 'rm', '-q', '--cached', '--', 'A/x.txt')),
    ],
  ])('are not a file that is %s', async (_name, prepare) => {
    await withRepo(async (root, versioning, a) => {
      await prepare(root, a)
      expect((await versioning.status(a)).blocked).toBeNull()
      await expect(versioning.commit([a], 'saved')).resolves.toBeDefined()
    })
  })

  test('leave the save at a close quiet, but not the one before a change', async () => {
    await withRepo(async (root, versioning, a) => {
      await stageThenEdit(root, 'A/x.txt')
      const before = await state(root)
      expect(
        await versioning.commitIfEnabled([a], 'Saved on close', { quietWhenFilesWait: true }),
      ).toEqual({ id: null })
      await expect(versioning.commitIfEnabled([a], 'Before the switch')).rejects.toThrow('A/x.txt')
      expect(await state(root)).toEqual(before)
    })
  })

  test('are kept by a move out, which is not recorded', async () => {
    await withRepo(async (root, versioning, a) => {
      await stageThenEdit(root, 'A/x.txt')
      const head = await git(root, 'rev-parse', 'HEAD')
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      expect(await versioning.commitMove(a, outside, 'Moved')).toContain('A/x.txt')
      expect(await git(root, 'rev-parse', 'HEAD')).toBe(head)
      expect(await git(root, 'show', ':A/x.txt')).toBe('staged')
    })
  })

  test('are not what a failed save of the app leaves behind', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'mine.txt': 'mine\n' })
      await git(root, 'add', '--', 'A/mine.txt')
      await writeFiles(a, { 'x.txt': 'two\n' })
      const real = vi.mocked(runGit).getMockImplementation()!
      vi.mocked(runGit).mockImplementation((cwd, args, options) =>
        args.includes('commit') ?
          Promise.reject(new CommandError('git', 1, '', 'cannot commit'))
        : real(cwd, args, options),
      )
      try {
        await expect(save(versioning, a)).rejects.toThrow('cannot commit')
      } finally {
        vi.mocked(runGit).mockImplementation(real)
      }
      // What the user had staged stays staged; what the save staged does not.
      expect(await git(root, 'diff', '--cached', '--name-only')).toBe('A/mine.txt')
      await writeFiles(a, { 'x.txt': 'three\n' })
      expect((await versioning.status(a)).blocked).toBeNull()
      expect(await save(versioning, a)).toBeTruthy()
    })
  })
})

describe('unresolved conflicts', () => {
  /** A conflict in `file`, as `git stash apply` leaves one. */
  async function conflict(root: string, file: string) {
    await writeFiles(root, { [file]: 'stashed\n' })
    await git(root, 'stash', 'push', '-q')
    await writeFiles(root, { [file]: 'committed\n' })
    await git(root, 'commit', '-q', '-a', '-m', 'meanwhile')
    await git(root, 'stash', 'apply', '-q').catch(() => {})
    expect(await git(root, 'ls-files', '-u')).not.toBe('')
  }

  test.each(['A/x.txt', 'B/y.txt'])(
    'in %s stop a save and a restore until resolved, like a merge',
    async (file) => {
      await withRepo(async (root, versioning, a) => {
        const first = await git(root, 'log', '-1', '--format=%H', '--', 'A')
        await writeFiles(a, { 'x.txt': 'two\n' })
        await save(versioning, a)
        await conflict(root, file)
        const before = await state(root)
        await expect(save(versioning, a)).rejects.toThrow(/conflict/i)
        await expect(versioning.restore(a, first)).rejects.toThrow(file)
        expect((await versioning.status(a)).blocked).toContain(file)
        expect(
          await versioning.commitIfEnabled([a], 'Saved on close', { quietWhenFilesWait: true }),
        ).toEqual({ id: null })
        expect(await state(root)).toEqual(before)
        await writeFiles(root, { [file]: 'resolved\n' })
        await git(root, 'add', '--', file)
        await git(root, 'commit', '-q', '-m', 'resolved')
        expect((await versioning.status(a)).blocked).toBeNull()
      })
    },
  )
})

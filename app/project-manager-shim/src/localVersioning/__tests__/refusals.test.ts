/**
 * @file What stops a save or a restore before anything changes: older ignore rules that would expose
 * a file, contents staged and then edited again, and unresolved conflicts.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { allowForRealIo } from '../../__tests__/timeBudget.js'
import { CommandError, runCommand } from '../../childProcess/runCommand.js'
import { findRepoRoot, runGit } from '../git.js'
import type { LocalVersioning } from '../index.js'
import { ignoresCaseIn, versioningFor, withTempRepo, writeFiles } from './testRepo.js'

// Real git processes, as in `localVersioning.test.ts`.
allowForRealIo()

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
      expect(error).toContain(path.join('.git', 'info', 'exclude'))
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

  test('reads the older rules as git would check them out', async () => {
    await withRepo(async (root, versioning, a) => {
      // What is checked out lacks a rule that the saved file has.
      await git(root, 'config', 'filter.more.smudge', 'sed /csv/d')
      await git(root, 'config', 'filter.more.clean', 'cat')
      await writeFiles(root, { '.gitattributes': 'A/.gitignore filter=more\n' })
      await writeFiles(a, { '.gitignore': '*.csv\n' })
      const first = (await save(versioning, a))!
      await writeFiles(a, { '.gitignore': '*.csv\n', 'secret.csv': 'secret' })
      await save(versioning, a)
      await expectExposed(root, versioning, a, first, 'secret.csv')
    })
  })

  test('knows an ignore file by any spelling of its name, where case is ignored', async () => {
    await withRepo(async (root, versioning, a) => {
      if (!(await ignoresCaseIn(root))) return
      await writeFiles(a, { '.GITIGNORE': '*.log\n' })
      const first = (await save(versioning, a))!
      await fs.rm(path.join(a, '.GITIGNORE'))
      await writeFiles(a, { '.gitignore': '*.log\n', 'x.txt': 'two\n', 'a.log': 'log' })
      await save(versioning, a)
      // The older file, under its other name, ignores the log just the same.
      await versioning.restore(a, first)
      expect(await read(path.join(a, 'x.txt'))).toBe('one\n')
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

  test.each(['relative', 'absolute'])(
    'is refused when it rewrites the excludes file that ignores the file (%s path)',
    async (kind) => {
      await withRepo(async (root, versioning, a) => {
        const file = kind === 'relative' ? 'A/private-exclude' : path.join(a, 'private-exclude')
        await git(root, 'config', 'core.excludesFile', file)
        await writeFiles(a, { 'private-exclude': '*.log\n' })
        const first = (await save(versioning, a))!
        await writeFiles(a, { 'private-exclude': '*.csv\n', 'secret.csv': 'secret' })
        await save(versioning, a)
        await expectExposed(root, versioning, a, first, 'secret.csv')
      })
    },
  )

  test('is refused when the excludes file would be saved first and then removed', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(root, 'config', 'core.excludesFile', 'A/private-exclude')
      await writeFiles(a, { 'x.txt': 'two\n' })
      const first = (await save(versioning, a))!
      // Neither tracked nor ignored: the save before the restore takes it, the restore removes it.
      await writeFiles(a, { 'private-exclude': '*.csv\n', 'secret.csv': 'secret' })
      await expectExposed(root, versioning, a, first, 'secret.csv')
    })
  })

  test('goes ahead when an excludes file named relative to the repository ignores the file', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(root, 'config', 'core.excludesFile', 'private-exclude')
      await writeFiles(root, { 'private-exclude': '*.csv\n' })
      await writeFiles(a, { 'x.txt': 'two\n' })
      const first = (await save(versioning, a))!
      await writeFiles(a, { 'x.txt': 'three\n', 'secret.csv': 'secret' })
      await save(versioning, a)
      await versioning.restore(a, first)
      expect(await read(path.join(a, 'x.txt'))).toBe('two\n')
      expect(await read(path.join(a, 'secret.csv'))).toBe('secret')
    })
  })

  test("goes ahead when the user's own excludes file ignores the file, for a project at the root", async () => {
    await withRepo(async (root, versioning) => {
      // As `~/.gitignore` often is: absolute, and outside the repository.
      const file = path.join(path.dirname(root), 'my-excludes')
      await fs.writeFile(file, '*.csv\n')
      await git(root, 'config', 'core.excludesFile', file)
      await writeFiles(root, { 'package.yaml': 'name: Root\n', 'x.txt': 'two\n' })
      const first = (await save(versioning, root))!
      await writeFiles(root, { 'x.txt': 'three\n', 'secret.csv': 'secret' })
      await save(versioning, root)
      await versioning.restore(root, first)
      expect(await read(path.join(root, 'x.txt'))).toBe('two\n')
      expect(await read(path.join(root, 'secret.csv'))).toBe('secret')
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
      const blocked = (await versioning.status(a)).blocked
      expect(blocked).toContain('A/x.txt')
      expect(blocked).toContain('git commit -m ')
      // Where to run them: inside the project, the paths would match nothing, silently.
      expect(blocked).toContain(`In the folder ${await findRepoRoot(root)}`)
      expect(blocked).toContain('git reset -- ')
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

  test.each(['within', 'out of'])(
    'are saved as a version of their own before a move %s the repository is recorded',
    async (where) => {
      await withRepo(async (root, versioning, a) => {
        await stageThenEdit(root, 'A/x.txt')
        const blob = await git(root, 'rev-parse', ':A/x.txt')
        const moved = where === 'within' ? path.join(root, 'C') : path.join(path.dirname(root), 'A')
        await fs.rename(a, moved)
        expect(await versioning.commitMove(a, moved, 'Moved')).toBeUndefined()
        const holding = await git(root, 'log', '--format=%s', `--find-object=${blob}`, 'HEAD')
        expect(holding).toContain('staged copy')
        const trailer = where === 'within' ? 'Enso-Moved-From: A' : 'Enso-Moved-Out: A'
        expect(await git(root, 'log', '-1', '--format=%B')).toContain(trailer)
        expect(await git(root, 'diff', '--cached', '--name-only')).toBe('')
        if (where === 'within') {
          expect((await versioning.status(moved)).blocked).toBeNull()
          expect(await git(root, 'show', 'HEAD:C/x.txt')).toBe('edited')
        }
      })
    },
  )

  test.each(['within', 'out of'])(
    'are kept through a move %s a repository with no version yet',
    async (where) => {
      await withTempRepo(async (root) => {
        const a = path.join(root, 'A')
        await writeFiles(a, { 'package.yaml': 'name: A\n' })
        const versioning = versioningFor(root)
        await versioning.init(root)
        await git(root, 'config', 'user.name', 'Tester')
        await git(root, 'config', 'user.email', 'tester@example.com')
        await stageThenEdit(root, 'A/x.txt')
        const blob = await git(root, 'rev-parse', ':A/x.txt')
        const moved = where === 'within' ? path.join(root, 'C') : path.join(path.dirname(root), 'A')
        await fs.rename(a, moved)
        expect(await versioning.commitMove(a, moved, 'Moved')).toBeUndefined()
        const holding = await git(root, 'log', '--format=%s', `--find-object=${blob}`, 'HEAD')
        expect(holding).toContain('staged copy')
        expect(await git(root, 'ls-files', '--', 'A')).toBe('')
      })
    },
  )

  test('is a staged empty file that was deleted', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'empty.txt': '' })
      await git(root, 'add', '--', 'A/empty.txt')
      await fs.rm(path.join(a, 'empty.txt'))
      expect((await versioning.status(a)).blocked).toContain('A/empty.txt')
    })
  })

  test('are not a file whose staged copy is on another branch', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(root, 'checkout', '-q', '-b', 'other')
      await writeFiles(a, { 'x.txt': 'elsewhere\n' })
      await git(root, 'commit', '-q', '-m', 'on another branch', '--', 'A/x.txt')
      await git(root, 'checkout', '-q', '-')
      await stageThenEdit(root, 'A/x.txt', 'elsewhere\n')
      expect((await versioning.status(a)).blocked).toBeNull()
    })
  })

  test('are not a file whose staged copy only a merge holds, however git log is set up', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(root, 'config', 'log.diffMerges', 'off')
      const commit = async (content: string) => {
        await writeFiles(a, { 'x.txt': content })
        await git(root, 'commit', '-q', '-m', content, '--', 'A/x.txt')
      }
      await git(root, 'checkout', '-q', '-b', 'theirs')
      await commit('theirs\n')
      await git(root, 'checkout', '-q', '-')
      await git(root, 'checkout', '-q', '-b', 'merged')
      await commit('mine\n')
      await git(root, 'merge', '-q', 'theirs').catch(() => {})
      await writeFiles(a, { 'x.txt': 'resolved\n' })
      await git(root, 'commit', '-q', '-a', '-m', 'merged')
      await git(root, 'checkout', '-q', '-')
      await stageThenEdit(root, 'A/x.txt', 'resolved\n')
      expect((await versioning.status(a)).blocked).toBeNull()
    })
  })

  test('a lock left on the branch is named, not taken for another commit', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const branch = await git(root, 'symbolic-ref', '--short', 'HEAD')
      await writeFiles(root, { [`.git/refs/heads/${branch}.lock`]: '' })
      await expect(save(versioning, a)).rejects.toThrow(`${branch}.lock`)
    })
  })

  test('are not what a failed save of the app leaves behind', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'mine.txt': 'mine\n' })
      await git(root, 'add', '--', 'A/mine.txt')
      await writeFiles(a, { 'x.txt': 'two\n' })
      const real = vi.mocked(runGit).getMockImplementation()!
      vi.mocked(runGit).mockImplementation((cwd, args, options) =>
        args.includes('commit-tree') ?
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

describe('what only looks like a staged copy edited again', () => {
  /** Neither the status nor a save pauses. */
  async function expectNoPause(versioning: LocalVersioning, a: string) {
    expect((await versioning.status(a)).blocked).toBeNull()
    await expect(versioning.commit([a], 'saved')).resolves.toBeDefined()
  }

  test('is not a staged copy that a version holds', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      await save(versioning, a)
      await stageThenEdit(root, 'A/x.txt', 'one\n', 'three\n')
      await expectNoPause(versioning, a)
    })
  })

  test('is not a staged file renamed on disk, whose content is still there', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'new.txt': 'new content\n' })
      await git(root, 'add', '--', 'A/new.txt')
      await fs.rename(path.join(a, 'new.txt'), path.join(a, 'renamed.txt'))
      await expectNoPause(versioning, a)
      expect(await git(root, 'show', 'HEAD:A/renamed.txt')).toBe('new content')
    })
  })

  test('is not CRLF staged, with only the line endings rewritten since', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\r\n' })
      await git(root, 'add', '--', 'A/x.txt')
      await git(root, 'config', 'core.autocrlf', 'true')
      await writeFiles(a, { 'x.txt': 'two\n' })
      await expectNoPause(versioning, a)
    })
  })

  test('is not CRLF staged in a file marked -diff, with only the line endings rewritten', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(root, { '.gitattributes': '*.dat -diff\n' })
      await writeFiles(a, { 'n.dat': 'one\r\ntwo\r\n' })
      await git(root, 'add', '--', 'A/n.dat')
      await writeFiles(a, { 'n.dat': 'one\ntwo\n' })
      expect((await versioning.status(a)).blocked).toBeNull()
      await writeFiles(a, { 'n.dat': 'one\nthree\n' })
      expect((await versioning.status(a)).blocked).toContain('A/n.dat')
    })
  })

  test('is not a file added with git add -N and deleted, which a restore clears away', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      await save(versioning, a)
      await writeFiles(a, { 'intent.txt': 'intent\n' })
      await git(root, 'add', '-N', '--', 'A/intent.txt')
      await fs.rm(path.join(a, 'intent.txt'))
      expect((await versioning.status(a)).blocked).toBeNull()
      const older = (await versioning.log(a)).at(-1)!.id
      await versioning.restore(a, older)
      expect(await read(path.join(a, 'x.txt'))).toBe('one\n')
    })
  })

  test('is not a staged file outside a sparse checkout', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'data/x.csv': 'x\n' })
      await save(versioning, a)
      await writeFiles(a, { 'data/x.csv': 'staged\n' })
      await git(root, 'add', '--', 'A/data/x.csv')
      await git(root, 'sparse-checkout', 'set', '--no-cone', '/*', '!/A/data/')
      expect((await versioning.status(a)).blocked).toBeNull()
    })
  })

  test.runIf(process.platform === 'linux')('is not a staged symbolic link', async () => {
    await withRepo(async (root, versioning, a) => {
      await fs.symlink('x.txt', path.join(a, 'link'))
      await git(root, 'add', '--', 'A/link')
      await expectNoPause(versioning, a)
    })
  })

  test('takes no more git calls for many staged files than for one', async () => {
    const calls = async (count: number) => {
      let used = 0
      await withRepo(async (root, versioning, a) => {
        await git(root, 'config', 'core.autocrlf', 'true')
        const files = Array.from({ length: count }, (_, i) => [`f${i}.txt`, `${i}\r\n`])
        await writeFiles(a, Object.fromEntries(files))
        await git(root, 'add', '--', 'A')
        vi.mocked(runGit).mockClear()
        await versioning.commit([a], 'saved')
        used = vi.mocked(runGit).mock.calls.length
      })
      return used
    }
    expect(await calls(12)).toBe(await calls(1))
  })
})

/** Run `act` just before the first git call that `matches` picks, then carry on. */
async function justBefore(
  matches: (args: readonly string[]) => boolean,
  act: () => Promise<unknown>,
  body: () => Promise<void>,
) {
  const real = vi.mocked(runGit).getMockImplementation()!
  let done = false
  vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
    if (!done && matches(args)) {
      done = true
      await act()
    }
    return real(cwd, args, options)
  })
  try {
    await body()
  } finally {
    vi.mocked(runGit).mockImplementation(real)
  }
}

/** Picks the git call that follows the one that moves `HEAD`. */
function afterTheCommit() {
  let committed = false
  return (args: readonly string[]) => {
    if (committed) return true
    committed = args.includes('update-ref')
    return false
  }
}

/** The git calls `operation` makes, in a repository where `count` files of `A` were staged. */
async function callsWithStaged(
  count: number,
  operation: (
    root: string,
    versioning: LocalVersioning,
    a: string,
    files: string[],
  ) => Promise<void>,
) {
  let used = 0
  await withRepo(async (root, versioning, a) => {
    const files = Array.from({ length: count }, (_, i) => `f${i}.txt`)
    await writeFiles(a, Object.fromEntries(files.map((file) => [file, `${file}\n`])))
    await git(root, 'add', '--', 'A')
    await operation(root, versioning, a, files)
    used = vi.mocked(runGit).mock.calls.length
  })
  return used
}

describe('git calls do not grow with the number of files', () => {
  test('when a project with staged files is moved', async () => {
    const calls = (count: number) =>
      callsWithStaged(count, async (root, versioning, a) => {
        const moved = path.join(root, 'C')
        await fs.rename(a, moved)
        vi.mocked(runGit).mockClear()
        expect(await versioning.commitMove(a, moved, 'A to C')).toBeUndefined()
      })
    expect(await calls(12)).toBe(await calls(1))
  })

  test('when the status names staged files that were edited again', async () => {
    const calls = (count: number) =>
      callsWithStaged(count, async (_root, versioning, a, files) => {
        await writeFiles(a, Object.fromEntries(files.map((file) => [file, 'edited\n'])))
        vi.mocked(runGit).mockClear()
        expect((await versioning.status(a)).blocked).toContain('A/f0.txt')
      })
    expect(await calls(12)).toBe(await calls(1))
  })
})

describe('what the user does with git while a version is saved', () => {
  test('stays staged: a change staged just after the commit', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n', 'new.txt': 'new\n' })
      const stageByHand = async () => {
        await writeFiles(a, { 'x.txt': 'by hand\n' })
        await git(root, 'add', '--', 'A/x.txt')
      }
      await justBefore(afterTheCommit(), stageByHand, async () => {
        expect(await save(versioning, a)).toBeTruthy()
      })
      expect(await git(root, 'show', ':A/x.txt')).toBe('by hand')
      expect(await git(root, 'diff', '--cached', '--name-only')).toBe('A/x.txt')
      expect(await git(root, 'show', 'HEAD:A/x.txt')).toBe('two')
    })
  })

  test('is not undone: a commit just after the save’s own', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const commitByHand = async () => {
        await writeFiles(a, { 'x.txt': 'by hand\n' })
        await git(root, 'commit', '-q', '-m', 'by hand', '--', 'A/x.txt')
      }
      await justBefore(afterTheCommit(), commitByHand, async () => {
        await save(versioning, a)
      })
      expect(await git(root, 'diff', '--cached', '--name-only')).toBe('')
      expect(await git(root, 'show', 'HEAD:A/x.txt')).toBe('by hand')
    })
  })

  test('is no success when the index cannot be updated afterwards', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const lock = path.join(root, '.git', 'index.lock')
      const takeTheLock = () => fs.writeFile(lock, '')
      await justBefore(afterTheCommit(), takeTheLock, async () => {
        await expect(save(versioning, a)).rejects.toThrow(/was saved.*may be deleted/s)
      })
      await fs.rm(lock)
      expect(await git(root, 'show', 'HEAD:A/x.txt')).toBe('two')
      // The next save puts the index right.
      expect((await versioning.status(a)).blocked).toBeNull()
      await save(versioning, a)
      expect(await git(root, 'status', '--porcelain', '--', 'A')).toBe('')
    })
  })

  test('is taken in by a second try: a commit while the save was at work', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const commitByHand = () => git(root, 'commit', '--allow-empty', '-q', '-m', 'by hand')
      const moves = (args: readonly string[]) => args.includes('update-ref')
      await justBefore(moves, commitByHand, async () => {
        expect(await save(versioning, a)).toBeTruthy()
      })
      expect(await git(root, 'log', '-2', '--format=%s')).toBe('saved\nby hand')
    })
  })

  test('is said in plain words when commits go on arriving', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const real = vi.mocked(runGit).getMockImplementation()!
      vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
        if (args.includes('update-ref'))
          await git(root, 'commit', '--allow-empty', '-q', '-m', 'by hand')
        return real(cwd, args, options)
      })
      try {
        await expect(save(versioning, a)).rejects.toThrow(/^Another commit was being made/)
      } finally {
        vi.mocked(runGit).mockImplementation(real)
      }
    })
  })
})

describe('an edit made in the same instant as the index was written', () => {
  // By what git compares, such an edit leaves the file as it was: the same size and time, written
  // in place. That the index is no later than the file is all that makes git read it again.
  test.each([0.25, 0.1236, 0.9996])('is saved (at %s of a second)', async (fraction) => {
    await withRepo(async (root, versioning, a) => {
      // The one thing a test cannot set.
      await git(root, 'config', 'core.trustctime', 'false')
      const file = path.join(a, 'x.txt')
      const instant = Math.floor(Date.now() / 1000) - 10 + fraction
      await writeFiles(a, { 'x.txt': 'two\n' })
      await fs.utimes(file, instant, instant)
      await git(root, 'commit', '-q', '-m', 'two', '--', 'A/x.txt')
      await fs.utimes(path.join(root, '.git', 'index'), instant, instant)
      await writeFiles(a, { 'x.txt': 'six\n' })
      await fs.utimes(file, instant, instant)
      // Git itself sees it (without writing the index, which would settle the matter).
      const status = ['--no-optional-locks', 'status', '--porcelain', '--', 'A/x.txt']
      expect(await git(root, ...status)).toBe('M A/x.txt')
      await save(versioning, a)
      expect(await git(root, 'show', 'HEAD:A/x.txt')).toBe('six')
    })
  })
})

describe('a repository set up in less usual ways', () => {
  test('keeps its split index whole through a save and a move out', async () => {
    await withRepo(async (root, versioning, a) => {
      for (const [key, value] of [
        ['core.splitIndex', 'true'],
        ['splitIndex.maxPercentChange', '0'],
        ['splitIndex.sharedIndexExpire', 'now'],
      ]) {
        await git(root, 'config', key!, value!)
      }
      await git(root, 'update-index', '--split-index')
      await writeFiles(a, { 'x.txt': 'two\n' })
      await save(versioning, a)
      expect(await git(root, 'ls-files')).toContain('A/x.txt')
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      await versioning.commitMove(a, outside, 'Moved')
      expect(await git(root, 'ls-files')).toContain('B/y.txt')
    })
  })

  test('keeps a copy staged, and edited again, while the save is at work', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'new.txt': 'new\n' })
      let checked = false
      // Just after the check of what is staged.
      const afterTheCheck = (args: readonly string[]) => {
        if (checked) return true
        checked = args.includes('diff') && args.includes('--cached')
        return false
      }
      await justBefore(
        afterTheCheck,
        () => stageThenEdit(root, 'A/x.txt'),
        async () => {
          await save(versioning, a).catch(() => {})
        },
      )
      expect(await git(root, 'show', ':A/x.txt')).toBe('staged')
    })
  })

  test('is not packed where automatic maintenance is turned off', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(root, 'config', 'maintenance.auto', 'false')
      await writeFiles(a, { 'x.txt': 'two\n' })
      vi.mocked(runGit).mockClear()
      await save(versioning, a)
      const calls = () => vi.mocked(runGit).mock.calls.map(([, args]) => args)
      await vi.waitFor(() => expect(calls().flat()).toContain('maintenance.auto'))
      // Queued behind the maintenance.
      await versioning.status(a)
      expect(calls().flat()).not.toContain('gc')
    })
  })
})

describe('after a save', () => {
  test('git is let pack the repository, and its failure is ignored', async () => {
    await withRepo(async (_root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n' })
      const real = vi.mocked(runGit).getMockImplementation()!
      let packed = 0
      vi.mocked(runGit).mockImplementation((cwd, args, options) => {
        if (!args.includes('gc')) return real(cwd, args, options)
        expect(args).toContain('--auto')
        packed++
        return Promise.reject(new CommandError('git', 1, '', 'cannot pack'))
      })
      try {
        expect(await save(versioning, a)).toBeTruthy()
        await vi.waitFor(() => expect(packed).toBe(1))
      } finally {
        vi.mocked(runGit).mockImplementation(real)
      }
    })
  })
})

/** What the app would leave behind: every file under `root` but git's objects. */
async function fingerprint(root: string) {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true })
  const lines = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .filter((file) => !file.includes(`${path.sep}objects${path.sep}`))
      .map(async (file) => {
        const stat = await fs.stat(file).catch(() => null)
        return `${file} ${stat?.size} ${stat?.mtimeMs}`
      }),
  )
  return lines.sort().join('\n')
}

/**
 * Run the operation `prepare` returns, copying the repository before a git call whenever something
 * in it has changed: each copy is what the app would leave if it ended there. `after` gets each.
 */
async function endedAtEveryStep(
  prepare: (
    root: string,
    versioning: LocalVersioning,
    a: string,
  ) => Promise<() => Promise<unknown>>,
  after: (root: string, versioning: LocalVersioning, a: string) => Promise<void>,
) {
  const real = vi.mocked(runGit).getMockImplementation()!
  await withRepo(async (root, versioning, a) => {
    const operation = await prepare(root, versioning, a)
    const copies: string[] = []
    const calls: Promise<unknown>[] = []
    let seen = ''
    const copyIfChanged = async () => {
      const now = await fingerprint(root)
      if (now !== seen) {
        seen = now
        const copy = path.join(path.dirname(root), `ended-${copies.length}`)
        copies.push(copy)
        await fs.cp(root, copy, { recursive: true, preserveTimestamps: true })
      }
    }
    vi.mocked(runGit).mockImplementation((cwd, args, options) => {
      const call = copyIfChanged().then(() => real(cwd, args, options))
      calls.push(call)
      return call
    })
    try {
      await operation()
    } finally {
      vi.mocked(runGit).mockImplementation(real)
    }
    // The maintenance after a save makes calls when the save has answered. A copy still being
    // made then would write over the files of the check below.
    await Promise.allSettled(calls)
    // As it was, staged, and committed: fewer would mean the states went unseen.
    expect(copies.length).toBeGreaterThan(1)
    for (const copy of copies) {
      // A copy is another folder: it takes a consent of its own.
      await versioning.enable(copy)
      await after(copy, versioning, path.join(copy, 'A'))
    }
  })
}

describe('what was told to git by hand and the disk does not show', () => {
  /** The mode and name of each file of `A` in `HEAD`. */
  const committed = async (root: string) =>
    (await git(root, 'ls-tree', '-r', 'HEAD', '--', 'A'))
      .split('\n')
      .map((line) => `${line.slice(0, 6)} ${line.slice(line.indexOf('\t') + 1)}`)

  test.each([
    [
      'a file added despite an ignore rule',
      async (root: string) => {
        await writeFiles(root, { 'A/keep.bak': 'keep' })
        await git(root, 'add', '-f', '--', 'A/keep.bak')
      },
      (files: string[]) => expect(files).toContain('100644 A/keep.bak'),
    ],
    [
      'an ignored file taken out of git',
      async (root: string) => {
        await writeFiles(root, { 'A/.gitignore': 'x.txt\n' })
        await git(root, 'rm', '-q', '--cached', '--', 'A/x.txt')
      },
      (files: string[]) => expect(files).not.toContain('100644 A/x.txt'),
    ],
    [
      'a file made executable',
      async (root: string) => {
        await git(root, 'config', 'core.filemode', 'false')
        await git(root, 'update-index', '--chmod=+x', '--', 'A/x.txt')
      },
      (files: string[]) => expect(files).toContain('100755 A/x.txt'),
    ],
  ])('is saved as it was told: %s', async (_name, tell, check) => {
    await withRepo(async (root, versioning, a) => {
      await tell(root)
      expect((await versioning.status(a)).blocked).toBeNull()
      await save(versioning, a)
      check(await committed(root))
      expect(await git(root, 'diff', '--cached', '--name-only')).toBe('')
    })
  })

  test('leaves what is staged of another project alone', async () => {
    await withRepo(async (root, versioning, a) => {
      const b = 'B/y.txt'
      await writeFiles(root, { [b]: 'staged\n', 'B/new.txt': 'new\n' })
      await git(root, 'add', '--', 'B')
      await writeFiles(a, { 'x.txt': 'two\n' })
      const staged = await git(root, 'diff', '--cached', '--raw')
      const saved = (await save(versioning, a))!
      expect(await git(root, 'show', '--name-only', '--format=', saved)).toBe('A/x.txt')
      expect(await git(root, 'diff', '--cached', '--raw')).toBe(staged)
    })
  })
})

describe('a save or a restore cut off at any step', () => {
  /** Whatever was cut off, the next save works, and leaves the project as it is on disk. */
  async function expectStillSaves(root: string, versioning: LocalVersioning, a: string) {
    await writeFiles(a, { 'x.txt': 'after the end\n' })
    expect((await versioning.status(a)).blocked).toBeNull()
    await versioning.commit([a], 'after')
    expect(await git(root, 'status', '--porcelain', '--', 'A')).toBe('')
    expect(await git(root, 'show', 'HEAD:A/x.txt')).toBe('after the end')
  }

  test('leaves nothing that stops the next save (save)', { timeout: 600_000 }, async () => {
    await endedAtEveryStep(async (root, versioning, a) => {
      await writeFiles(a, { 'staged.txt': 'staged only\n' })
      await git(root, 'add', '--', 'A/staged.txt')
      await writeFiles(a, { 'x.txt': 'two\n', 'new.txt': 'new\n' })
      return () => versioning.commit([a], 'cut off')
    }, expectStillSaves)
  })

  test('leaves nothing that stops the next save (restore)', { timeout: 600_000 }, async () => {
    await endedAtEveryStep(async (_root, versioning, a) => {
      const first = (await save(versioning, a)) ?? ''
      await writeFiles(a, { 'x.txt': 'two\n', 'new.txt': 'new\n' })
      await save(versioning, a)
      await writeFiles(a, { 'x.txt': 'three\n' })
      const [, older] = await versioning.log(a)
      return () => versioning.restore(a, first || older!.id)
    }, expectStillSaves)
  })

  test('leaves nothing that stops another project’s save (move out)', async () => {
    await endedAtEveryStep(
      async (root, versioning, a) => {
        await writeFiles(a, { 'staged.txt': 'staged only\n' })
        await git(root, 'add', '--', 'A/staged.txt')
        await writeFiles(a, { 'staged.txt': 'edited since\n' })
        const outside = path.join(path.dirname(root), 'A')
        await fs.rename(a, outside)
        return async () => expect(await versioning.commitMove(a, outside, 'Moved')).toBeUndefined()
      },
      async (root, versioning) => {
        const b = path.join(root, 'B')
        await writeFiles(b, { 'new.txt': 'new\n' })
        expect((await versioning.status(b)).blocked).toBeNull()
        expect((await versioning.commit([b], 'after')).id).toBeTruthy()
      },
    )
  })

  test('by a lock on the index leaves the index as it was', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'x.txt': 'two\n', 'new.txt': 'new\n' })
      await git(root, 'rm', '-q', '--cached', '--', 'A/x.txt')
      const index = () => git(root, 'ls-files', '-s')
      const before = await index()
      const head = await git(root, 'rev-parse', 'HEAD')
      const lock = path.join(root, '.git', 'index.lock')
      const real = vi.mocked(runGit).getMockImplementation()!
      vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
        if (args.includes('commit') || args.includes('commit-tree')) await fs.writeFile(lock, '')
        return real(cwd, args, options)
      })
      try {
        await expect(versioning.commit([a], 'saved')).rejects.toThrow('index.lock')
      } finally {
        vi.mocked(runGit).mockImplementation(real)
      }
      await fs.rm(lock)
      expect(await git(root, 'rev-parse', 'HEAD')).toBe(head)
      expect(await index()).toBe(before)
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

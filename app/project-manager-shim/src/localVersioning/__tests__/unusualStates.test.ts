/**
 * @file Rare states of a project or its repository that must not stop saving, lose a version or
 * leave a change half made.
 */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { CommandError, runCommand } from '../../childProcess/runCommand.js'
import { runGit } from '../git.js'
import type { LocalVersioning } from '../index.js'
import { ignoresCaseIn, versioningFor, withTempRepo, writeFiles } from './testRepo.js'

// Real git processes, as in `localVersioning.test.ts`.
vi.setConfig({ testTimeout: 30_000 })

vi.mock('../git.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../git.js')>()
  return { ...actual, runGit: vi.fn(actual.runGit) }
})

const git = (cwd: string, ...args: string[]) =>
  runCommand('git', args, { cwd }).then(({ stdout }) => stdout.trim())

const read = (file: string) => fs.readFile(file, 'utf8')

/** An enabled repository with the projects `A` and `B`, and an identity. */
async function withRepo(
  body: (root: string, versioning: LocalVersioning, a: string) => Promise<void>,
) {
  await withTempRepo(async (root) => {
    await writeFiles(root, {
      'A/package.yaml': 'name: A\n',
      'A/src/Main.enso': 'main = 1\n',
      'A/.enso/project.json': '{}\n',
      'B/package.yaml': 'name: B\n',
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

/** A git call that makes or records a commit, whichever way the save takes. */
const commits = (args: readonly string[]) => args.includes('commit') || args.includes('commit-tree')

/** Run `act` just before the first git call that `matches` picks, then carry on. */
async function meanwhile(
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

const tracked = (root: string, folder: string) =>
  git(root, 'ls-tree', '-r', '--name-only', 'HEAD', '--', folder)

const staged = (root: string) => git(root, 'diff', '--cached', '--name-status')

describe('a file replaced by a folder of its name, or a folder by a file', () => {
  const file = async (a: string) => {
    await fs.rm(path.join(a, 'notes'), { recursive: true, force: true })
    await writeFiles(a, { notes: 'a file' })
  }
  const folder = async (a: string) => {
    await fs.rm(path.join(a, 'notes'), { recursive: true, force: true })
    await writeFiles(a, { 'notes/x.txt': 'in a folder' })
  }

  describe.each([
    ['a folder', file, folder, ['A/notes/x.txt', 'A/notes']],
    ['a file', folder, file, ['A/notes', 'A/notes/x.txt']],
  ])('becoming %s', (_name, before, after, [now, gone]) => {
    test('is saved, and the next change is too', async () => {
      await withRepo(async (root, versioning, a) => {
        await before(a)
        await save(versioning, a)
        await after(a)
        await save(versioning, a, 'swapped')
        expect((await tracked(root, 'A')).split('\n')).toContain(now)
        expect((await tracked(root, 'A')).split('\n')).not.toContain(gone)
        await writeFiles(a, { 'src/Main.enso': 'main = 2\n' })
        expect(await save(versioning, a)).toBeTruthy()
        expect(await git(root, 'status', '--porcelain', '--', 'A')).toBe('')
      })
    })

    test('can be restored from and to, saved or not', async () => {
      await withRepo(async (root, versioning, a) => {
        await before(a)
        const first = await save(versioning, a)
        await after(a)
        await versioning.restore(a, first)
        expect(await staged(root)).toBe('')
        expect(await git(root, 'status', '--porcelain', '--', 'A')).toBe('')
        const [, savedFirst] = await versioning.log(a)
        expect(savedFirst?.comment).toBe('Saved before restore')
        await versioning.restore(a, savedFirst!.id)
        expect(await staged(root)).toBe('')
        expect(await git(root, 'status', '--porcelain', '--', 'A')).toBe('')
        expect((await tracked(root, 'A')).split('\n')).toContain(now)
      })
    })
  })
})

describe('a file replaced by a folder with nothing to save in it', () => {
  test.each([
    ['empty', (a: string) => fs.mkdir(path.join(a, 'notes'))],
    ['of ignored files only', (a: string) => writeFiles(a, { 'notes/secret.bak': 'secret' })],
  ])('is saved as gone when the folder is %s', async (_name, replace) => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { notes: 'a file' })
      await save(versioning, a)
      await fs.rm(path.join(a, 'notes'))
      await replace(a)
      expect(await save(versioning, a, 'gone')).toBeTruthy()
      expect(await tracked(root, 'A')).not.toContain('notes')
      await writeFiles(a, { 'src/Main.enso': 'main = 2\n' })
      expect(await save(versioning, a)).toBeTruthy()
    })
  })
})

describe('a file that became a folder of another case', () => {
  /** Whether `root`'s file system takes `Notes` for `notes`; the case is skipped otherwise. */
  const onlyWhereCaseIsIgnored = async (root: string, body: () => Promise<void>) => {
    if (await ignoresCaseIn(root)) await body()
  }
  const ignored = { 'secret.bak': 'secret', '.enso/meta.json': '{}' }

  test.each(['a folder', 'a junction'])('brings no ignored file of %s with it', async (kind) => {
    await withRepo(async (root, versioning, a) => {
      await onlyWhereCaseIsIgnored(root, async () => {
        await writeFiles(a, { Notes: 'a file' })
        await save(versioning, a)
        await fs.rm(path.join(a, 'Notes'))
        const folder =
          kind === 'a folder' ? path.join(a, 'notes') : path.join(path.dirname(root), 'outside')
        await writeFiles(folder, { 'x.txt': 'x', ...ignored })
        if (kind !== 'a folder') await fs.symlink(folder, path.join(a, 'notes'), 'junction')
        await save(versioning, a)
        const files = await tracked(root, 'A')
        expect(files).not.toContain('secret.bak')
        expect(files).not.toContain('meta.json')
      })
    })
  })

  test('or a folder that became a file is saved', async () => {
    await withRepo(async (root, versioning, a) => {
      await onlyWhereCaseIsIgnored(root, async () => {
        await writeFiles(a, { 'Notes/x.txt': 'x' })
        await save(versioning, a)
        await fs.rm(path.join(a, 'Notes'), { recursive: true })
        await writeFiles(a, { notes: 'a file' })
        await save(versioning, a)
        const files = (await tracked(root, 'A')).split('\n')
        expect(files).toContain('A/notes')
        expect(files).not.toContain('A/Notes/x.txt')
      })
    })
  })
})

describe('a commit made through a temporary index', () => {
  /** `A/notes` a file, saved, then a folder: the next save takes that route. */
  async function swapped(versioning: LocalVersioning, a: string) {
    await writeFiles(a, { notes: 'a file' })
    await save(versioning, a)
    await fs.rm(path.join(a, 'notes'))
    await writeFiles(a, { 'notes/x.txt': 'x' })
  }

  /** The user commits a file of `B` by hand. */
  const byHand = async (root: string) => {
    await writeFiles(root, { 'B/user.txt': 'mine' })
    await git(root, 'add', '--', 'B/user.txt')
    await git(root, 'commit', '-q', '-m', 'by hand', '--', 'B/user.txt')
  }

  async function expectKept(root: string) {
    expect(await git(root, 'log', '-1', '--format=%s')).toBe('by hand')
    expect(await tracked(root, 'B')).toContain('B/user.txt')
  }

  test('never undoes a commit made while a save runs', async () => {
    await withRepo(async (root, versioning, a) => {
      await swapped(versioning, a)
      await meanwhile(
        commits,
        () => byHand(root),
        async () => {
          await expect(versioning.commit([a], 'swapped')).rejects.toThrow()
        },
      )
      await expectKept(root)
      expect(await save(versioning, a)).toBeTruthy()
    })
  })

  test('never undoes a commit made while a move out is recorded', async () => {
    await withRepo(async (root, versioning, a) => {
      await save(versioning, a)
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      const commitByHand = () => git(root, 'commit', '--allow-empty', '-q', '-m', 'by hand')
      await meanwhile(commits, commitByHand, async () => {
        expect(await versioning.commitMove(a, outside, 'Moved')).toBeTruthy()
      })
      expect(await git(root, 'log', '-1', '--format=%s')).toBe('by hand')
      expect(await git(root, 'diff', '--cached', '--name-only')).toBe('')
    })
  })

  test('has the message and reflog entry that git commit would give it', async () => {
    await withRepo(async (root, versioning, a) => {
      const message = '  Indented, with trailing space  \n\n\n# not a comment\n\n'
      const b = path.join(root, 'B')
      // Not the repository's first commit, whose reflog entry says so.
      await save(versioning, a)
      await save(versioning, b, message)
      const written = async () => [
        await git(root, 'log', '-1', '--format=%B%x00%an%x00%cn'),
        await git(root, 'reflog', '-1', '--format=%gs'),
      ]
      const usual = await written()
      await swapped(versioning, a)
      await save(versioning, a, message)
      expect(await written()).toEqual(usual)
    })
  })

  test('keeps lines starting with # even where git is told to strip them', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(root, 'config', 'commit.cleanup', 'strip')
      const subject = async () => git(root, 'log', '-1', '--format=%s')
      await save(versioning, a, '# as usual')
      expect(await subject()).toBe('# as usual')
      await swapped(versioning, a)
      await save(versioning, a, '# through the index')
      expect(await subject()).toBe('# through the index')
    })
  })

  test('starts no gc that would not see what the index holds', async () => {
    await withRepo(async (root, versioning, a) => {
      await swapped(versioning, a)
      await writeFiles(root, { 'B/staged.txt': 'only staged' })
      await git(root, 'add', '--', 'B/staged.txt')
      const blob = await git(root, 'rev-parse', ':B/staged.txt')
      // `gc --auto` runs once `objects/17` holds more than one object.
      const inSeventeen = (content: string) =>
        createHash('sha1')
          .update(`blob ${content.length}\0${content}`)
          .digest('hex')
          .startsWith('17')
      const loose = Array.from({ length: 5000 }, (_, i) => `loose ${i}`)
      for (const content of loose.filter(inSeventeen).slice(0, 2)) {
        await runCommand('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: content })
      }
      for (const [key, value] of [
        ['gc.auto', '1'],
        ['gc.autoDetach', 'false'],
        ['maintenance.autoDetach', 'false'],
        ['gc.pruneExpire', 'now'],
      ]) {
        await git(root, 'config', key!, value!)
      }
      await save(versioning, a)
      await expect(git(root, 'cat-file', '-e', blob)).resolves.toBe('')
    })
  })
})

describe('a move out of the repository', () => {
  /** Move `A`, saved, out of the repository after `prepare`, and record it. */
  async function moveOut(
    root: string,
    versioning: LocalVersioning,
    prepare: { before?: () => Promise<unknown>; after?: () => Promise<unknown> },
  ) {
    const a = path.join(root, 'A')
    await save(versioning, a)
    await prepare.before?.()
    const outside = path.join(path.dirname(root), 'A')
    await fs.rename(a, outside)
    await prepare.after?.()
    expect(await versioning.commitMove(a, outside, 'Moved')).toBeUndefined()
    return outside
  }

  async function expectRecorded(root: string) {
    expect(await git(root, 'log', '-1', '--format=%s')).toBe('Moved A out of the repository')
    expect(await tracked(root, 'A')).toBe('')
    expect(await git(root, 'status', '--porcelain', '--', 'A')).toBe('')
  }

  test('is recorded when the removal is staged already', async () => {
    await withRepo(async (root, versioning) => {
      await moveOut(root, versioning, {
        after: () => git(root, 'rm', '-r', '-q', '--cached', '--', 'A'),
      })
      await expectRecorded(root)
    })
  })

  test.each(['--assume-unchanged', '--skip-worktree'])(
    'is recorded when its files are marked %s',
    async (flag) => {
      await withRepo(async (root, versioning) => {
        await moveOut(root, versioning, {
          before: () => git(root, 'update-index', flag, 'A/package.yaml', 'A/src/Main.enso'),
        })
        await expectRecorded(root)
      })
    },
  )

  test('is recorded in a sparse checkout, for files outside it too', async () => {
    await withRepo(async (root, versioning, a) => {
      await writeFiles(a, { 'data/x.csv': 'x' })
      await moveOut(root, versioning, {
        before: () => git(root, 'sparse-checkout', 'set', '--no-cone', '/*', '!/A/data/'),
      })
      await expectRecorded(root)
    })
  })

  test.each([false, true])(
    'of a project that was never committed leaves nothing staged (repository with a commit: %s)',
    async (committed) => {
      await withRepo(async (root, versioning, a) => {
        if (committed) await save(versioning, path.join(root, 'B'))
        await git(root, 'add', '--', 'A')
        const outside = path.join(path.dirname(root), 'A')
        await fs.rename(a, outside)
        expect(await versioning.commitMove(a, outside, 'Moved')).toBeUndefined()
        expect(await git(root, 'ls-files', '--', 'A')).toBe('')
      })
    },
  )

  test('while git has the index locked is not recorded, and nothing is left staged', async () => {
    await withRepo(async (root, versioning, a) => {
      await save(versioning, a)
      const head = await git(root, 'rev-parse', 'HEAD')
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      const lock = path.join(root, '.git', 'index.lock')
      await fs.writeFile(lock, '')
      expect(await versioning.commitMove(a, outside, 'Moved')).toContain('index.lock')
      expect(await git(root, 'rev-parse', 'HEAD')).toBe(head)
      // Someone else's lock is left alone.
      await fs.rm(lock)
      expect(await git(root, 'diff', '--cached', '--name-only')).toBe('')
    })
  })

  test('whose index cannot be updated says that it was recorded', async () => {
    await withRepo(async (root, versioning, a) => {
      await save(versioning, a)
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      const takenMeanwhile = () => fs.writeFile(path.join(root, '.git', 'index.lock'), '')
      const movesHead = (args: readonly string[]) => args.includes('update-ref')
      await meanwhile(movesHead, takenMeanwhile, async () => {
        expect(await versioning.commitMove(a, outside, 'Moved')).toMatch(
          /was recorded.*index\.lock/s,
        )
      })
      expect(await git(root, 'log', '-1', '--format=%s')).toBe('Moved A out of the repository')
    })
  })

  test('cut off at any step leaves a repository that saves', { timeout: 300_000 }, async () => {
    const real = vi.mocked(runGit).getMockImplementation()!
    let ended = true
    for (let step = 1; ended; step++) {
      await withRepo(async (root, versioning, a) => {
        await save(versioning, a)
        const outside = path.join(path.dirname(root), 'A')
        await fs.rename(a, outside)
        const copy = path.join(path.dirname(root), 'ended')
        let calls = 0
        ended = false
        vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
          if (++calls !== step) return real(cwd, args, options)
          // The repository as it stands if the app ends here.
          ended = true
          await fs.cp(root, copy, { recursive: true, preserveTimestamps: true })
          throw new CommandError('git', 1, '', 'the app ended')
        })
        try {
          await versioning.commitMove(a, outside, 'Moved')
        } finally {
          vi.mocked(runGit).mockImplementation(real)
        }
        if (!ended) return
        // The copy is another folder: it takes a consent of its own.
        await versioning.enable(copy)
        const b = path.join(copy, 'B')
        await writeFiles(b, { 'new.txt': 'new' })
        expect(await save(versioning, b)).toBeTruthy()
      })
    }
  })

  test('leaves a deletion elsewhere in a squashed commit a version of the root project', async () => {
    await withRepo(async (root, versioning) => {
      await writeFiles(root, { 'package.yaml': 'name: Root\n', 'A Copy/x.txt': 'x' })
      await versioning.commit([root], 'root first')
      await moveOut(root, versioning, {})
      await fs.rm(path.join(root, 'A Copy', 'x.txt'))
      await versioning.commit([root], 'root second')
      const messages = await git(root, 'log', '-2', '--reverse', '--format=%B')
      await git(root, 'reset', '-q', '--soft', 'HEAD~2')
      await git(root, 'commit', '-q', '-m', messages)
      expect((await versioning.log(root))[0]?.id).toBe(await git(root, 'rev-parse', 'HEAD'))
    })
  })

  test('that cannot be committed leaves the index as it was', async () => {
    await withRepo(async (root, versioning, a) => {
      await save(versioning, a)
      await writeFiles(a, { 'src/Main.enso': 'only staged\n' })
      await git(root, 'add', '--', 'A/src/Main.enso')
      await git(root, 'update-index', '--skip-worktree', 'A/src/Main.enso')
      const index = () => git(root, 'ls-files', '-s', '-v', '--', 'A')
      const before = await index()
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      const fail = async () => {
        throw new CommandError('git', 1, '', 'cannot commit')
      }
      await meanwhile(commits, fail, async () => {
        expect(await versioning.commitMove(a, outside, 'Moved')).toBe('cannot commit')
      })
      expect(await index()).toBe(before)
    })
  })

  test('takes a tracked .enso folder with it', async () => {
    await withRepo(async (root, versioning) => {
      await git(root, 'add', '-f', '--', 'A/.enso')
      await git(root, 'commit', '-q', '-m', 'metadata, by hand')
      await moveOut(root, versioning, {})
      await expectRecorded(root)
    })
  })

  test('leaves a submodule alone whose removal is only staged', async () => {
    await withRepo(async (root, versioning, a) => {
      await git(a, 'init', '-q')
      await git(
        a,
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@t',
        'commit',
        '-qm',
        'x',
        '--allow-empty',
      )
      await git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', '--', 'A')
      await git(root, 'commit', '-q', '-m', 'A as a submodule')
      const head = await git(root, 'rev-parse', 'HEAD')
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      await git(root, 'rm', '-q', '--cached', '--', 'A')
      expect(await versioning.commitMove(a, outside, 'Moved')).toBeUndefined()
      expect(await git(root, 'rev-parse', 'HEAD')).toBe(head)
    })
  })

  test.each([
    ['adds a file', (b: string) => writeFiles(b, { 'new.txt': 'new' })],
    ['only deletes one', (b: string) => fs.rm(path.join(b, 'old.txt'))],
  ])('squashed with a later save that %s leaves that save a version', async (_name, change) => {
    await withRepo(async (root, versioning) => {
      const b = path.join(root, 'B')
      await writeFiles(b, { 'old.txt': 'old' })
      await save(versioning, b, 'B first')
      await moveOut(root, versioning, {})
      await change(b)
      await save(versioning, b, 'B second')
      // As an interactive rebase does: one commit, with both messages.
      const messages = await git(root, 'log', '-2', '--reverse', '--format=%B')
      await git(root, 'reset', '-q', '--soft', 'HEAD~2')
      await git(root, 'commit', '-q', '-m', messages)
      const squashed = await git(root, 'rev-parse', 'HEAD')
      const log = await versioning.log(b)
      expect(log[0]?.id).toBe(squashed)
      expect((await versioning.status(b)).lastVersion?.id).toBe(squashed)
    })
  })
})

// Only Linux keeps a space at the end of a folder's name.
test.runIf(process.platform === 'linux')(
  'a move out of a folder whose name ends in a space is not a version of the root project',
  async () => {
    await withRepo(async (root, versioning) => {
      await writeFiles(root, { 'package.yaml': 'name: Root\n', 'C /package.yaml': 'name: C\n' })
      await versioning.commit([root], 'root first')
      const c = path.join(root, 'C ')
      const outside = path.join(path.dirname(root), 'C')
      await fs.rename(c, outside)
      expect(await versioning.commitMove(c, outside, 'Moved')).toBeUndefined()
      expect((await versioning.log(root)).map((v) => v.comment)).toEqual(['root first'])
    })
  },
)

// Only Linux takes a name that is not UTF-8.
describe.runIf(process.platform === 'linux')('a name that is not UTF-8', () => {
  /** Run `body` with `A/caf<E9>.txt` in the project, listed with its bytes escaped. */
  async function withOddName(
    body: (root: string, versioning: LocalVersioning, a: string) => Promise<void>,
  ) {
    await withRepo(async (root, versioning, a) => {
      const name = [Buffer.from(`${a}/caf`), Buffer.from([0xe9]), Buffer.from('.txt')]
      await fs.writeFile(Buffer.concat(name), 'x')
      await body(root, versioning, a)
    })
  }
  const listed = (root: string) =>
    git(root, '-c', 'core.quotepath=true', 'ls-tree', '-r', '--name-only', 'HEAD', '--', 'A')
  const odd = '"A/caf\\351.txt"'

  test('stays as it is when a file beside it becomes a folder', async () => {
    await withOddName(async (root, versioning, a) => {
      await writeFiles(a, { notes: 'a file' })
      await save(versioning, a)
      await fs.rm(path.join(a, 'notes'))
      await writeFiles(a, { 'notes/x.txt': 'in a folder' })
      await save(versioning, a)
      const names = (await listed(root)).split('\n')
      expect(names).toContain(odd)
      expect(names.filter((file) => file.includes('caf'))).toHaveLength(1)
    })
  })

  test('leaves with a project moved out', async () => {
    await withOddName(async (root, versioning, a) => {
      await save(versioning, a)
      const outside = path.join(path.dirname(root), 'A')
      await fs.rename(a, outside)
      expect(await versioning.commitMove(a, outside, 'Moved')).toBeUndefined()
      expect(await listed(root)).toBe('')
    })
  })
})

describe('a restore that fails part way', () => {
  /** Make git calls that `matches` picks fail, after `partly` has done some of their work. */
  async function failing(
    matches: (args: readonly string[]) => boolean,
    body: () => Promise<void>,
    partly?: () => Promise<void>,
  ) {
    const real = vi.mocked(runGit).getMockImplementation()!
    vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
      if (!matches(args)) return real(cwd, args, options)
      await partly?.()
      throw new CommandError('git', 1, '', 'a file is held open')
    })
    try {
      await body()
    } finally {
      vi.mocked(runGit).mockImplementation(real)
    }
  }

  /** `A` at a first version, then `Main` changed and `added.txt` there, not yet saved. */
  async function changed(versioning: LocalVersioning, a: string) {
    const first = await save(versioning, a)
    await writeFiles(a, { 'src/Main.enso': 'main = 2\n', 'added.txt': 'added' })
    return first
  }

  const inList = "saved as the version 'Saved before restore' and can be restored from the list"

  test('while removing files leaves nothing staged', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await changed(versioning, a)
      await failing(
        (args) => args[0] === 'clean',
        async () => {
          await expect(versioning.restore(a, first)).rejects.toThrow(
            new RegExp(`may already be those of the chosen version.*${inList}.*held open`),
          )
        },
      )
      expect(await staged(root)).toBe('')
    })
  })

  test('while writing says that the files may be mixed, and where the old state is', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await changed(versioning, a)
      await failing(
        (args) => args[0] === 'restore' && args.includes('--worktree'),
        async () => {
          await expect(versioning.restore(a, first)).rejects.toThrow(
            new RegExp(`may already be those of the chosen version.*${inList}`),
          )
        },
        () => writeFiles(a, { 'src/Main.enso': 'main = 1\n' }),
      )
      expect(await staged(root)).toBe('')
      expect(await read(path.join(a, 'added.txt'))).toBe('added')
    })
  })

  test('with nothing new to save points at the latest version', async () => {
    await withRepo(async (_root, versioning, a) => {
      const first = await changed(versioning, a)
      await save(versioning, a)
      await failing(
        (args) => args[0] === 'clean',
        async () => {
          await expect(versioning.restore(a, first)).rejects.toThrow(
            /as it was before the restore is the latest version in the list/,
          )
        },
      )
    })
  })

  test('after the result is saved is no failure', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await changed(versioning, a)
      const real = vi.mocked(runGit).getMockImplementation()!
      let saved = false
      vi.mocked(runGit).mockImplementation((cwd, args, options) => {
        if (saved && args.join(' ') === 'rev-parse HEAD')
          return Promise.reject(new CommandError('git', 1, '', 'a file is held open'))
        saved ||= args.join(' ').includes('Restored version')
        return real(cwd, args, options)
      })
      try {
        const { id } = await versioning.restore(a, first)
        expect(id).toBe(await git(root, 'rev-parse', 'HEAD'))
      } finally {
        vi.mocked(runGit).mockImplementation(real)
      }
    })
  })

  test('to save the result says that the files are restored', async () => {
    await withRepo(async (root, versioning, a) => {
      const first = await changed(versioning, a)
      await failing(
        (args) => args.join(' ').includes('Restored version'),
        async () => {
          await expect(versioning.restore(a, first)).rejects.toThrow(
            new RegExp(`files of the chosen version are in place.*${inList}`),
          )
        },
      )
      expect(await read(path.join(a, 'src', 'Main.enso'))).toBe('main = 1\n')
      expect(await staged(root)).toBe('')
    })
  })
})

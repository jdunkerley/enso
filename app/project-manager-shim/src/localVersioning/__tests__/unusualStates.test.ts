/**
 * @file Rare states of a project or its repository that must not stop saving, lose a version or
 * leave a change half made.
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

  test('squashed with a later save leaves that save a version', async () => {
    await withRepo(async (root, versioning) => {
      const b = path.join(root, 'B')
      await save(versioning, b, 'B first')
      await moveOut(root, versioning, {})
      await writeFiles(b, { 'new.txt': 'new' })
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

  test('to save the result says that the files are restored', async () => {
    await withRepo(async (_root, versioning, a) => {
      const first = await changed(versioning, a)
      await failing(
        (args) => args.includes('commit') && args.join(' ').includes('Restored version'),
        async () => {
          await expect(versioning.restore(a, first)).rejects.toThrow(
            new RegExp(`files of the chosen version are in place.*${inList}`),
          )
        },
      )
      expect(await read(path.join(a, 'src', 'Main.enso'))).toBe('main = 1\n')
    })
  })
})

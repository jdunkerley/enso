/**
 * Versioning of local projects as git commits, using the user's own git CLI.
 *
 * Every commit is scoped to the paths given, so one project's changes are never recorded with
 * another's. Each public operation holds its repository's lock (see {@link exclusive}) from its
 * first git call to its last, so concurrent operations on one repository run one after another;
 * every single git call also goes through {@link runGit}'s per-repository queue.
 */
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { CommandError } from '../childProcess/runCommand.js'
import { foldCase, matchSpelling, spellingsOnDisk } from '../fileCase.js'
import { renameWithRetry } from '../localMetadata/jsonFile.js'
import type { VersioningConsent } from './consent.js'
import { findGit, findRepoRoot, identityArgs, repositoryKey, runGit } from './git.js'
export { VersioningConsent, type VersioningConsentOptions } from './consent.js'

/** A saved version of a project. */
export interface VersionSummary {
  readonly id: string
  /** ISO-8601, the commit's committer date. */
  readonly date: string
}

/** What is known about a project's versioning. */
export interface VersioningStatus {
  readonly git: boolean
  readonly repoRoot: string | null
  readonly changed: boolean
  readonly lastVersion: VersionSummary | null
  /** Git's message when the repository cannot be used (mid-merge, locked, …). */
  readonly blocked: string | null
  /**
   * Whether the user has agreed to have the repository versioned (see {@link VersioningConsent}).
   * `false` when git is unavailable or there is no repository.
   */
  readonly enabled: boolean
  /** The user turned versioning off for this repository (`disable`); it is enabled again only explicitly. */
  readonly optedOut: boolean
}

/** A saved version of a project, with who made it and its comment. */
export interface VersionEntry extends VersionSummary {
  readonly author: { readonly name: string; readonly email: string }
  /** The version's `refs/notes/enso` note if it has one, else its commit message. */
  readonly comment: string
  readonly isLatest: boolean
}

/** A project's old and new paths relative to their repository, with `/` separators. */
export interface MovedPaths {
  readonly from: string
  readonly to: string
}

const NOTES_REF = '--ref=enso'

/**
 * The trailer naming a moved project's previous path (relative to the repository), on every
 * rename or move commit, so the history before the move can be followed.
 */
export const MOVED_FROM_TRAILER = 'Enso-Moved-From'

/**
 * The trailer on the commit that records a project moving out of its repository, naming the path it
 * had there. Such a commit holds nothing of the project, so it is never one of its versions.
 */
export const MOVED_OUT_TRAILER = 'Enso-Moved-Out'

/**
 * Configuration for the IDE's own commits and notes, which are automatic, path-scoped snapshots:
 * never signed (`commit.gpgsign=false`, which could prompt or fail), keeping every line of their
 * message (`commit.cleanup`), and never running the user's
 * hooks (`core.hooksPath` at the null device, where no hook can exist; `--no-verify` on top skips
 * `pre-commit` and `commit-msg` only, while this also skips `post-commit` and the like).
 */
const AUTOMATIC: readonly string[] = [
  '-c',
  'commit.gpgsign=false',
  '-c',
  'commit.cleanup=whitespace',
  '-c',
  `core.hooksPath=${os.devNull}`,
]

/**
 * Throws unless `id` is a full commit hash (40 or 64 hex digits, as {@link LocalVersioning.log}
 * returns). Ids come from callers over HTTP, so nothing git could read as an option or a revision
 * expression (`--output=…`, `HEAD~1`) may get through. Abbreviated ids are not accepted.
 */
export function assertVersionId(id: string): void {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) throw new Error(`Invalid version id: ${id}`)
}

/** How long a caller that waits for a commit (a close, a move) waits before giving up. */
export const VERSIONING_TIMEOUT_MS = 15_000

/** The message of the error {@link withinVersioningTimeout} throws. */
export const VERSIONING_TIMEOUT_MESSAGE = 'Saving a version timed out.'

/**
 * Settle with `work`, or reject with {@link VERSIONING_TIMEOUT_MESSAGE} after
 * {@link VERSIONING_TIMEOUT_MS}. The git process behind `work` is deliberately not killed (killing
 * git mid-commit can leave an `index.lock`): it keeps running until it ends, and until then its
 * operation keeps holding the repository's lock, so later operations on that repository wait for
 * it. That is the accepted cost of never killing git.
 */
export async function withinVersioningTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(VERSIONING_TIMEOUT_MESSAGE)), VERSIONING_TIMEOUT_MS)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Lines the root `.gitignore` must contain. */
export const ENSO_IGNORE_LINES: readonly string[] = ['**/.enso/', '*.bak']

const NO_GIT: VersioningStatus = {
  git: false,
  repoRoot: null,
  changed: false,
  lastVersion: null,
  blocked: null,
  enabled: false,
  optedOut: false,
}
const NO_REPOSITORY: VersioningStatus = { ...NO_GIT, git: true }

/** In-progress operations that make a repository unusable, with the message to show. */
const BLOCKING_STATES: readonly (readonly [string, string])[] = [
  ['MERGE_HEAD', 'The repository is in the middle of a merge.'],
  ['rebase-merge', 'The repository is in the middle of a rebase.'],
  ['rebase-apply', 'The repository is in the middle of a rebase.'],
  ['CHERRY_PICK_HEAD', 'The repository is in the middle of a cherry-pick.'],
  ['REVERT_HEAD', 'The repository is in the middle of a revert.'],
  ['BISECT_LOG', 'The repository is in the middle of a bisect.'],
]

/** The tail of the operations queued on each repository (see {@link exclusive}). */
const operations = new Map<string, Promise<unknown>>()

/**
 * Run `work` once every earlier operation on the repository at `repoRoot` has settled, so a
 * multi-call operation (a commit is several git calls, its id one more) never interleaves with
 * another. The lock is keyed by the repository's real path and shared by all
 * {@link LocalVersioning} instances; a failing operation releases it. Operations call only the
 * unlocked `…In` helpers, never a public method, so they cannot wait on themselves.
 */
async function exclusive<T>(repoRoot: string, work: () => Promise<T>): Promise<T> {
  const key = await repositoryKey(repoRoot)
  const previous = operations.get(key) ?? Promise.resolve()
  const result = previous.then(work, work)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  operations.set(key, tail)
  void tail.then(() => {
    if (operations.get(key) === tail) operations.delete(key)
  })
  return result
}

/** The repository-relative path of the `.enso` folder of the project at `relative`. */
function ensoFolder(relative: string): string {
  return relative === '.' ? '.enso' : `${relative}/.enso`
}

/**
 * `relative` as a literal pathspec. Every path from data (a project's path, a trailer's) reaches
 * git through this or {@link excludeEnso}: as a plain pathspec, `*`, `?` and `[` in a folder name
 * would be globs and could match a sibling (and `clean` would delete its files).
 */
function literal(relative: string): string {
  return `:(literal)${relative}`
}

/** A literal pathspec excluding the `.enso` folder of the project at `relative` (a version never holds it). */
function excludeEnso(relative: string): string {
  return `:(exclude,literal)${ensoFolder(relative)}`
}

/** Literal pathspecs leaving `folders` (relative to the project at `relative`) out. */
function excluded(relative: string, folders: readonly string[]): string[] {
  return folders.map(
    (folder) => `:(exclude,literal)${relative === '.' ? folder : `${relative}/${folder}`}`,
  )
}

/** The pathspecs of the project at `relative`, without its `.enso` folder. */
function projectPathspecs(relative: string): readonly string[] {
  return [literal(relative), excludeEnso(relative)]
}

/**
 * {@link runGit} in the repository at `repoRoot` for index entries that go from one command to
 * another, on the index `env` names: a name that is not UTF-8 stays as it is.
 */
function indexRunner(repoRoot: string, env?: Readonly<Record<string, string>>) {
  return (args: readonly string[], input?: string) =>
    runGit(repoRoot, args, {
      queueKey: repoRoot,
      encoding: 'latin1',
      ...(env != null ? { env } : {}),
      ...(input != null ? { input } : {}),
    })
}

/**
 * Drop from the index what `pathspecs` match, whatever it is marked (`assume-unchanged`,
 * `skip-worktree`), and leave the work tree alone. `run` is an {@link indexRunner}'s.
 */
async function removeFromIndex(
  run: (args: readonly string[], input?: string) => Promise<string>,
  pathspecs: readonly string[],
): Promise<void> {
  const files = await run(['ls-files', '-z', '--cached', '--', ...pathspecs])
  if (files !== '') await run(['update-index', '--force-remove', '-z', '--stdin'], files)
}

/**
 * Commit, on top of `HEAD`, what the index stages for `pathspecs` (`entries: 'index'`) or their
 * removal (`'none'`), and nothing else, through a temporary index; the index itself is not changed.
 * Resolves with the new commit, or `null` when that changes nothing. Every caller has a `HEAD`.
 *
 * Unlike `git commit -- <paths>`, which adds the paths from the work tree again, this commits a
 * rename by case that the index stages (where git ignores case that one keeps `HEAD`'s name, or
 * refuses the new one as an alias), and does not fail where a file became a folder.
 *
 * Nor is it `git commit` on the temporary index, which reads `HEAD` for itself, and may start a gc
 * that does not see the real index and prunes what only that holds. `HEAD` is read once here and
 * moved only if it is still there, so a commit the user makes meanwhile is never undone: the call
 * fails instead. The message is cleaned as `git commit -m` cleans it and the reflog reads as after
 * one; no hook runs and nothing is signed.
 * @param beforeMove - runs last before `HEAD` moves; what it throws stops the commit.
 */
async function commitStaged(
  repoRoot: string,
  pathspecs: readonly string[],
  paragraphs: readonly string[],
  entries: 'index' | 'none' = 'index',
  beforeMove?: () => Promise<void>,
): Promise<string | null> {
  const run = (args: readonly string[], input?: string) =>
    runGit(repoRoot, args, { queueKey: repoRoot, ...(input != null ? { input } : {}) })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'enso-commit-'))
  try {
    const temporary = indexRunner(repoRoot, { GIT_INDEX_FILE: path.join(directory, 'index') })
    const parent = await run(['rev-parse', '--verify', '--quiet', 'HEAD']).then(
      (id) => id.trim(),
      () => null,
    )
    await temporary(['read-tree', parent ?? '--empty'])
    // Not `rm`, which reads every file, and refuses paths outside a sparse checkout.
    await removeFromIndex(temporary, pathspecs)
    if (entries === 'index') {
      const staged = await indexRunner(repoRoot)(['ls-files', '-s', '-z', '--', ...pathspecs])
      if (staged !== '') await temporary(['update-index', '-z', '--index-info'], staged)
    }
    const tree = (await temporary(['write-tree'])).trim()
    if (parent != null && tree === (await run(['rev-parse', `${parent}^{tree}`])).trim())
      return null
    return await commitTree(repoRoot, tree, parent, paragraphs, beforeMove)
  } finally {
    // A commit that was made must not be reported as failed over a temporary file.
    await fs
      .rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      .catch((error: unknown) => console.warn(`Failed to remove ${directory}:`, error))
  }
}

/** Where git keeps `name` for the repository at `repoRoot` (a linked work tree has its own). */
async function gitPath(repoRoot: string, name: string): Promise<string> {
  const args = ['rev-parse', '--git-path', name]
  return path.resolve(repoRoot, (await runGit(repoRoot, args, { queueKey: repoRoot })).trim())
}

/** The index file of the repository at `repoRoot`. */
function indexPath(repoRoot: string): Promise<string> {
  return gitPath(repoRoot, 'index')
}

function indexLockedMessage(lock: string): string {
  return `Another git process seems to be running in this repository: ${lock} exists. If no git is running, that file was left behind and may be deleted.`
}

/**
 * Copy the index file `from` to `to` with its time, by which git tells which entries it has to
 * look at again: a file written no earlier than the index is read. So the copy's time must never
 * be later than the original's, or an edit is missed. `stat().mtime` is rounded to the nearest
 * millisecond, which can be in the next second; the whole second the original was written in is
 * used instead. A repository with no index yet has nothing to copy.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  try {
    const { atimeNs, mtimeNs } = await fs.stat(from, { bigint: true })
    await fs.copyFile(from, to)
    const second = (nanoseconds: bigint) => Number(nanoseconds / 1_000_000_000n)
    await fs.utimes(to, second(atimeNs), second(mtimeNs))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Whether the repository at `repoRoot` ignores case (`core.ignorecase`, as on Windows and macOS). */
async function ignoresCase(repoRoot: string): Promise<boolean> {
  const known = ignoresCaseByRepository.get(repoRoot)
  if (known != null) return known
  try {
    const ignores =
      (
        await runGit(repoRoot, ['config', '--bool', 'core.ignorecase'], { queueKey: repoRoot })
      ).trim() === 'true'
    ignoresCaseByRepository.set(repoRoot, ignores)
    return ignores
  } catch (error) {
    // Exit code 1: not set, which is an answer. Anything else is asked again next time.
    if (error instanceof CommandError && error.code === 1) {
      ignoresCaseByRepository.set(repoRoot, false)
    }
    return false
  }
}

/**
 * {@link ignoresCase} of each repository git has answered for: git sets it once, when it creates
 * one.
 */
const ignoresCaseByRepository = new Map<string, boolean>()

/**
 * In a repository that ignores case, drop from its index the files of the projects at `relatives`
 * that are on disk under another case: git takes such a file for the one it tracks and keeps the
 * index's name, so without this `add` would never record a rename by case only. Returns their
 * spellings on disk, which the caller adds back with `add -f` after its `add -A`: they were
 * tracked, and a file tracked despite an ignore rule must stay tracked under its new name.
 *
 * A failure here is logged, leaves the index as it was, and returns none. A failure of the
 * caller's `add` after it leaves the old names out of the index (a staged deletion beside an
 * untracked file, nothing lost); the next commit adds them again.
 */
async function unstageCaseRenames(
  run: (args: readonly string[], input?: string) => Promise<string>,
  repoRoot: string,
  relatives: readonly string[],
): Promise<readonly string[]> {
  try {
    const cached = (
      await run(['ls-files', '-z', '-s', '--', ...relatives.flatMap(projectPathspecs)])
    )
      .split('\0')
      .filter((entry) => entry !== '')
      .map((entry) => ({ mode: entry.slice(0, 6), file: entry.slice(entry.indexOf('\t') + 1) }))
    const spellings = await spellingsOnDisk(
      repoRoot,
      cached.map(({ file }) => file),
    )
    const renamed: string[] = []
    for (const { mode, file } of cached) {
      const onDisk = spellings.get(file)
      if (onDisk == null || onDisk === file) continue
      // A folder of that name is no renamed file, and `add -f` would take all that is in it, ignored
      // files too. A gitlink is a folder, and a recorded link is itself, whatever it points to.
      const at = path.join(repoRoot, onDisk)
      if (mode !== GITLINK_MODE && (await isFolder(at, mode !== SYMLINK_MODE))) continue
      renamed.push(file)
    }
    if (renamed.length === 0) return []
    await run(
      ['rm', '--cached', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'],
      renamed.map((file) => `${literal(file)}\0`).join(''),
    )
    return renamed.map((file) => spellings.get(file)!)
  } catch (error) {
    console.warn(`Could not record files renamed by case in ${repoRoot}:`, error)
    return []
  }
}

/** Whether there is a folder at `p`; a link to one counts when `followLinks`. */
function isFolder(p: string, followLinks = true): Promise<boolean> {
  return (followLinks ? fs.stat(p) : fs.lstat(p)).then(
    (stat) => stat.isDirectory(),
    () => false,
  )
}

/** The mode of a symbolic link in the index. */
const SYMLINK_MODE = '120000'

/** The mode of a gitlink: a submodule, or a repository kept inside this one. */
const GITLINK_MODE = '160000'

/**
 * The files the index has for the project at `relative`, without its gitlinks. Nothing below a
 * gitlink is in any version, so `clean` must never be given one.
 */
async function indexedNonGitlinks(
  run: (args: readonly string[]) => Promise<string>,
  relative: string,
): Promise<string[]> {
  return (await run(['ls-files', '-z', '-s', '--', ...projectPathspecs(relative)]))
    .split('\0')
    .filter((entry) => entry !== '' && !entry.startsWith(`${GITLINK_MODE} `))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
}

/** The files the index has for the project at `relative`, repository-relative. */
async function indexedFiles(
  run: (args: readonly string[]) => Promise<string>,
  relative: string,
): Promise<string[]> {
  return (await run(['ls-files', '-z', '--cached', '--', ...projectPathspecs(relative)]))
    .split('\0')
    .filter((file) => file !== '')
}

/** {@link entryAt} of paths under `root` (`/` separated), each looked at once. */
function entriesUnder(root: string) {
  const seen = new Map<string, ReturnType<typeof entryAt>>()
  return (file: string) => {
    let entry = seen.get(file)
    if (entry == null) {
      entry = entryAt(path.join(root, ...file.split('/')))
      seen.set(file, entry)
    }
    return entry
  }
}

/**
 * Rename the files and folders of the project at `relative` (at `projectPath` on disk) that a file
 * system ignoring case keeps under another case than the index's, to the index's spelling. Nothing
 * reached through a link is renamed: it is outside the project.
 */
async function matchIndexSpelling(
  run: (args: readonly string[]) => Promise<string>,
  repoRoot: string,
  projectPath: string,
  relative: string,
): Promise<void> {
  if (!(await ignoresCase(repoRoot))) return
  const entry = entriesUnder(projectPath)
  const inside: string[] = []
  for (const indexed of await indexedFiles(run, relative)) {
    const file = relative === '.' ? indexed : indexed.slice(relative.length + 1)
    const segments = file.split('/')
    let linked = false
    for (let depth = 1; depth < segments.length && !linked; depth++) {
      linked = (await entry(segments.slice(0, depth).join('/')))?.isSymbolicLink() ?? false
    }
    if (!linked) inside.push(file)
  }
  await matchSpelling(projectPath, inside)
}

/**
 * Put the project at `relative` (at `projectPath` on disk) back as it is in commit `source`: its
 * index, then its work tree, then, with `removeLeftOver`, the files the index had that `source`
 * has not (as `restore --staged --worktree` would delete them, and their emptied folders). Such a
 * file that git now ignores is left on disk (`clean` without `-x`), so the project is then as in
 * `source` but for it. When a step after the index's fails (a file another program holds open, on
 * Windows), the index is reset to `HEAD` for the project before the error is thrown, so no
 * half-restore stays staged; what was written by then stays on disk. The work tree step leaves
 * `options.keep` (the project's junctions) alone, so nothing is written through them.
 *
 * Not one `restore --staged --worktree`: where the file system ignores case, a file renamed by
 * case since `source` is one file under both names, and git deletes it as the old name after
 * writing it as the new one. Here it is written, kept (git sees it as tracked), and given back the
 * index's spelling.
 */
async function restoreInPlace(
  run: (args: readonly string[]) => Promise<string>,
  repoRoot: string,
  projectPath: string,
  relative: string,
  source: string,
  options: { readonly removeLeftOver: boolean; readonly keep?: readonly string[] },
): Promise<void> {
  const pathspecs = projectPathspecs(relative)
  const written = [...pathspecs, ...excluded(relative, options.keep ?? [])]
  const before = await indexedNonGitlinks(run, relative)
  await run(['restore', `--source=${source}`, '--staged', '--', ...pathspecs])
  try {
    await run(['restore', `--source=${source}`, '--worktree', '--', ...written])
    if (options.removeLeftOver) await removeLeftOvers(run, projectPath, relative, before)
    await matchIndexSpelling(run, repoRoot, projectPath, relative)
  } catch (error) {
    await run(['reset', '-q', '--', ...pathspecs]).catch((resetError: unknown) =>
      console.error(`Failed to reset the index for ${relative}:`, resetError),
    )
    throw error
  }
}

/**
 * Remove, with their emptied folders, those of `before` (the project's files the index had) that it
 * no longer has. Only those: a saved version holds them. Cleaning the whole project would also
 * delete a file that was ignored, and so never saved, until the restore replaced the `.gitignore`.
 */
async function removeLeftOvers(
  run: (args: readonly string[]) => Promise<string>,
  projectPath: string,
  relative: string,
  before: readonly string[],
): Promise<void> {
  const restored = new Set(await indexedFiles(run, relative))
  const leftOver = before.filter((file) => !restored.has(file))
  // `clean` removes only untracked files: never one the index has under another case.
  for (const batch of byLength(leftOver.map(literal), MAX_ARGUMENTS_LENGTH)) {
    await run(['clean', '-f', '-q', '--', ...batch])
  }
  for (const file of leftOver) {
    const inProject = relative === '.' ? file : file.slice(relative.length + 1)
    await removeEmptyFolders(projectPath, path.join(projectPath, ...inProject.split('/')))
  }
}

/**
 * The most characters of paths given to one git command line: `clean` takes no
 * `--pathspec-from-file`, and Windows limits a command line to 32,767 characters.
 */
const MAX_ARGUMENTS_LENGTH = 24_000

/** `items` in order, in batches of at most `maxLength` characters (an item longer is alone). */
function byLength(items: readonly string[], maxLength: number): string[][] {
  const batches: string[][] = []
  let batch: string[] = []
  let length = 0
  for (const item of items) {
    if (batch.length > 0 && length + item.length + 1 > maxLength) {
      batches.push(batch)
      batch = []
      length = 0
    }
    batch.push(item)
    length += item.length + 1
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}

/** Remove the folders above `file` up to `root` (excluded) while they are empty. */
async function removeEmptyFolders(root: string, file: string): Promise<void> {
  const top = path.resolve(root)
  let folder = path.dirname(path.resolve(file))
  while (folder.startsWith(top + path.sep)) {
    try {
      // `rmdir` removes a junction whatever is in its target, so stop at a link.
      if ((await fs.lstat(folder)).isSymbolicLink()) return
      await fs.rmdir(folder)
    } catch {
      return
    }
    folder = path.dirname(folder)
  }
}

/** What is at `p` itself (a link is not followed), or `null` when there is nothing. */
async function entryAt(p: string) {
  try {
    return await fs.lstat(p)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** What a restore would do that it must not, and what it has to leave alone. Project-relative. */
interface RestoreCheck {
  /** Files that would be lost: any of these, and the restore is refused. */
  readonly lost: readonly string[]
  /** Junctions through which something outside the project would change: refused too. */
  readonly changedLinks: readonly string[]
  /** Junctions the version has files behind, already as it has them: not to be written. */
  readonly keptLinks: readonly string[]
}

/** How many files are compared with what git would check out, one process each. */
const MAX_FILTERED_COMPARISONS = 100
/** Files larger than this are not: both contents are held in memory. */
const MAX_COMPARED_BYTES = 64 * 1024 * 1024

/**
 * What restoring the tree `source` into the project at `relative` (at `projectPath` on disk) would
 * do.
 *
 * - A file is lost when the restore would overwrite or remove it and saving a version first is not
 *   sure to keep it: one git ignores, one inside a repository within the project, one marked
 *   `assume-unchanged` or `skip-worktree`, or one whose name git cannot give back (not UTF-8). A
 *   regular file whose bytes are the version's, or what git would check out for it, is not lost.
 * - Nothing may be created, changed or removed through a junction: what is there is outside the
 *   project.
 */
async function checkRestore(
  run: (
    args: readonly string[],
    options?: { readonly input?: string; readonly encoding?: 'latin1' },
  ) => Promise<string>,
  repoRoot: string,
  projectPath: string,
  relative: string,
  source: string,
): Promise<RestoreCheck> {
  const fold = (await ignoresCase(repoRoot)) ? foldCase : (file: string) => file
  const prefix = relative === '.' ? '' : `${relative}/`
  const split = (output: string) => output.split('\0').filter((line) => line !== '')
  const onDiskPath = (file: string) => path.join(projectPath, ...file.split('/'))
  const entry = entriesUnder(projectPath)
  /** Whether git's output lost part of the name: its bytes are not UTF-8. */
  const unreadableName = (file: string) => file.includes('\uFFFD')

  // `-v` tags each entry: `H` is one whose edits `add` records.
  const tracked = split(
    await run(['ls-files', '-z', '-v', '-s', '--', ...projectPathspecs(relative)]),
  ).map((line) => {
    const tab = line.indexOf('\t')
    const [tag, mode, blob] = line.slice(0, tab).split(' ')
    return { tag, mode, blob, file: line.slice(tab + 1 + prefix.length) }
  })
  // What saving a version first adds; a repository not yet recorded is listed as `folder/`.
  const untracked = split(
    await run([
      'ls-files',
      '-z',
      '--others',
      '--exclude-standard',
      '--',
      ...projectPathspecs(relative),
    ]),
  ).map((file) => file.slice(prefix.length))
  const saved = new Set(
    [...tracked.filter(({ tag }) => tag === 'H').map(({ file }) => file), ...untracked].map(fold),
  )
  const indexed = new Map(tracked.map((tracking) => [fold(tracking.file), tracking]))
  let changes: Promise<Set<string>> | undefined
  /** The files whose content on disk is not the index's. Asked only for those behind a junction. */
  const modified = () =>
    (changes ??= run(['diff', '--name-only', '-z', '--', ...projectPathspecs(relative)]).then(
      (output) => new Set(split(output).map((file) => fold(file.slice(prefix.length)))),
    ))

  // Git for Windows goes through a junction as through a folder; a symbolic link is a file to it.
  const links = new Map<string, boolean>()
  const isFolderToGit = async (file: string) => {
    let folder = links.get(file)
    if (folder == null) {
      const inRepository = `${prefix}${file}`
      const args = ['ls-files', '-z', '--cached', '--others', '--', literal(inRepository)]
      folder = !split(await run(args)).includes(inRepository)
      links.set(file, folder)
    }
    return folder
  }

  /**
   * What is on disk at `file`, or the first thing on the way to it that git does not go through.
   * `link` is the first junction met, at or above it.
   */
  const reach = async (file: string) => {
    const segments = file.split('/')
    let link: string | undefined
    for (let depth = 1; ; depth++) {
      const found = segments.slice(0, depth).join('/')
      const stat = await entry(found)
      const isTarget = depth === segments.length
      if (stat == null) return { found, stat, isTarget, link }
      const junction = stat.isSymbolicLink() && (await isFolderToGit(found))
      if (junction) link ??= found
      if (!isTarget && (stat.isDirectory() || junction)) continue
      return { found, stat, isTarget, link }
    }
  }

  /** The files in `folder`, and the junctions in it, which are not gone into. */
  const under = async (folder: string): Promise<{ file: string; junction: boolean }[]> => {
    const found: { file: string; junction: boolean }[] = []
    for (const child of await fs.readdir(onDiskPath(folder), { withFileTypes: true })) {
      const file = `${folder}/${child.name}`
      if (child.isDirectory()) found.push(...(await under(file)))
      else found.push({ file, junction: child.isSymbolicLink() && (await isFolderToGit(file)) })
    }
    return found
  }

  const versionFiles = split(await run(['ls-tree', '-r', '-z', source]))
    .map((line) => {
      const tab = line.indexOf('\t')
      const [mode = '', , blob = ''] = line.slice(0, tab).split(' ')
      return { mode, blob, file: line.slice(tab + 1) }
    })
    .filter(({ file }) => fold(file.split('/')[0]!) !== '.enso')
  // Removed: what is, or is about to be, in git and not in the version.
  const written = new Set(versionFiles.map(({ file }) => fold(file)))
  const removed = [
    ...tracked.filter(({ mode }) => mode !== GITLINK_MODE).map(({ file }) => file),
    ...untracked.filter((file) => !file.endsWith('/')),
  ].filter((file) => !written.has(fold(file)))

  // Look at every path together first: one at a time, thousands of them take seconds on Windows.
  const onTheWay = new Set<string>()
  for (const file of [...versionFiles.map(({ file }) => file), ...removed]) {
    const segments = file.split('/')
    for (let depth = 1; depth <= segments.length; depth++) {
      onTheWay.add(segments.slice(0, depth).join('/'))
    }
  }
  // A failure (a path below a file) matters only if the walk below asks for that path.
  await Promise.all([...onTheWay].map((file) => entry(file).catch(() => null)))

  const lost = new Set<string>()
  const changedLinks = new Set<string>()
  const keptLinks = new Set<string>()
  const refuse = (file: string, link: string | undefined) =>
    link == null ? lost.add(file) : changedLinks.add(link)
  /** Files that lose nothing if they already hold what the version has for them. */
  const compare: { file: string; blob: string; link: string | undefined }[] = []
  for (const { mode, blob, file } of versionFiles) {
    if (unreadableName(file)) {
      lost.add(file)
      continue
    }
    const { found, stat, isTarget, link } = await reach(file)
    if (link != null) keptLinks.add(link)
    const isGitlink = mode === GITLINK_MODE
    const isRegular = !isGitlink && mode.startsWith('100') && isTarget && (stat?.isFile() ?? false)
    if (stat == null) {
      if (link != null) changedLinks.add(link)
    } else if (isTarget && (stat.isDirectory() || (stat.isSymbolicLink() && link != null))) {
      // Git leaves a folder where the version has a gitlink; for a file it removes the folder.
      if (isGitlink) continue
      if (link != null) changedLinks.add(link)
      else
        for (const inside of await under(found)) {
          if (inside.junction) changedLinks.add(inside.file)
          else if (!saved.has(fold(inside.file))) lost.add(inside.file)
        }
    } else if (link == null) {
      if (saved.has(fold(found))) continue
      if (isRegular) compare.push({ file: found, blob, link })
      else lost.add(found)
    } else if (!isRegular) {
      changedLinks.add(link)
    } else {
      // Behind a junction: a tracked, unchanged file of the version's entry is as git left it.
      const tracking = indexed.get(fold(found))
      const unchanged =
        tracking?.tag === 'H' &&
        tracking.mode === mode &&
        tracking.blob === blob &&
        !(await modified()).has(fold(found))
      if (!unchanged) compare.push({ file: found, blob, link })
    }
  }

  for (const file of removed) {
    if (unreadableName(file)) {
      lost.add(file)
      continue
    }
    const { stat, isTarget, link } = await reach(file)
    if (isTarget && stat != null && (link != null || !saved.has(fold(file)))) refuse(file, link)
  }

  // One process for all, on the bytes as they are: filters could make different files equal.
  const listed = compare.filter(({ file }) => !/[\r\n]/.test(file))
  for (const { file, link } of compare) if (/[\r\n]/.test(file)) refuse(file, link)
  if (listed.length > 0) {
    const input = listed.map(({ file }) => `./${prefix}${file}\n`).join('')
    const hashes = (await run(['hash-object', '--no-filters', '--stdin-paths'], { input })).split(
      '\n',
    )
    const different = listed.filter(({ blob }, index) => hashes[index]?.trim() !== blob)
    // The bytes may still be what git would write, as with a CRLF checkout.
    const isCheckedOut = async (file: string, blob: string) => {
      if (different.length > MAX_FILTERED_COMPARISONS) return false
      if ((await fs.stat(onDiskPath(file))).size > MAX_COMPARED_BYTES) return false
      if (Number(await run(['cat-file', '-s', blob])) > MAX_COMPARED_BYTES) return false
      try {
        const checkedOut = await run(['cat-file', '--filters', `--path=${prefix}${file}`, blob], {
          encoding: 'latin1',
        })
        return checkedOut === (await fs.readFile(onDiskPath(file), 'latin1'))
      } catch {
        // A filter that fails, or whose output is too long: not known to be the same.
        return false
      }
    }
    for (const { file, blob, link } of different) {
      if (!(await isCheckedOut(file, blob))) refuse(file, link)
    }
  }
  return { lost: [...lost], changedLinks: [...changedLinks], keptLinks: [...keptLinks] }
}

/** How many files a refusal names. */
const MAX_NAMED_FILES = 5

function namesOf(files: readonly string[]): string {
  const more = files.length - MAX_NAMED_FILES
  return files.slice(0, MAX_NAMED_FILES).join(', ') + (more > 0 ? ` and ${more} more` : '')
}

/** The message of the error for a restore that `check` does not allow. */
function refusalMessage({ lost, changedLinks }: RestoreCheck): string {
  const reasons: string[] = []
  if (changedLinks.length > 0) {
    const [links, them] = changedLinks.length > 1 ? ['links', 'them'] : ['link', 'it']
    reasons.push(
      `It would change what is outside the project through the ${links} ${namesOf(changedLinks)}. Take ${them} out of the project folder, then restore again.`,
    )
  }
  // Moving such a file away does not help when it is the version that holds it.
  const unreadable = lost.filter((file) => file.includes('�'))
  const movable = lost.filter((file) => !file.includes('�'))
  if (movable.length > 0) {
    reasons.push(
      `It would lose files that no saved version holds: ${namesOf(movable)}. Move or rename them, then restore again.`,
    )
  }
  if (unreadable.length > 0) {
    reasons.push(
      `The project or the version has files whose names are not valid UTF-8, which cannot be restored here: ${namesOf(unreadable)}. Use git itself to restore this version.`,
    )
  }
  return `This version cannot be restored. ${reasons.join(' ')}`
}

/**
 * Why conflicts stop the repository at `repoRoot`, as `git stash apply` leaves them, or `null`.
 * Like a merge, they stop every project: git commits nothing while there are any.
 */
async function conflictReason(repoRoot: string): Promise<string | null> {
  const unmerged = (await runGit(repoRoot, ['ls-files', '-u', '-z'], { queueKey: repoRoot }))
    .split('\0')
    .filter((entry) => entry !== '')
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
  if (unmerged.length === 0) return null
  return `These files have conflicts that are not resolved yet: ${namesOf([...new Set(unmerged)])}. In the folder ${repoRoot}, edit each file to choose what to keep, then run git add -- <file> and git commit -m "Resolve conflicts". Saving works again after that.`
}

/** What git holds ready to commit (staged) for a project. */
interface Staged {
  /**
   * The files whose staged copy neither a version nor the disk would keep: it differs from `HEAD`
   * and from the disk, and no commit holds it. Repository-relative.
   */
  readonly held: readonly string[]
  /** Whether anything at all is staged, `git add -N` included. */
  readonly any: boolean
}

/** The id of an empty file, which is also what `git add -N` puts in the index. */
const EMPTY_BLOB = /^(?:e69de29bb2d1d643|473a0f4c3be8a936)/

/**
 * What is staged of the project at `relative`. A staged copy whose content is elsewhere on disk (a
 * file renamed) or in some commit, of any branch, is not lost by saving.
 *
 * With `movedTo`, where the project's files are now, they are compared with those there, under the
 * attributes of their new place. The number of git calls does not grow with the number of files.
 * `env` names the index to read, when it is not the repository's.
 */
async function stagedState(
  repoRoot: string,
  relative: string,
  movedTo?: string,
  env?: Readonly<Record<string, string>>,
): Promise<Staged> {
  const run = (args: readonly string[]) =>
    runGit(repoRoot, args, { queueKey: repoRoot, ...(env != null ? { env } : {}) })
  const split = (output: string) => output.split('\0').filter((field) => field !== '')
  const pathspecs = projectPathspecs(relative)
  const cached = ['diff', '--cached', '--no-renames', '-z']
  const changes = split(
    await run([...cached, '--raw', '--no-abbrev', '--ita-visible-in-index', '--', ...pathspecs]),
  )
  const candidates = new Map<string, string>()
  const maybeIntent: string[] = []
  for (let i = 0; i + 1 < changes.length; i += 2) {
    const [, mode, saved, staged, status] = changes[i]!.slice(1).split(' ')
    if (status === 'D' || mode === GITLINK_MODE || saved === staged) continue
    const file = changes[i + 1]!
    candidates.set(file, staged!)
    if (status === 'A' && EMPTY_BLOB.test(staged!)) maybeIntent.push(file)
  }
  const any = changes.length > 0
  // An entry `git add -N` made holds no copy: it looks like a staged empty file, and is not one.
  for (const batch of byLength(maybeIntent, MAX_ARGUMENTS_LENGTH)) {
    const real = split(
      await run([
        ...cached,
        '--name-only',
        '--ita-invisible-in-index',
        '--',
        ...batch.map(literal),
      ]),
    )
    for (const file of batch) if (!real.includes(file)) candidates.delete(file)
  }
  if (candidates.size === 0) return { held: [], any }

  const changed =
    movedTo == null ?
      await editedSinceStaged(repoRoot, candidates, env)
    : await differingAt(repoRoot, relative, movedTo, candidates)
  if (changed.length === 0) return { held: [], any }

  // A file renamed on disk still has its content there.
  const others = split(
    await run(['ls-files', '-z', '--others', '--exclude-standard', '--', ...pathspecs]),
  ).filter((file) => !file.endsWith('/') && !/[\r\n]/.test(file))
  const elsewhere = new Set(
    await hashFiles(
      repoRoot,
      others.map((file) => `./${file}`),
    ),
  )
  const unfound = changed.filter((file) => !elsewhere.has(candidates.get(file)!))
  const committed = await committedBlobs(
    repoRoot,
    unfound.map((file) => candidates.get(file)!),
  )
  return { held: unfound.filter((file) => !committed.has(candidates.get(file)!)), any }
}

/** The ids git would give the files at `paths`, in one call; none when it cannot read one. */
async function hashFiles(repoRoot: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) return []
  const input = paths.map((file) => `${file}\n`).join('')
  return runGit(repoRoot, ['hash-object', '--stdin-paths'], { queueKey: repoRoot, input }).then(
    (output) => output.split('\n').filter((line) => line !== ''),
    () => [],
  )
}

/**
 * Those of the `staged` files (path to id) edited since: git's own answer, with line endings left
 * aside, so modes, times, line-ending conversion, files outside a sparse checkout and names git
 * cannot spell make no difference.
 */
async function editedSinceStaged(
  repoRoot: string,
  staged: ReadonlyMap<string, string>,
  env: Readonly<Record<string, string>> | undefined,
): Promise<string[]> {
  const changed: string[] = []
  const binary: string[] = []
  for (const batch of byLength([...staged.keys()], MAX_ARGUMENTS_LENGTH)) {
    // The raw lines tell a deletion or a change of type, which `--numstat` counts as no lines for
    // an empty file; `--numstat` counts none for a change of mode or line endings.
    const fields = (
      await runGit(
        repoRoot,
        [
          'diff',
          '--raw',
          '--numstat',
          '--no-renames',
          '--ignore-cr-at-eol',
          '-z',
          '--',
          ...batch.map(literal),
        ],
        { queueKey: repoRoot, ...(env != null ? { env } : {}) },
      )
    ).split('\0')
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]!
      if (field.startsWith(':')) {
        const file = fields[++i]!
        if (/ [DT]$/.test(field)) changed.push(file)
      } else if (field !== '') {
        const [added, deleted, ...rest] = field.split('\t')
        const file = rest.join('\t')
        if (added === '-') binary.push(file)
        else if (added !== '0' || deleted !== '0') changed.push(file)
      }
    }
  }
  // For a file git takes as binary (`-diff`), it cannot say whether only line endings differ.
  changed.push(...(await differingBeyondLineEndings(repoRoot, staged, binary)))
  return [...new Set(changed)].filter((file) => staged.has(file))
}

/** Those of `files` that differ from their `staged` blob by more than CR before LF. */
async function differingBeyondLineEndings(
  repoRoot: string,
  staged: ReadonlyMap<string, string>,
  files: readonly string[],
): Promise<string[]> {
  if (files.length === 0) return []
  const output = Buffer.from(
    await runGit(repoRoot, ['cat-file', '--batch'], {
      queueKey: repoRoot,
      encoding: 'latin1',
      input: files.map((file) => `${staged.get(file)!}\n`).join(''),
    }),
    'latin1',
  )
  const withoutCr = (content: Buffer) => content.toString('latin1').replaceAll('\r\n', '\n')
  const differing: string[] = []
  let offset = 0
  for (const file of files) {
    // `<id> blob <size>`, a line feed, the content, a line feed.
    const start = output.indexOf('\n', offset) + 1
    const size = Number(output.toString('latin1', offset, start - 1).split(' ')[2])
    offset = start + size + 1
    const onDisk = await fs.readFile(path.join(repoRoot, file)).catch(() => null)
    if (onDisk == null || withoutCr(onDisk) !== withoutCr(output.subarray(start, start + size)))
      differing.push(file)
  }
  return differing
}

/** Those of the `staged` files of the project at `relative` that are not so at `movedTo`. */
async function differingAt(
  repoRoot: string,
  relative: string,
  movedTo: string,
  staged: ReadonlyMap<string, string>,
): Promise<string[]> {
  const newPlace = await repoRelative(repoRoot, movedTo)
  const inside = isInRepository(newPlace)
  const there: { readonly file: string; readonly at: string }[] = []
  const changed: string[] = []
  for (const file of staged.keys()) {
    const inProject = relative === '.' ? file : file.slice(relative.length + 1)
    // Inside the repository git reads the attributes of the path it is given.
    const at = inside ? `${newPlace}/${inProject}` : path.join(movedTo, inProject)
    const isFile = await fs.stat(path.join(movedTo, inProject)).then(
      (stat) => stat.isFile(),
      () => false,
    )
    if (isFile && !/^"|[\r\n]/.test(at)) there.push({ file, at })
    else changed.push(file)
  }
  const ids = await hashFiles(
    repoRoot,
    there.map(({ at }) => at),
  )
  for (const [i, { file }] of there.entries()) if (ids[i] !== staged.get(file)) changed.push(file)
  return changed
}

/** How many ids one `git log` is asked about. */
const FIND_OBJECT_BATCH = 200

/** Those of `blobs` that some commit, of any branch or stash, holds or held. */
async function committedBlobs(repoRoot: string, blobs: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>()
  const wanted = [...new Set(blobs)]
  for (let start = 0; start < wanted.length; start += FIND_OBJECT_BATCH) {
    const batch = wanted.slice(start, start + FIND_OBJECT_BATCH)
    const output = await runGit(
      repoRoot,
      [
        // Whatever the user's configuration hides: a merge's changes, the first commit's.
        '-c',
        'log.diffMerges=separate',
        'log',
        '--all',
        '--root',
        '-m',
        '--no-renames',
        '--raw',
        '--no-abbrev',
        '--format=',
        ...batch.map((blob) => `--find-object=${blob}`),
      ],
      { queueKey: repoRoot },
    )
    for (const line of output.split('\n')) {
      if (!line.startsWith(':')) continue
      const [, , before, after] = line.split(' ')
      found.add(before!)
      found.add(after!)
    }
  }
  return found
}

/** The message for files {@link stagedState} holds back, or `null` when there are none. */
function stagedReason(repoRoot: string, files: readonly string[]): string | null {
  if (files.length === 0) return null
  return `Git is holding a copy of these files that is ready to be committed, and they have been changed again since: ${namesOf(files)}. Saving a version now would throw that copy away. In the folder ${repoRoot}: to keep that copy, run git commit -m "Keep the staged copy"; to drop it and keep what is on disk, run git reset -- <file>. Then save again.`
}

/**
 * A commit message as `git commit -m` with these paragraphs would leave it: no space at a line's
 * end, no run of blank lines, none at either end.
 */
function cleanedMessage(paragraphs: readonly string[]): string {
  const lines = paragraphs
    .join('\n\n')
    .split('\n')
    .map((line) => line.trimEnd())
  return (
    lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+|\n+$/g, '') + '\n'
  )
}

/**
 * Commit `tree` on `parent` (`null` for the first commit) and move `HEAD` to it, only if `HEAD` is
 * still `parent`: a commit the user makes meanwhile is never undone, the call fails instead. No hook
 * runs, nothing is signed, no gc starts, and the reflog reads as after `git commit -m`.
 * @param beforeMove - runs last before `HEAD` moves; what it throws stops the commit.
 */
async function commitTree(
  repoRoot: string,
  tree: string,
  parent: string | null,
  paragraphs: readonly string[],
  beforeMove?: () => Promise<void>,
): Promise<string> {
  const run = (args: readonly string[], input?: string) =>
    runGit(repoRoot, args, { queueKey: repoRoot, ...(input != null ? { input } : {}) })
  const message = cleanedMessage(paragraphs)
  const configured = [...(await identityArgs(repoRoot)), ...AUTOMATIC]
  const parents = parent != null ? ['-p', parent] : []
  const id = (
    await run([...configured, 'commit-tree', tree, ...parents, '-F', '-'], message)
  ).trim()
  const reflog = `commit${parent == null ? ' (initial)' : ''}: ${message.split('\n', 1)[0]}`
  // Forty zeros (or as many as an id has): the branch must not exist yet.
  const expected = parent ?? '0'.repeat(id.length)
  await beforeMove?.()
  await run([...configured, 'update-ref', '-m', reflog, 'HEAD', id, expected]).catch(
    (error: unknown) => {
      if (!(error instanceof CommandError)) throw error
      if (/but expected|reference already exists/.test(error.stderr))
        throw new GitBusyError(
          'Another commit was being made in this repository while the version was saved. Save again.',
          { cause: error },
        )
      // Another git holds the branch, or left its lock behind: git's text names the file.
      if (/Unable to create '[^']*\.lock'/.test(error.stderr))
        throw new GitBusyError(error.stderr.trim(), { cause: error })
      throw error
    },
  )
  return id
}

/** Fail when another git holds the index: nothing is committed that the index could not then follow. */
async function assertIndexFree(indexFile: string): Promise<void> {
  const lock = `${indexFile}.lock`
  if (await exists(lock)) throw new GitBusyError(indexLockedMessage(lock))
}

/** What a save read of the index, before it staged anything. */
interface IndexRead {
  readonly file: string
  /** `null` where there was no index. */
  readonly content: Buffer | null
}

function readIndex(file: string): Promise<Buffer | null> {
  return fs.readFile(file).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
}

const sameContent = (a: Buffer | null, b: Buffer | null) =>
  a == null || b == null ? a === b : a.equals(b)

/** How often, and how long apart, an index that another git holds or changes is tried again. */
const INDEX_ATTEMPTS = 5
const INDEX_RETRY_MS = 200

/**
 * The files of `pathspecs` whose entry in the index `now` is not the one in the index `read`.
 * Names as bytes (`latin1`).
 */
async function stagedSince(
  repoRoot: string,
  read: string,
  now: string,
  pathspecs: readonly string[],
): Promise<string[]> {
  const entries = async (index: string) => {
    const run = indexRunner(repoRoot, { GIT_INDEX_FILE: index })
    const output = await run(['ls-files', '-s', '-z', '--', ...pathspecs])
    const lines = output.split('\0').filter((line) => line !== '')
    return new Map(lines.map((line) => [line.slice(line.indexOf('\t') + 1), line]))
  }
  const [before, after] = [await entries(read), await entries(now)]
  const files = new Set([...before.keys(), ...after.keys()])
  return [...files].filter((file) => before.get(file) !== after.get(file))
}

/**
 * Put `next` in place of the index file `index`, only if that still is `expected`. Git's lock is
 * held for the comparison and the rename alone, never over a git call: one left behind would stop
 * every save.
 */
async function installIndex(
  index: string,
  expected: Buffer | null,
  next: string,
): Promise<boolean> {
  const lock = `${index}.lock`
  try {
    await (await fs.open(lock, 'wx')).close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return false
  }
  let installed = false
  try {
    if (!sameContent(await readIndex(index), expected)) return false
    await copyIndex(next, lock)
    await renameWithRetry(lock, index)
    installed = true
    return true
  } finally {
    // Once renamed, a lock of this name is someone else's.
    if (!installed) await fs.rm(lock, { force: true })
  }
}

/**
 * Set the index to `HEAD` for `pathspecs`, after a save. Only entries that still are what the save
 * `read`: what the user staged since stays. The new index is made from a copy, and put in place
 * only if the index has not changed meanwhile.
 */
async function followHead(
  repoRoot: string,
  read: IndexRead,
  pathspecs: readonly string[],
): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'enso-index-'))
  try {
    const next = path.join(directory, 'index')
    const before = path.join(directory, 'read')
    if (read.content != null) await fs.writeFile(before, read.content)
    for (let attempt = 1; attempt <= INDEX_ATTEMPTS; attempt++) {
      if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, INDEX_RETRY_MS))
      await fs.rm(next, { force: true })
      await copyIndex(read.file, next)
      const current = await readIndex(next)
      const since =
        sameContent(current, read.content) ?
          []
        : await stagedSince(repoRoot, before, next, pathspecs)
      // The names git gave are bytes already; the pathspecs are text.
      const asBytes = (text: string) => Buffer.from(text, 'utf8').toString('latin1')
      const specs = [...pathspecs.map(asBytes), ...since.map((file) => `:(exclude,literal)${file}`)]
      await indexRunner(repoRoot, { GIT_INDEX_FILE: next })(
        ['reset', '-q', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'],
        specs.map((spec) => `${spec}\0`).join(''),
      )
      if (await installIndex(read.file, current, next)) return
    }
    const lock = `${read.file}.lock`
    throw new Error(
      (await exists(lock)) ? indexLockedMessage(lock) : 'The index kept changing meanwhile.',
    )
  } finally {
    await fs
      .rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      .catch((error: unknown) => console.warn(`Failed to remove ${directory}:`, error))
  }
}

/** A pattern for `file` (repository-relative) in an ignore file, matching it and nothing else. */
function ignorePattern(file: string): string {
  return `/${file.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`
}

/**
 * The files git ignores in the project now, which a restore of the tree `source` leaves where they
 * are, and which the ignore rules would no longer cover afterwards: the next save would add them.
 * Git is asked with the rules as they will be, laid out in an empty folder: the version's
 * `.gitignore` files (and any ignored one of the project's, which stays), those of the folders above
 * the project, and the repository's and user's own. `excludable` says whether listing the files in
 * `.git/info/exclude` would keep them ignored; a rule that takes them back by name outranks it.
 */
async function exposedByRestoring(
  repoRoot: string,
  relative: string,
  source: string,
): Promise<{ readonly files: readonly string[]; readonly excludable: boolean }> {
  const run = (args: readonly string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
  const split = (output: string) => output.split('\0').filter((line) => line !== '')
  const prefix = relative === '.' ? '' : `${relative}/`
  const fold = (await ignoresCase(repoRoot)) ? foldCase : (file: string) => file
  const ignored = split(
    await run([
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--',
      ...projectPathspecs(relative),
    ]),
  )
  if (ignored.length === 0) return { files: [], excludable: false }
  /** The version's files, project-relative, with their blobs. */
  const version = new Map(
    split(await run(['ls-tree', '-r', '-z', source])).map((line) => {
      const tab = line.indexOf('\t')
      return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2]!]
    }),
  )
  const inVersion = new Set([...version.keys()].map((file) => fold(`${prefix}${file}`)))
  const candidates = ignored.filter((file) => !inVersion.has(fold(file)))
  if (candidates.length === 0) return { files: [], excludable: false }

  const isRules = (file: string) => fold(file).split('/').at(-1) === '.gitignore'
  const rules = await fs.mkdtemp(path.join(os.tmpdir(), 'enso-ignore-'))
  try {
    const tree = path.join(rules, 'tree')
    await fs.mkdir(tree)
    const place = async (file: string, content: Buffer) => {
      const target = path.join(tree, ...file.split('/'))
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, content)
    }
    const copy = async (file: string) => {
      const content = await fs.readFile(path.join(repoRoot, file)).catch(() => null)
      if (content != null) await place(file, content)
    }
    const segments = relative === '.' ? [] : relative.split('/')
    for (let depth = 0; depth < segments.length; depth++) {
      await copy([...segments.slice(0, depth), '.gitignore'].join('/'))
    }
    for (const file of candidates.filter(isRules)) await copy(file)
    for (const [file, blob] of version) {
      if (!isRules(file)) continue
      // As a checkout would write it: a filter may change what the file says.
      const content = await runGit(
        repoRoot,
        ['cat-file', '--filters', `--path=${prefix}${file}`, blob],
        {
          queueKey: repoRoot,
          encoding: 'latin1',
        },
      )
      await place(`${prefix}${file}`, Buffer.from(content, 'latin1'))
    }
    const gitDirectory = (await run(['rev-parse', '--absolute-git-dir'])).trim()
    /** Those of `files` the rules laid out ignore, with `config` over the user's. */
    const ignoredBy = async (files: readonly string[], config: readonly string[]) => {
      const output = await runGit(
        tree,
        [...config, 'check-ignore', '--no-index', '-z', '--stdin'],
        {
          queueKey: repoRoot,
          env: { GIT_DIR: gitDirectory, GIT_WORK_TREE: tree },
          input: files.map((file) => `${file}\0`).join(''),
        },
      ).catch((error: unknown) => {
        // Exit code 1: none of them is ignored.
        if (error instanceof CommandError && error.code === 1) return ''
        throw error
      })
      return new Set(split(output))
    }
    // The user's own excludes file is read where it is now: a relative one git would look for in
    // this folder. It answers only if the restore leaves it as it is. Inside the project that is an
    // ignored file the version does not have: a tracked one, or one the save before the restore
    // takes, is rewritten or removed. Unset, git exits 1.
    const own = (await run(['config', '--path', 'core.excludesFile']).catch(() => '')).trim()
    let ownRules: readonly string[] = []
    if (own !== '') {
      const at = path.resolve(repoRoot, own)
      const kept = new Set(ignored.filter((file) => !inVersion.has(fold(file))).map(fold))
      const changed = (file: string) =>
        (relative === '.' ? isInRepository(file) : fold(file).startsWith(fold(prefix))) &&
        !kept.has(fold(file))
      // As named, and where links lead: the restore may rewrite either.
      const places = [
        path.relative(repoRoot, at).split(path.sep).join('/'),
        await repoRelative(repoRoot, at),
      ]
      const read = places.some(changed) ? path.join(rules, 'none') : at
      ownRules = ['-c', `core.excludesFile=${read}`]
    }
    const stillIgnored = await ignoredBy(candidates, ownRules)
    const files = candidates.filter((file) => !stillIgnored.has(file))
    if (files.length === 0) return { files, excludable: false }
    const extra = path.join(rules, 'exclude')
    await fs.writeFile(extra, files.map((file) => `${ignorePattern(file)}\n`).join(''))
    const excluded = await ignoredBy(files, ['-c', `core.excludesFile=${extra}`])
    return { files, excludable: excluded.size === files.length }
  } finally {
    await fs.rm(rules, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

/** The message of the error for a restore that would expose ignored files. */
function exposedFilesMessage(files: readonly string[], excludeFile: string | null): string {
  const help =
    excludeFile != null ?
      `Move them out of the project, or list them in ${excludeFile} (a private ignore file that a restore does not change)`
    : 'Move them out of the project'
  return `This version cannot be restored: its ignore rules (.gitignore) are older, and these files, which git leaves alone now, would be saved from then on: ${namesOf(files)}. ${help}, then restore again.`
}

/** Whether a path relative to the repository is in it. On another drive of Windows it is absolute. */
function isInRepository(relative: string): boolean {
  return relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative)
}

/** `p` relative to `repoRoot` (resolving links first), with `/` separators; `.` for the root. */
async function repoRelative(repoRoot: string, p: string): Promise<string> {
  const relative = path.relative(await fs.realpath(repoRoot), await realpathOrParent(p))
  return relative === '' ? '.' : relative.split(path.sep).join('/')
}

/**
 * `fs.realpath(p)`, or, for a path that no longer exists (the old path after a move), the real path
 * of its nearest existing ancestor joined with the rest.
 */
async function realpathOrParent(p: string): Promise<string> {
  try {
    return await fs.realpath(p)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const parent = path.dirname(p)
    if (parent === p) throw error
    return path.join(await realpathOrParent(parent), path.basename(p))
  }
}

/** The nearest ancestor of `p` (or `p` itself) that exists. */
async function existingAncestor(p: string): Promise<string> {
  let current = path.resolve(p)
  while (!(await exists(current))) {
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return current
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

/** Why `repoRoot` cannot be used, or `null`. One git call resolves every state's path. */
async function blockedReason(repoRoot: string): Promise<string | null> {
  const gitPaths = (
    await runGit(
      repoRoot,
      ['rev-parse', ...BLOCKING_STATES.flatMap(([name]) => ['--git-path', name])],
      { queueKey: repoRoot },
    )
  ).split(/\r?\n/)
  for (const [i, [, message]] of BLOCKING_STATES.entries()) {
    const gitPath = gitPaths[i]
    if (gitPath && (await exists(path.resolve(repoRoot, gitPath)))) return message
  }
  return null
}

function lockMessage(error: unknown): string | null {
  return error instanceof CommandError && error.stderr.includes('index.lock') ?
      error.stderr.trim()
    : null
}

/** `message` without the {@link MOVED_FROM_TRAILER} lines at its end. */
function withoutMoveTrailer(message: string): string {
  const isTrailer = (line: string) => line.startsWith(`${MOVED_FROM_TRAILER}: `)
  const lines = message.split(/\r?\n/)
  if (!isTrailer(lines[lines.length - 1] ?? '')) return message
  while (lines.length > 0 && (isTrailer(lines.at(-1)!) || lines.at(-1)!.trim() === '')) lines.pop()
  return lines.join('\n').trim()
}

/**
 * The path in a commit message's {@link MOVED_FROM_TRAILER} trailer, or `null`. A path that is not
 * a plain repository-relative one (absolute, with a backslash or an empty, `.` or `..` segment, or
 * one git could read as an option or pathspec magic) is ignored: a trailer is only text in a commit
 * message, which anyone can write. Glob characters are fine: every pathspec is literal (see
 * {@link literal}).
 */
function movedFrom(message: string): string | null {
  const prefix = `${MOVED_FROM_TRAILER}: `
  const line = message
    .split(/\r?\n/)
    .reverse()
    .find((candidate) => candidate.startsWith(prefix))
  if (line == null) return null
  const from = line.slice(prefix.length).trim()
  const unsafe =
    from === '' ||
    /^[/:-]/.test(from) ||
    /^[a-zA-Z]:/.test(from) ||
    from.includes('\\') ||
    from.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  return unsafe ? null : from
}

/**
 * Whether commit `id` only records a move out of the repository, and so is no version of the project
 * at `relative`: it has the trailer, and the project is not in it. A later save squashed into it
 * brings the project back, or, for another project, leaves it there. A project at the repository
 * root is never absent: for that one, all the commit does must be to remove what is in a folder the
 * trailer names.
 */
async function isMoveOut(
  run: (args: string[]) => Promise<string>,
  repoRoot: string,
  id: string,
  message: string,
  relative: string,
): Promise<boolean> {
  const trailer = `${MOVED_OUT_TRAILER}: `
  const folders = message
    .split(/\r?\n/)
    .filter((line) => line.startsWith(trailer))
    .map((line) => line.slice(trailer.length))
  if (folders.length === 0) return false
  if (relative !== '.') return !(await objectExists(repoRoot, `${id}:${relative}`))
  // `--first-parent -m`: what a merge changed, in the words of an older git.
  const changes = (
    await run([
      'show',
      '--format=',
      '--name-status',
      '--no-renames',
      '-z',
      '--first-parent',
      '-m',
      id,
      '--',
      ...projectPathspecs(relative),
    ])
  )
    .split('\0')
    .filter((field) => field !== '')
  // A message keeps no space at a line's end, so names are compared without them.
  const isIn = (file: string, folder: string) => {
    const names = folder.split('/')
    const path = file.split('/')
    return (
      path.length > names.length && names.every((name, i) => path[i]!.trimEnd() === name.trimEnd())
    )
  }
  for (let i = 0; i < changes.length; i += 2) {
    if (changes[i]!.trim() !== 'D') return false
    if (!folders.some((folder) => isIn(changes[i + 1]!, folder))) return false
  }
  return true
}

/** A version, with the project's repository-relative path at that version. */
interface LoggedVersion extends VersionEntry {
  readonly relativePath: string
}

/** How many moves `log` follows back at most: a guard against a cycle of trailers. */
const MAX_FOLLOWED_MOVES = 100

/**
 * Whether `revision` (a validated version id, optionally with `:<path>` or `^{tree}`) names an
 * object. Resolving it first means a missing path fails as such, and is never read as anything else.
 */
function objectExists(repoRoot: string, revision: string): Promise<boolean> {
  return runGit(repoRoot, ['cat-file', '-e', revision], { queueKey: repoRoot }).then(
    () => true,
    () => false,
  )
}

/** The message of the error for a restore across a move that `.enso` folders tracked in git block. */
const TRACKED_ENSO_MESSAGE =
  'This version cannot be restored here: the repository tracks the project’s .enso folder, both at the version’s path and at the current one.'

/** Options for {@link LocalVersioning}. */
export interface LocalVersioningOptions {
  /** Which repositories the user has agreed to have versioned. Nothing else is ever committed to. */
  readonly consent: VersioningConsent
}

/**
 * {@link LocalVersioning.replaceAsVersion} could not save the project's current state as a version,
 * and so changed nothing.
 */
export class VersionSaveError extends Error {}

/**
 * Files stop a save or a restore until the user deals with them: unresolved conflicts, or contents
 * staged and then edited again. A repository in the middle of a merge or the like is a plain error.
 */
export class FilesWaitError extends Error {}

/** Another git was at work in the repository: trying again may well succeed. */
class GitBusyError extends Error {}

/** The message of the version that keeps staged copies a move would otherwise drop. */
const STAGED_COPY_MESSAGE = 'Kept the staged copy before a move'

/** The message of the error thrown for an operation on a repository that is not enabled. */
export function notEnabledMessage(repoRoot: string): string {
  return `Versioning is not enabled for the repository at ${repoRoot}.`
}

/**
 * Versioning of local projects in git repositories.
 *
 * A repository is versioned only once it is *enabled* (see {@link LocalVersioning.enable}): the
 * user's home folder or work monorepo may enclose their projects, and committing to it unasked
 * would be wrong. Automatic commits skip a repository that is not enabled, and the operations
 * that write to it (`commit`, `restore`, `setComment`) reject. Reading history never needs consent.
 */
export class LocalVersioning {
  private readonly consent: VersioningConsent

  /** Create versioning that commits only to the repositories `options.consent` has enabled. */
  constructor(options: LocalVersioningOptions) {
    this.consent = options.consent
  }

  /** Fails unless the repository at `repoRoot` is enabled. Call it only under the lock. */
  private async assertEnabledIn(repoRoot: string): Promise<void> {
    if (!(await this.consent.isEnabled(repoRoot))) throw new Error(notEnabledMessage(repoRoot))
  }

  /** Whether `projectPath` is in a repository, has unsaved changes, and when it was last saved. */
  async status(projectPath: string): Promise<VersioningStatus> {
    if ((await findGit()) == null) return NO_GIT
    const repoRoot = await findRepoRoot(projectPath)
    if (repoRoot == null) return NO_REPOSITORY
    return exclusive(repoRoot, () => this.statusIn(repoRoot, projectPath))
  }

  private async statusIn(repoRoot: string, projectPath: string): Promise<VersioningStatus> {
    const blocked = await blockedReason(repoRoot)
    const enabled = await this.consent.isEnabled(repoRoot)
    const optedOut = await this.consent.isOptedOut(repoRoot)
    try {
      const relative = await repoRelative(repoRoot, projectPath)
      const run = (args: string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
      const changes = await run([
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
        '--',
        ...projectPathspecs(relative),
      ])
      // The same checks as a save and a restore make, so that none refuses what this does not show.
      const waiting =
        blocked ??
        (await conflictReason(repoRoot)) ??
        stagedReason(repoRoot, (await stagedState(repoRoot, relative)).held)
      let lastVersion: VersionSummary | null = null
      if (
        await run(['rev-parse', '--verify', '--quiet', 'HEAD']).then(
          () => true,
          () => false,
        )
      ) {
        const pathspecs = projectPathspecs(relative)
        // The newest commit that is a version: moves out of the repository are passed over.
        for (let skip = 0; lastVersion == null; skip++) {
          const log = await run([
            'log',
            '-1',
            `--skip=${skip}`,
            '--format=%H%x00%cI%x00%B',
            '--',
            ...pathspecs,
          ])
          const [id, date, message = ''] = log.split('\0')
          if (!id || !date) break
          if (!(await isMoveOut(run, repoRoot, id, message, relative))) lastVersion = { id, date }
        }
      }
      return {
        git: true,
        repoRoot,
        changed: changes.trim() !== '',
        lastVersion,
        blocked: waiting,
        enabled,
        optedOut,
      }
    } catch (error) {
      const locked = lockMessage(error)
      if (locked == null) throw error
      return {
        git: true,
        repoRoot,
        changed: false,
        lastVersion: null,
        blocked: locked,
        enabled,
        optedOut,
      }
    }
  }

  /**
   * `git init` in `rootPath`, and the root `.gitignore`, and enable versioning for the new
   * repository. Returns the repository root. Runs under the lock of the repository it creates.
   */
  async init(rootPath: string): Promise<{ readonly repoRoot: string }> {
    return exclusive(rootPath, () => this.initIn(rootPath))
  }

  private async initIn(rootPath: string): Promise<{ readonly repoRoot: string }> {
    await runGit(rootPath, ['init'])
    const ignoreFile = path.join(rootPath, '.gitignore')
    let existing = ''
    try {
      existing = await fs.readFile(ignoreFile, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const lines = existing.split(/\r?\n/).map((line) => line.trim())
    if (!lines.includes(ENSO_IGNORE_LINES[0]!)) {
      const separator = existing === '' || existing.endsWith('\n') ? '' : '\n'
      await fs.appendFile(ignoreFile, separator + ENSO_IGNORE_LINES.join('\n') + '\n')
    }
    const repoRoot = await findRepoRoot(rootPath)
    if (repoRoot == null) throw new Error(`Failed to initialise a repository in ${rootPath}`)
    await this.consent.enable(repoRoot)
    return { repoRoot }
  }

  /**
   * Agree to have the repository at `repoRoot` versioned.
   * @throws {Error} when `repoRoot` is not the root of a repository.
   */
  async enable(repoRoot: string): Promise<void> {
    await exclusive(repoRoot, async () => {
      const found = await findRepoRoot(repoRoot).catch(() => null)
      if (found == null || (await repositoryKey(found)) !== (await repositoryKey(repoRoot)))
        throw new Error(`${repoRoot} is not the root of a git repository.`)
      await this.consent.enable(repoRoot)
    })
  }

  /** Stop versioning the repository at `repoRoot`. Its history is left as it is. */
  async disable(repoRoot: string): Promise<void> {
    await exclusive(repoRoot, () => this.consent.disable(repoRoot))
  }

  /**
   * Enable the repository at `repoRoot` if its root is `rootPath` (the user's local projects
   * folder) or inside it, unless the user opted out of it. Paths are compared by
   * {@link repositoryKey}, so a root reached through a link or junction (OneDrive), or spelt in
   * another case on Windows, still matches git's real path. A repository above the root (a home
   * folder's dotfiles, a work monorepo) is left for the user to decide. Returns whether the
   * repository is enabled afterwards.
   */
  async enableIfInside(repoRoot: string, rootPath: string): Promise<{ readonly enabled: boolean }> {
    if (await this.consent.isEnabled(repoRoot)) return { enabled: true }
    if (await this.consent.isOptedOut(repoRoot)) return { enabled: false }
    const repoKey = await repositoryKey(repoRoot)
    const rootKey = await repositoryKey(rootPath)
    const rootPrefix = rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep
    if (repoKey !== rootKey && !repoKey.startsWith(rootPrefix)) return { enabled: false }
    await this.enable(repoRoot)
    return { enabled: true }
  }

  /**
   * The repository containing `p` (which may no longer exist, as after a move), or `null` when
   * there is none or git is not installed.
   */
  async repositoryOf(p: string): Promise<string | null> {
    if ((await findGit()) == null) return null
    return findRepoRoot(await existingAncestor(p))
  }

  /**
   * Commit the move of a project from `oldPath` to `newPath`. When both are in the same repository,
   * `message` may be built from the repository-relative paths, and the commit carries an
   * {@link MOVED_FROM_TRAILER} trailer naming the old path. When the project left the old path's
   * repository, only its removal is committed there, with a message of its own and a
   * {@link MOVED_OUT_TRAILER} trailer; nothing is committed where it went. The move
   * has already happened, so a failure is logged and never thrown, and waiting — the repository
   * lookups included — is bounded by {@link VERSIONING_TIMEOUT_MS}. Returns the failure's message,
   * if any.
   */
  async commitMove(
    oldPath: string,
    newPath: string,
    message: string | ((moved: MovedPaths) => string),
  ): Promise<string | undefined> {
    const work = async () => {
      const repoRoot = await this.repositoryOf(newPath)
      const oldRoot = await this.repositoryOf(oldPath)
      if (oldRoot == null) return
      if (repoRoot == null || (await repositoryKey(repoRoot)) !== (await repositoryKey(oldRoot))) {
        await this.commitMoveOut(oldRoot, oldPath, newPath)
        return
      }
      await exclusive(repoRoot, async () => {
        if (!(await this.consent.isEnabled(repoRoot))) return
        const moved = {
          from: await repoRelative(repoRoot, oldPath),
          to: await repoRelative(repoRoot, newPath),
        }
        await this.commitIn(
          repoRoot,
          [oldPath, newPath],
          typeof message === 'string' ? message : message(moved),
          [`${MOVED_FROM_TRAILER}: ${moved.from}`],
          newPath,
        )
      })
    }
    try {
      await withinVersioningTimeout(work())
      return undefined
    } catch (error) {
      console.error(`Failed to commit the move of ${oldPath} to ${newPath}:`, error)
      return error instanceof Error ? error.message : String(error)
    }
  }

  /** Commit the removal of the project that was at `oldPath`, moved out of `repoRoot`. */
  private async commitMoveOut(repoRoot: string, oldPath: string, newPath: string): Promise<void> {
    await exclusive(repoRoot, async () => {
      if (!(await this.consent.isEnabled(repoRoot))) return
      // Something is (still, or again) at the old path: there is no removal to record.
      if ((await entryAt(oldPath)) != null) return
      const blocked = await blockedReason(repoRoot)
      if (blocked != null) throw new Error(blocked)
      const relative = await repoRelative(repoRoot, oldPath)
      const run = (args: readonly string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
      // A submodule is also recorded in `.gitmodules`: removing it is the user's, staged or not.
      const entries = [await run(['ls-files', '-s', '-z', '--', literal(relative)])]
      if (await objectExists(repoRoot, 'HEAD'))
        entries.push(await run(['ls-tree', '-z', 'HEAD', '--', literal(relative)]))
      const isSubmodule = entries
        .join('')
        .split('\0')
        .some((entry) => entry.startsWith(GITLINK_MODE) && entry.endsWith(`\t${relative}`))
      if (isSubmodule) return
      const conflicts = await conflictReason(repoRoot)
      if (conflicts != null) throw new FilesWaitError(conflicts)
      // The move has happened, so it is recorded; what only the index holds gets a version first.
      const { held } = await stagedState(repoRoot, relative, newPath)
      if (held.length > 0) {
        await commitStaged(repoRoot, held.map(literal), [STAGED_COPY_MESSAGE])
      }
      // Through the index, not `add`: the removal may be staged already, and `add` looks past files
      // marked unchanged or outside a sparse checkout. A tracked `.enso` has left too.
      const hasHead = await objectExists(repoRoot, 'HEAD')
      const paragraphs = [
        `Moved ${path.basename(oldPath)} out of the repository`,
        `${MOVED_OUT_TRAILER}: ${relative}`,
      ]
      // Nothing is recorded that the index could not then follow.
      const id =
        hasHead ?
          await commitStaged(repoRoot, [literal(relative)], paragraphs, 'none', async () =>
            assertIndexFree(await indexPath(repoRoot)),
          )
        : null
      // The files leave the index too, committed or not, or the user's next commit would hold them.
      try {
        await removeFromIndex(indexRunner(repoRoot), [literal(relative)])
      } catch (error) {
        const reason =
          lockMessage(error) ?? (error instanceof Error ? error.message : String(error))
        throw new Error(
          id == null ? reason : (
            `The move was recorded, but git could not update its index: ${reason}`
          ),
          { cause: error },
        )
      }
    })
  }

  /**
   * Commit everything under `paths` (all in one repository). `null` when nothing changed.
   *
   * These are automatic, path-scoped snapshots, so the user's hooks (`--no-verify` and
   * {@link AUTOMATIC}'s `core.hooksPath`) and commit signing, made for hand-written commits, never
   * apply: they could block or hang a close, or push a snapshot somewhere.
   * @throws {Error} when the repository is not enabled (see {@link commitIfEnabled}).
   */
  async commit(paths: readonly string[], message: string): Promise<{ readonly id: string | null }> {
    const first = paths[0]
    if (first == null) return { id: null }
    // A path may have just been moved away, so look for the repository from one that exists.
    const repoRoot = await findRepoRoot(await existingAncestor(first))
    if (repoRoot == null) throw new Error(`${first} is not in a git repository`)
    return exclusive(repoRoot, async () => {
      await this.assertEnabledIn(repoRoot)
      return this.commitIn(repoRoot, paths, message)
    })
  }

  /**
   * {@link commit} for automatic saves (a close): when there is no repository, git is not
   * installed, or the repository is not enabled, nothing is recorded and `id` is `null`. With
   * `quietWhenFilesWait` that is so for a {@link FilesWaitError} too: `status` shows it meanwhile.
   */
  async commitIfEnabled(
    paths: readonly string[],
    message: string,
    options: { readonly quietWhenFilesWait?: boolean } = {},
  ): Promise<{ readonly id: string | null }> {
    const first = paths[0]
    if (first == null) return { id: null }
    const repoRoot = await this.repositoryOf(first)
    if (repoRoot == null) return { id: null }
    return exclusive(repoRoot, async () => {
      if (!(await this.consent.isEnabled(repoRoot))) return { id: null }
      try {
        return await this.commitIn(repoRoot, paths, message)
      } catch (error) {
        if (options.quietWhenFilesWait === true && error instanceof FilesWaitError) {
          return { id: null }
        }
        throw error
      }
    })
  }

  /**
   * Let git pack the repository if it has grown enough, as `git commit` would (`commit-tree`
   * starts nothing). It runs after the operation in progress, which nothing waits for, and a
   * failure is ignored.
   */
  private maintain(repoRoot: string): void {
    const run = (args: readonly string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
    void exclusive(repoRoot, async () => {
      // `git commit` starts none where this is off; `gc --auto` does not look. Unset: exit 1.
      const auto = await run(['config', '--bool', 'maintenance.auto']).catch(() => '')
      if (auto.trim() !== 'false') await run([...AUTOMATIC, 'gc', '--auto', '--quiet'])
    }).catch(() => {})
  }

  /**
   * {@link commit} without the lock; `trailers` form the message's last paragraph. For a move,
   * `movedTo` is where the files of the first path are now.
   *
   * The version is put together in a temporary index, and the index itself changes only after the
   * commit, so a save that fails, or that the app does not live to finish, leaves nothing staged
   * that would pass for the user's.
   */
  private async commitIn(
    repoRoot: string,
    paths: readonly string[],
    message: string,
    trailers: readonly string[] = [],
    movedTo?: string,
  ): Promise<{ readonly id: string | null }> {
    const once = () => this.commitOnce(repoRoot, paths, message, trailers, movedTo)
    return once().catch(async (error: unknown) => {
      // The user's git was at work: once more, from what is there now.
      if (!(error instanceof GitBusyError)) throw error
      await new Promise((resolve) => setTimeout(resolve, INDEX_RETRY_MS))
      return once()
    })
  }

  /** One attempt of {@link commitIn}. */
  private async commitOnce(
    repoRoot: string,
    paths: readonly string[],
    message: string,
    trailers: readonly string[],
    movedTo: string | undefined,
  ): Promise<{ readonly id: string | null }> {
    const blocked = await blockedReason(repoRoot)
    if (blocked != null) throw new Error(blocked)
    const conflicts = await conflictReason(repoRoot)
    if (conflicts != null) throw new FilesWaitError(conflicts)
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'enso-save-'))
    try {
      const allRelatives = await Promise.all(paths.map((p) => repoRelative(repoRoot, p)))
      const run = (args: readonly string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
      /** `HEAD` and its tree, or `null`s before the first commit. */
      const head = () =>
        run(['rev-parse', 'HEAD', 'HEAD^{tree}']).then(
          (output) => output.trim().split('\n') as [string, string],
          () => [null, null] as const,
        )
      let [parent, parentTree] = await head()
      // `git add` fails on a pathspec that matches nothing known to git (the old path of a
      // project that was never versioned, a new path holding only ignored files).
      const known = async (git: typeof run, relative: string) =>
        (await git(['ls-files', '--cached', '--', literal(relative)])).trim() !== '' ||
        (parent != null &&
          (await git(['ls-tree', '-r', '--name-only', parent, '--', literal(relative)])).trim() !==
            '')
      const toAdd: string[] = []
      for (const [i, relative] of allRelatives.entries()) {
        if ((await exists(paths[i]!)) || (await known(run, relative))) toAdd.push(relative)
      }
      if (toAdd.length === 0) return { id: null }

      // The check for what is staged and the version are both made from one copy of the index:
      // what is staged after it is taken is the user's, and stays.
      const copy = path.join(directory, 'index')
      const indexFile = await indexPath(repoRoot)
      const env = { GIT_INDEX_FILE: copy }
      const takeIndex = async () => {
        await copyIndex(indexFile, copy)
        return readIndex(copy)
      }
      let content = await takeIndex()

      let staged = false
      const moving: string[] = []
      for (const [i, relative] of allRelatives.entries()) {
        if (!toAdd.includes(relative)) continue
        const movedFrom = i === 0 && movedTo != null
        const newPlace = movedFrom ? movedTo : undefined
        const state = await stagedState(repoRoot, relative, newPlace, env)
        staged ||= state.any
        // A move cannot be refused: it has happened. The staged copies get a version of their own.
        if (movedFrom) moving.push(...state.held)
        else {
          const waiting = stagedReason(repoRoot, state.held)
          if (waiting != null) throw new FilesWaitError(waiting)
        }
      }
      if (moving.length > 0) {
        await commitStaged(repoRoot, moving.map(literal), [STAGED_COPY_MESSAGE])
        ;[parent, parentTree] = await head()
        content = await takeIndex()
      }

      // Everything from here on is staged in the copy. It starts as the index is, so that what
      // only the index says (a file added despite an ignore rule, a mode) is saved.
      const read: IndexRead = { file: indexFile, content }
      const index = (args: readonly string[], input?: string) =>
        runGit(repoRoot, args, {
          queueKey: repoRoot,
          env,
          ...(input != null ? { input } : {}),
        })
      const ignoreCase = await ignoresCase(repoRoot)
      const renamed = ignoreCase ? await unstageCaseRenames(index, repoRoot, toAdd) : []
      // `add` rejects an exclude pathspec that matches an ignored folder, so unstage `.enso` after.
      await index(['add', '-A', '--', ...toAdd.map(literal)])
      // Tracked before, so tracked still, even where an ignore rule matches them.
      if (renamed.length > 0) {
        await index(
          ['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'],
          renamed.map((file) => `${literal(file)}\0`).join(''),
        )
      }
      await index(['reset', '--quiet', '--', ...toAdd.map((r) => literal(ensoFolder(r)))])
      // Everything else as `HEAD` has it: what the user staged there is not committed.
      if (!toAdd.includes('.')) {
        const projects = toAdd.map((r) => `:(exclude,literal)${r}`)
        await index(['reset', '--quiet', '--', '.', ...projects])
      }
      const tree = (await index(['write-tree'])).trim()
      const unchanged = tree === parentTree
      if (unchanged && !staged) return { id: null }
      const relatives: string[] = []
      for (const relative of toAdd) if (await known(index, relative)) relatives.push(relative)
      const pathspecs = [...relatives.map(literal), ...relatives.map(excludeEnso)]
      if (unchanged || relatives.length === 0) {
        // Nothing to save. What is still staged is in a version or on disk already, left by a save
        // or a restore that did not finish: the index goes back to `HEAD`.
        if (staged && parent != null && relatives.length > 0) {
          await followHead(repoRoot, read, pathspecs)
        }
        return { id: null }
      }
      const paragraphs = [message, ...(trailers.length > 0 ? [trailers.join('\n')] : [])]
      // Nothing is committed that the index could not then follow.
      const id = await commitTree(repoRoot, tree, parent, paragraphs, () =>
        assertIndexFree(indexFile),
      )
      await followHead(repoRoot, read, pathspecs).catch((error: unknown) => {
        const reason =
          lockMessage(error) ?? (error instanceof Error ? error.message : String(error))
        throw new Error(
          `The version was saved, but git could not update its index, so git still shows the changes as not committed: ${reason}`,
          { cause: error },
        )
      })
      this.maintain(repoRoot)
      return { id }
    } catch (error) {
      throw lockMessage(error) != null ? new Error(lockMessage(error)!) : error
    } finally {
      await fs
        .rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        .catch((error: unknown) => console.warn(`Failed to remove ${directory}:`, error))
    }
  }

  /**
   * The project's versions, newest first, including those from before its renames and moves. Empty
   * if the repository has no commits for it.
   */
  async log(projectPath: string): Promise<readonly VersionEntry[]> {
    const repoRoot = await findRepoRoot(projectPath)
    if (repoRoot == null) return []
    const versions = await exclusive(repoRoot, () => this.logIn(repoRoot, projectPath))
    return versions.map(({ relativePath: _relativePath, ...version }) => version)
  }

  /**
   * The project's versions, newest first, following its moves back. The commits at the current
   * path are read newest first up to the first one carrying an {@link MOVED_FROM_TRAILER} trailer:
   * one naming another path moved the project in, so it is listed and the commits before it at that
   * path follow (at most {@link MAX_FOLLOWED_MOVES} moves); one naming this path moved an earlier
   * project away, so neither it nor anything older here is listed. Each version records the path
   * the project had then.
   *
   * A project at the repository root is never moved in or away, so trailers are not followed;
   * since `git log -- .` lists every commit, its history starts at the commit that last added the
   * root `package.yaml` (before it, the root was not this project).
   */
  private async logIn(repoRoot: string, projectPath: string): Promise<readonly LoggedVersion[]> {
    const run = (args: readonly string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
    const hasCommit = (revision: string) =>
      run(['rev-parse', '--verify', '--quiet', revision]).then(
        () => true,
        () => false,
      )
    if (!(await hasCommit('HEAD'))) return []
    let relative = await repoRelative(repoRoot, projectPath)
    const atRoot = relative === '.'
    const rootSince =
      atRoot ?
        (
          await run(['log', '-1', '--format=%H', '--diff-filter=A', '--', literal('package.yaml')])
        ).trim()
      : ''
    let before: string | null = null
    const seen = new Set<string>()
    const commits: {
      readonly id: string
      readonly date: string
      readonly name: string
      readonly email: string
      readonly message: string
      readonly relativePath: string
    }[] = []
    for (let moves = 0; moves <= MAX_FOLLOWED_MOVES; moves++) {
      const output = await run([
        'log',
        '--format=%H%x00%cI%x00%an%x00%ae%x00%B%x1e',
        ...(before != null ? [`${before}^`] : []),
        '--',
        ...projectPathspecs(relative),
      ])
      const segment = output
        .split('\x1e')
        .filter((record) => record.trim() !== '')
        .map((record) => {
          const [id = '', date = '', name = '', email = '', message = ''] = record
            .replace(/^\r?\n/, '')
            .split('\0')
          return { id, date, name, email, message: message.trim(), relativePath: relative }
        })
      let movedIn: { readonly id: string; readonly from: string } | null = null
      for (const commit of segment) {
        if (seen.has(commit.id)) break
        const from = atRoot ? null : movedFrom(commit.message)
        // A move away from this path: what is older here belongs to the project that left.
        if (from === relative) break
        // A move out of the repository holds nothing to show or restore.
        if (await isMoveOut(run, repoRoot, commit.id, commit.message, relative)) continue
        seen.add(commit.id)
        commits.push(commit)
        if (atRoot && commit.id === rootSince) break
        if (from != null) {
          movedIn = { id: commit.id, from }
          break
        }
      }
      if (movedIn == null || !(await hasCommit(`${movedIn.id}^`))) break
      before = movedIn.id
      relative = movedIn.from
    }
    // An absent notes ref lists nothing.
    const noted = new Set(
      (await run(['notes', NOTES_REF, 'list']))
        .split(/\r?\n/)
        .map((line) => line.split(' ')[1])
        .filter((id): id is string => !!id),
    )
    return Promise.all(
      commits.map(async ({ id, date, name, email, message, relativePath }, index) => ({
        id,
        date,
        author: { name, email },
        comment:
          noted.has(id) ?
            (await run(['notes', NOTES_REF, 'show', id])).replace(/\r?\n$/, '')
          : withoutMoveTrailer(message),
        isLatest: index === 0,
        relativePath,
      })),
    )
  }

  /** The text of `relativePath` (relative to the project) at version `id`. */
  async fileAt(projectPath: string, id: string, relativePath: string): Promise<string> {
    assertVersionId(id)
    const file = relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
    if (file.startsWith('/') || /^[a-zA-Z]:/.test(file) || file.split('/').includes('..'))
      throw new Error(`${relativePath} is not inside the project`)
    const repoRoot = await findRepoRoot(projectPath)
    if (repoRoot == null) throw new Error(`${projectPath} is not in a git repository`)
    return exclusive(repoRoot, async () => {
      const current = await repoRelative(repoRoot, projectPath)
      // An id not in the log (which `fileAt` has always accepted) reads at the current path.
      const version = (await this.logIn(repoRoot, projectPath)).find((entry) => entry.id === id)
      const relative = version?.relativePath ?? current
      const target = relative === '.' ? file : `${relative}/${file}`
      if (!(await objectExists(repoRoot, `${id}:${target}`)))
        throw new Error(`${relativePath} does not exist in version ${id}`)
      return runGit(repoRoot, ['show', `${id}:${target}`], { queueKey: repoRoot })
    })
  }

  /** Set the comment shown for version `id`, as a git note (the commit itself is not rewritten). */
  async setComment(projectPath: string, id: string, comment: string): Promise<void> {
    assertVersionId(id)
    const repoRoot = await findRepoRoot(projectPath)
    if (repoRoot == null) throw new Error(`${projectPath} is not in a git repository`)
    await exclusive(repoRoot, async () => {
      await this.assertEnabledIn(repoRoot)
      await this.assertProjectVersionIn(repoRoot, projectPath, id)
      try {
        if (comment.trim() === '') {
          // The notes ref is a commit, so removing a note needs the identity just as adding one.
          await runGit(
            repoRoot,
            [
              ...(await identityArgs(repoRoot)),
              ...AUTOMATIC,
              'notes',
              NOTES_REF,
              'remove',
              '--ignore-missing',
              '--end-of-options',
              id,
            ],
            { queueKey: repoRoot },
          )
          return
        }
        await runGit(
          repoRoot,
          [
            ...(await identityArgs(repoRoot)),
            ...AUTOMATIC,
            'notes',
            NOTES_REF,
            'add',
            '-f',
            '-m',
            comment,
            '--end-of-options',
            id,
          ],
          { queueKey: repoRoot },
        )
      } catch (error) {
        throw lockMessage(error) != null ? new Error(lockMessage(error)!) : error
      }
    })
  }

  /** Fails unless `id` is a version of the project (see {@link assertVersionId}). */
  private async assertProjectVersionIn(
    repoRoot: string,
    projectPath: string,
    id: string,
  ): Promise<LoggedVersion> {
    assertVersionId(id)
    const entry = (await this.logIn(repoRoot, projectPath)).find((e) => e.id === id)
    if (entry == null) throw new Error(`${id} is not a version of this project`)
    return entry
  }

  /**
   * Restore the project to version `id`. The caller must ensure the project is closed: this does
   * not know whether the engine has it open. The state before the restore is saved as a version
   * first (if it had changes), so nothing is lost. A restore that would overwrite a file that save
   * cannot keep (one git ignores) is refused, and changes nothing. The project's `.enso` folder is
   * never touched. Returns the id of the new version.
   */
  async restore(projectPath: string, id: string): Promise<{ readonly id: string }> {
    assertVersionId(id)
    const repoRoot = await findRepoRoot(projectPath)
    if (repoRoot == null) throw new Error(`${projectPath} is not in a git repository`)
    return exclusive(repoRoot, async () => {
      await this.assertEnabledIn(repoRoot)
      const version = await this.assertProjectVersionIn(repoRoot, projectPath, id)
      const relative = await repoRelative(repoRoot, projectPath)
      const run = (
        args: readonly string[],
        options?: { readonly input?: string; readonly encoding?: 'latin1' },
      ) => runGit(repoRoot, args, { queueKey: repoRoot, ...options })
      const moved = version.relativePath !== relative
      // Every precondition is checked before anything in the work tree or index changes.
      const waiting =
        (await blockedReason(repoRoot)) ??
        (await conflictReason(repoRoot)) ??
        stagedReason(repoRoot, (await stagedState(repoRoot, relative)).held)
      if (waiting != null) throw new FilesWaitError(waiting)
      if (moved && (relative === '.' || version.relativePath === '.'))
        throw new Error('A version from another path cannot be restored at the repository root.')
      const source = version.relativePath === '.' ? `${id}^{tree}` : `${id}:${version.relativePath}`
      if (!(await objectExists(repoRoot, source)))
        throw new Error(`The project does not exist in version ${id}`)
      if (
        moved &&
        (await objectExists(repoRoot, `${id}:${ensoFolder(version.relativePath)}`)) &&
        (await run(['ls-files', '--cached', '--', literal(ensoFolder(relative))])).trim() !== ''
      )
        throw new Error(TRACKED_ENSO_MESSAGE)
      const check = await checkRestore(run, repoRoot, projectPath, relative, source)
      if (check.lost.length > 0 || check.changedLinks.length > 0)
        throw new Error(refusalMessage(check))
      const exposed = await exposedByRestoring(repoRoot, relative, source)
      if (exposed.files.length > 0)
        throw new Error(
          exposedFilesMessage(
            exposed.files,
            exposed.excludable ? await gitPath(repoRoot, 'info/exclude') : null,
          ),
        )
      const saved = await this.commitIn(repoRoot, [projectPath], 'Saved before restore')
      // `add` leaves some changes out without saying so (outside a sparse checkout, for one).
      // What is in a submodule is not the restore's to change.
      const left = await run([
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=dirty',
        '--',
        ...projectPathspecs(relative),
      ])
      if (left !== '') {
        const files = left
          .split('\0')
          .filter((line) => line !== '')
          .map((line) => line.slice(3))
        throw new Error(
          `This version cannot be restored. These changes could not be saved first: ${namesOf(files)}.`,
        )
      }
      // A failure from here on says what state the project is in, and where the old one is.
      const failed = (state: string, error: unknown) => {
        const reason =
          lockMessage(error) ??
          (error instanceof CommandError ? error.stderr.trim() || error.message : null) ??
          (error instanceof Error ? error.message : String(error))
        const before =
          saved.id == null ?
            'The project as it was before the restore is the latest version in the list.'
          : "Your work from before the restore is saved as the version 'Saved before restore' and can be restored from the list."
        return new Error(`Restoring failed: ${state} ${before} (${reason})`, { cause: error })
      }
      try {
        if (!moved) {
          await restoreInPlace(run, repoRoot, projectPath, relative, id, {
            removeLeftOver: true,
            keep: check.keptLinks,
          })
        } else {
          // The version is from before a move: its files were at another path. Everything at the
          // current path is tracked (the commit above), so drop it from the index, read the old
          // path's tree in under the current path, write it out, and remove what is left over.
          try {
            const before = await indexedNonGitlinks(run, relative)
            await run([
              'rm',
              '-r',
              '-q',
              '--cached',
              '--ignore-unmatch',
              '--',
              ...projectPathspecs(relative),
            ])
            await run(['read-tree', `--prefix=${relative}/`, source])
            const kept = excluded(relative, check.keptLinks)
            await run(['restore', '--worktree', '--', ...projectPathspecs(relative), ...kept])
            await removeLeftOvers(run, projectPath, relative, before)
            await matchIndexSpelling(run, repoRoot, projectPath, relative)
          } catch (error) {
            // Put the index back as the commit above left it, so no deletion stays staged.
            await run(['reset', '-q', '--', ...projectPathspecs(relative)]).catch(
              (resetError: unknown) =>
                console.error(`Failed to reset the index for ${relative}:`, resetError),
            )
            if (error instanceof CommandError && error.stderr.includes('Cannot bind'))
              throw new Error(TRACKED_ENSO_MESSAGE, { cause: error })
            throw error
          }
        }
      } catch (error) {
        // No rollback: some files may be written and others not, as git got to them.
        throw failed(
          "some of the project's files may already be those of the chosen version.",
          error,
        )
      }
      let restored: string | null
      try {
        // A tracked `.enso` read in with the version's tree must not stay staged.
        await run(['reset', '--quiet', '--', literal(ensoFolder(relative))])
        // From the index alone, which holds the version's tree: the work tree may hold files that the
        // version's `.gitignore` no longer ignores.
        restored = await commitStaged(repoRoot, projectPathspecs(relative), [
          `Restored version from ${version.date}`,
        ])
      } catch (error) {
        await run(['reset', '-q', '--', ...projectPathspecs(relative)]).catch(
          (resetError: unknown) =>
            console.error(`Failed to reset the index for ${relative}:`, resetError),
        )
        const state =
          'the files of the chosen version are in place, but could not be saved as a new version.'
        throw failed(state, error)
      }
      if (restored != null) return { id: restored }
      // Restoring the latest version changes nothing, so there is nothing new to commit.
      return { id }
    })
  }

  /**
   * Whether a change to the project at `projectPath` can be recorded in version history: git is
   * installed, the project is in a repository, the user has enabled versioning for it, and it is
   * not in the middle of a merge or the like. The check the IDE's version history makes.
   */
  async isVersioned(projectPath: string): Promise<boolean> {
    if ((await findGit()) == null) return false
    const repoRoot = await findRepoRoot(projectPath).catch(() => null)
    if (repoRoot == null) return false
    return exclusive(repoRoot, async () => {
      if (!(await this.consent.isEnabled(repoRoot))) return false
      return ((await blockedReason(repoRoot)) ?? (await conflictReason(repoRoot))) == null
    })
  }

  /**
   * Of `paths` (inside the project at `projectPath`), those git ignores in its repository. A
   * tracked file is never ignored. Empty when there is no git or no repository.
   */
  async ignoredPaths(projectPath: string, paths: readonly string[]): Promise<readonly string[]> {
    if (paths.length === 0 || (await findGit()) == null) return []
    const repoRoot = await findRepoRoot(projectPath).catch(() => null)
    if (repoRoot == null) return []
    return exclusive(repoRoot, () => this.ignoredPathsIn(repoRoot, paths))
  }

  /** {@link ignoredPaths} without the lock. */
  private async ignoredPathsIn(repoRoot: string, paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) return []
    const relatives = await Promise.all(paths.map((p) => repoRelative(repoRoot, p)))
    const output = await runGit(repoRoot, ['check-ignore', '-z', '--stdin'], {
      queueKey: repoRoot,
      input: relatives.map((relative) => `${relative}\0`).join(''),
    }).catch((error: unknown) => {
      // Exit code 1: none of them is ignored.
      if (error instanceof CommandError && error.code === 1) return ''
      throw error
    })
    const ignored = new Set(output.split('\0').filter((line) => line !== ''))
    return paths.filter((_, index) => ignored.has(relatives[index]!))
  }

  /**
   * Replace the project's files as a new version, under the repository's lock:
   *
   * 1. `options.beforeSave` runs first; whatever it throws is thrown as it is, with nothing done.
   *    Then, if git ignores any of `options.protect` (the files `replace` would overwrite, which
   *    are in no version then), a {@link VersionSaveError} is thrown, with nothing done either.
   * 2. The project's uncommitted changes are saved as their own version, `messages.before`. When
   *    that fails, or leaves anything unsaved, or the project has no version at all afterwards, a
   *    {@link VersionSaveError} is thrown. The work tree is unchanged then, although a version may
   *    have been saved (when only the check after it failed).
   * 3. `replace` is given the absolute paths of the project's files in that version (every file but
   *    its `.enso` folder and what git ignores), under `projectPath` as given (whatever git's
   *    spelling of the repository's path), and changes the work tree.
   * 4. The result is saved as `messages.after`, together with those of `options.alsoCommit` that
   *    the repository tracks (an untracked one, or one outside the repository, is left out).
   *
   * When step 3 or 4 fails, the project is put back as the version from step 2 (as `restore` does,
   * plus a `clean` of what `replace` added: of `options.writes` when given, else of everything
   * untracked in the project; ignored files are never cleaned), and the error says that version
   * holds the user's work. This method itself never touches what git ignores, nor the `.enso`
   * folder; what `replace` writes is its caller's responsibility.
   */
  async replaceAsVersion(
    projectPath: string,
    replace: (files: readonly string[]) => Promise<void>,
    messages: { readonly before: string; readonly after: string },
    options: {
      readonly beforeSave?: (() => Promise<void>) | undefined
      readonly protect?: readonly string[] | undefined
      readonly writes?: readonly string[] | undefined
      readonly alsoCommit?: readonly string[] | undefined
    } = {},
  ): Promise<{ readonly before: string; readonly after: string | null }> {
    const saveFailed = (error: unknown) =>
      error instanceof VersionSaveError ? error : (
        new VersionSaveError(
          lockMessage(error) ??
            (error instanceof CommandError ? error.stderr.trim() || error.message : null) ??
            (error instanceof Error ? error.message : String(error)),
          { cause: error },
        )
      )
    if ((await findGit()) == null) throw new VersionSaveError('git is not installed.')
    const repoRoot = await findRepoRoot(projectPath).catch(() => null)
    if (repoRoot == null) throw new VersionSaveError(`${projectPath} is not in a git repository.`)
    return exclusive(repoRoot, async () => {
      const run = (args: readonly string[]) => runGit(repoRoot, args, { queueKey: repoRoot })
      await options.beforeSave?.()
      let relative: string
      let before: string
      let files: string[]
      try {
        await this.assertEnabledIn(repoRoot)
        relative = await repoRelative(repoRoot, projectPath)
        const ignored = await this.ignoredPathsIn(repoRoot, options.protect ?? [])
        if (ignored.length > 0) {
          const names = ignored.map((p) => path.relative(projectPath, p).split(path.sep).join('/'))
          throw new VersionSaveError(
            `git ignores changed files the update would replace: ${names.join(', ')}`,
          )
        }
        await this.commitIn(repoRoot, [projectPath], messages.before)
        const unsaved = await run([
          'status',
          '--porcelain=v1',
          '--untracked-files=all',
          '--',
          ...projectPathspecs(relative),
        ])
        if (unsaved.trim() !== '') throw new Error('Not every change could be saved as a version.')
        before = (await run(['rev-parse', '--verify', 'HEAD'])).trim()
        files = (await run(['ls-files', '-z', '--cached', '--', ...projectPathspecs(relative)]))
          .split('\0')
          .filter((file) => file !== '')
        if (files.length === 0) throw new Error('The project has no saved version.')
      } catch (error) {
        throw saveFailed(error)
      }
      /** A repository-relative path of the project's, under `projectPath` as given. */
      const underProject = (file: string) =>
        path.join(
          projectPath,
          ...(relative === '.' ? file : file.slice(relative.length + 1)).split('/'),
        )
      try {
        await replace(files.map(underProject))
        const tracked: string[] = []
        for (const extra of options.alsoCommit ?? []) {
          const extraRelative = await repoRelative(repoRoot, extra)
          // A sample that is its own repository: the manifest beside it is outside.
          if (
            extraRelative === '..' ||
            extraRelative.startsWith('../') ||
            path.isAbsolute(extraRelative)
          )
            continue
          if ((await run(['ls-files', '--cached', '--', literal(extraRelative)])).trim() !== '')
            tracked.push(extra)
        }
        const after = await this.commitIn(repoRoot, [projectPath, ...tracked], messages.after)
        return { before, after: after.id }
      } catch (error) {
        try {
          await restoreInPlace(run, repoRoot, projectPath, relative, before, {
            removeLeftOver: false,
          })
          // Only what `replace` may have written, when known: an untracked file the user saved
          // meanwhile stays.
          const cleaned =
            options.writes != null ?
              (await Promise.all(options.writes.map((p) => repoRelative(repoRoot, p)))).map(literal)
            : projectPathspecs(relative)
          if (cleaned.length > 0) await run(['clean', '-f', '-d', '-q', '--', ...cleaned])
        } catch (restoreError) {
          console.error(`Failed to put ${projectPath} back as version ${before}:`, restoreError)
        }
        const reason =
          lockMessage(error) ??
          (error instanceof CommandError ? error.stderr.trim() || error.message : null) ??
          (error instanceof Error ? error.message : String(error))
        throw new Error(
          `The change failed; your work was saved as the version '${messages.before}' and can be ` +
            `restored from the list. (${reason})`,
          { cause: error },
        )
      }
    })
  }

  /**
   * Write the project as it was at version `id` into the new directory `targetPath`, which must
   * not exist (its parent is created if needed). The repository's index and work tree are not
   * touched. The copy has no `.enso` folder; the caller gives it a new project id and name.
   */
  async exportAt(projectPath: string, id: string, targetPath: string): Promise<void> {
    assertVersionId(id)
    const repoRoot = await findRepoRoot(projectPath)
    if (repoRoot == null) throw new Error(`${projectPath} is not in a git repository`)
    await exclusive(repoRoot, async () => {
      const version = await this.assertProjectVersionIn(repoRoot, projectPath, id)
      const relative = version.relativePath
      const tree = relative === '.' ? `${id}^{tree}` : `${id}:${relative}`
      if (!(await objectExists(repoRoot, tree)))
        throw new Error(`The project does not exist in version ${id}`)
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
      try {
        // Not recursive: creating it is what claims it, so an existing directory is never used.
        await fs.mkdir(targetPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          throw new Error(`${targetPath} already exists`, { cause: error })
        throw error
      }
      let tmpDir: string | undefined
      try {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'enso-export-'))
        const env = { GIT_INDEX_FILE: path.join(tmpDir, 'index') }
        await runGit(repoRoot, ['read-tree', tree], { queueKey: repoRoot, env })
        await runGit(
          repoRoot,
          [`--work-tree=${targetPath}`, 'checkout-index', '--all', '--force'],
          { queueKey: repoRoot, env },
        )
      } catch (error) {
        // This call created `targetPath`, so removing it removes nothing else.
        await fs.rm(targetPath, { recursive: true, force: true })
        throw error
      } finally {
        if (tmpDir != null)
          await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    })
  }
}

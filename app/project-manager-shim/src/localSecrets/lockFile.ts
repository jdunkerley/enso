/**
 * @file The lock file of the secrets file, `<file>.lock`, shared with the engine's Java
 * `SecretsLockFile`, which follows the same protocol.
 */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import { errorCode } from '../localMetadata/jsonFile.js'

const STALE_LOCK_MILLIS = 30_000
const LOCK_RETRY_MILLIS = 50
const LOCK_TIMEOUT_MILLIS = 10_000
/** The file a waiter creates exclusively before it may remove a stale lock. */
const TAKEOVER_SUFFIX = '.takeover'

/* Note [The Secrets Lock]
 * =======================
 * A writer holds `<file>.lock`, created exclusively, with a token of this acquisition in it. A lock
 * older than 30 s is stale and may be removed by a waiter. Seeing that and removing it are two
 * steps: two waiters could both see one stale lock, the first remove it and take its own, and the
 * second then remove that fresh one, leaving both to write. So only the waiter that has created
 * `<file>.lock.takeover` may remove a stale lock, and it looks at the lock again while holding it.
 *
 * A takeover file left by a crash is removed once it is 30 s old. That check and removal are not one
 * step either, but getting it wrong needs a crash inside the few file operations the takeover file
 * covers, and then two waiters arriving together.
 *
 * A release removes the lock only while it holds its own token: a writer stalled for over 30 s has
 * been taken over, and the lock there is the next writer's. */

/** Remove a file, logging rather than throwing on failure. */
export async function removeQuietly(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true })
  } catch (error) {
    console.warn(`Could not remove ${filePath}:`, error)
  }
}

/** Create `file` exclusively with `content`; `false` when it already exists. */
async function createExclusively(file: string, content: string): Promise<boolean> {
  let handle: fs.FileHandle
  try {
    handle = await fs.open(file, 'wx')
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false
    throw error
  }
  try {
    await handle.writeFile(content)
  } catch (error) {
    await handle.close()
    await removeQuietly(file)
    throw error
  }
  await handle.close()
  return true
}

/** How long ago `file` was written, in milliseconds, or `undefined` when there is none. */
async function ageOf(file: string): Promise<number | undefined> {
  try {
    return Date.now() - (await fs.stat(file)).mtimeMs
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Remove the lock if it is stale (Note [The Secrets Lock]). Returns whether it is worth trying to
 * take the lock again at once.
 */
async function removeStaleLock(lockPath: string): Promise<boolean> {
  const age = await ageOf(lockPath)
  if (age === undefined) return true
  if (age <= STALE_LOCK_MILLIS) return false
  const takeover = lockPath + TAKEOVER_SUFFIX
  if (!(await createExclusively(takeover, ''))) {
    // Another waiter is at it, or one that crashed left the file behind.
    if (((await ageOf(takeover)) ?? 0) > STALE_LOCK_MILLIS) await removeQuietly(takeover)
    return false
  }
  try {
    // Looked at again: the lock seen may have been taken over already, and this one be new.
    const current = await ageOf(lockPath)
    if (current !== undefined && current > STALE_LOCK_MILLIS) {
      await fs.rm(lockPath, { force: true })
    }
  } finally {
    await removeQuietly(takeover)
  }
  return true
}

/** Remove the lock at `lockPath` if it still holds `token`. */
async function release(lockPath: string, token: string): Promise<void> {
  try {
    if ((await fs.readFile(lockPath, 'utf8')) !== token) return
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') console.warn(`Could not read ${lockPath}:`, error)
    return
  }
  await removeQuietly(lockPath)
}

/**
 * Run `action` holding the lock file at `lockPath`, waiting up to 10 s for another holder. The
 * caller keeps the writers of this process apart itself; the file is against other processes.
 */
export async function withLockFile<T>(lockPath: string, action: () => Promise<T>): Promise<T> {
  const token = `${process.pid} ${crypto.randomUUID()}`
  const deadline = Date.now() + LOCK_TIMEOUT_MILLIS
  while (!(await createExclusively(lockPath, token))) {
    if (await removeStaleLock(lockPath)) continue
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${lockPath}`)
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MILLIS))
  }
  try {
    return await action()
  } finally {
    await release(lockPath, token)
  }
}

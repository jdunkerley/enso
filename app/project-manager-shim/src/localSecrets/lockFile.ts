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
/** What Windows answers to reading or removing a file another program holds, mostly briefly. */
const REFUSED_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
/** With the delay growing by 20 ms each time, just over a second in all. */
const ATTEMPTS = 11

/** The tokens of the locks this process could not remove, by lock path. */
const abandoned = new Map<string, string>()

/* Note [The Secrets Lock]
 * =======================
 * A writer holds `<file>.lock`, created exclusively, with a token of this acquisition in it. A lock
 * older than 30 s is stale and may be removed by a waiter. Seeing that and removing it are two
 * steps: two waiters could both see one stale lock, the first remove it and take its own, and the
 * second then remove that fresh one, leaving both to write. So only the waiter that has created
 * `<file>.lock.takeover` (with a token of its own) may remove a stale lock, and it looks at the
 * lock again while holding it.
 *
 * Nothing is removed on the strength of an earlier look: before every attempt, a refused one being
 * tried again, the file must still hold the same token (and a lock taken over still be dead). A
 * release removes only its writer's own lock: a writer stalled for over 30 s has been taken over,
 * and the lock there is the next writer's. For the same reason a writer checks that the lock still
 * holds its token just before it replaces or deletes the secrets file, and fails if it does not. A
 * lock of this process's that could not be removed is remembered by its token, so that its next
 * write removes it (by the same takeover steps) rather than waiting for it to go stale.
 *
 * What is left, none of it closed by a file of this kind:
 * - A check and the removal or rename after it are two calls. A writer that stalls for over 30 s
 *   between the two is not noticed; nor, in the same gap, is a lock or takeover file replaced.
 * - The age of a lock comes from the wall clock. A clock set forward makes a held lock look stale;
 *   its writer then fails at the check, unless the takeover falls in the gap above.
 * - A version of either store from before this protocol ignores `<file>.lock.takeover`, and neither
 *   keeps a token nor checks before it writes, so beside one the old races remain. */

/** Run `attempt`, and again while another program's hold on a file refuses it. */
async function retryRefused<T>(attempt: () => Promise<T>): Promise<T> {
  for (let count = 1; ; count += 1) {
    try {
      return await attempt()
    } catch (error) {
      if (!REFUSED_CODES.has(errorCode(error) ?? '') || count >= ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, 20 * count))
    }
  }
}

/** What `file` holds, or `undefined` when there is none. */
async function contentOf(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

/** Remove `file` if `isStill` says it may be, asking again before every attempt. */
function removeIf(file: string, isStill: () => Promise<boolean>): Promise<void> {
  return retryRefused(async () => {
    if (await isStill()) await fs.rm(file, { force: true })
  })
}

/** Remove a file, logging rather than throwing on failure. */
export async function removeQuietly(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true })
  } catch (error) {
    console.warn(`Could not remove ${filePath}:`, error)
  }
}

/** A token for one acquisition of a lock or takeover file. */
const newToken = () => `${process.pid} ${crypto.randomUUID()}`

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

/**
 * {@link createExclusively}, but `false` too for a refused create, unless this is the `last`
 * attempt: Windows refuses a file whose deletion, by another writer's release, is still pending.
 */
async function tryCreate(file: string, content: string, last = false): Promise<boolean> {
  try {
    return await createExclusively(file, content)
  } catch (error) {
    if (last || !REFUSED_CODES.has(errorCode(error) ?? '')) throw error
    return false
  }
}

/** How long ago `file` was written, in milliseconds, or `undefined` when there is none. */
async function ageOf(file: string): Promise<number | undefined> {
  try {
    return Date.now() - (await retryRefused(() => fs.stat(file))).mtimeMs
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

/** Whether the lock, `age` milliseconds old, is one that nobody holds. */
async function isDeadLock(lockPath: string, age: number): Promise<boolean> {
  if (age > STALE_LOCK_MILLIS) return true
  const token = abandoned.get(lockPath)
  return token !== undefined && (await contentOf(lockPath)) === token
}

/** Remove a takeover file a crash left behind, if it is still the one and still old. */
async function removeCrashedTakeover(takeover: string): Promise<void> {
  try {
    const seen = await contentOf(takeover)
    await removeIf(takeover, async () => {
      const age = await ageOf(takeover)
      return age !== undefined && age > STALE_LOCK_MILLIS && (await contentOf(takeover)) === seen
    })
  } catch (error) {
    console.warn(`Could not remove ${takeover}:`, error)
  }
}

/**
 * Remove the lock if nobody holds it (Note [The Secrets Lock]). Returns whether it is worth trying
 * to take the lock again at once.
 */
async function removeDeadLock(lockPath: string): Promise<boolean> {
  const age = await ageOf(lockPath)
  if (age === undefined) return true
  if (!(await retryRefused(() => isDeadLock(lockPath, age)))) return false
  const takeover = lockPath + TAKEOVER_SUFFIX
  const token = newToken()
  if (!(await tryCreate(takeover, token))) {
    // Another waiter is at it, or one that crashed left the file behind.
    await removeCrashedTakeover(takeover)
    return false
  }
  try {
    // Looked at again: the lock seen may have been taken over already, and this one be new.
    const seen = await retryRefused(() => contentOf(lockPath))
    await removeIf(lockPath, async () => {
      const current = await ageOf(lockPath)
      return (
        current !== undefined &&
        (await isDeadLock(lockPath, current)) &&
        (await contentOf(lockPath)) === seen
      )
    })
  } finally {
    await removeIf(takeover, async () => (await contentOf(takeover)) === token).catch((error) =>
      console.warn(`Could not remove ${takeover}:`, error),
    )
  }
  return true
}

/** Remove the lock at `lockPath` if it still holds `token`. */
async function release(lockPath: string, token: string): Promise<void> {
  try {
    await removeIf(lockPath, async () => (await contentOf(lockPath)) === token)
  } catch (error) {
    // Not thrown: the write has happened. See Note [The Secrets Lock].
    abandoned.set(lockPath, token)
    console.warn(`Could not remove ${lockPath}:`, error)
  }
}

/**
 * Run `action` holding the lock file at `lockPath`, waiting up to 10 s for another holder. The
 * caller keeps the writers of this process apart itself; the file is against other processes.
 * `action` must call `assertHeld` just before it replaces or deletes what the lock protects.
 */
export async function withLockFile<T>(
  lockPath: string,
  action: (assertHeld: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const token = newToken()
  const deadline = Date.now() + LOCK_TIMEOUT_MILLIS
  for (;;) {
    // Looked at before the attempt, so that there is one more after the deadline has passed.
    const last = Date.now() > deadline
    if (await tryCreate(lockPath, token, last)) break
    if (last) throw new Error(`Timed out waiting for ${lockPath}`)
    if (!(await removeDeadLock(lockPath))) {
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MILLIS))
    }
  }
  abandoned.delete(lockPath)
  const assertHeld = async () => {
    if ((await retryRefused(() => contentOf(lockPath))) !== token) {
      throw new Error(`Could not lock ${lockPath}: another writer took it over. Nothing was saved.`)
    }
  }
  try {
    return await action(assertHeld)
  } finally {
    await release(lockPath, token)
  }
}

/**
 * @file Races of the secrets store, each replayed in one fixed order: a file system call is held,
 * before or after it runs, so that the other party acts on exactly the state in between.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { allowForRealIo } from '../../__tests__/timeBudget.js'
import { readValueForTests } from '../crypto.js'
import { decodeKey, LocalSecrets } from '../index.js'

allowForRealIo()

/** A call to hold: the first one `matches` picks reports `reached` and waits for `open`. */
interface Gate {
  readonly call: 'stat' | 'rename' | 'readFile' | 'writeFile' | 'open'
  /** Whether it waits before the call runs, or after it (the caller then sees the older state). */
  readonly when: 'before' | 'after'
  readonly matches: (file: string) => boolean
  readonly reached: () => void
  readonly open: Promise<void>
}

const fake = vi.hoisted(() => ({
  gates: [] as Gate[],
  /** Whether removing this file fails, as on Windows while another program holds it. */
  cannotRemove: (_file: string): boolean => false,
  /** Whether reading this file is refused, as under a sharing violation. */
  cannotRead: (_file: string): boolean => false,
  /** Whether renaming onto this file is refused. */
  cannotRename: (_file: string): boolean => false,
  /** Whether creating this file is refused, as while another writer's deletion of it is pending. */
  cannotCreate: (_file: string): boolean => false,
  /** What happens as writing into this newly created file fails; `undefined` if it does not. */
  tokenWriteFails: (_file: string): (() => void) | undefined => undefined,
  /** Whether a look at this file finds nothing there. */
  isMissing: (_file: string): boolean => false,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  async function held(call: Gate['call'], file: unknown, run: () => Promise<unknown>) {
    const index = fake.gates.findIndex((g) => g.call === call && g.matches(String(file)))
    if (index === -1) return run()
    const [gate] = fake.gates.splice(index, 1)
    if (gate!.when === 'before') {
      gate!.reached()
      await gate!.open
      return run()
    }
    // The result is taken before the wait: what the caller saw is what was there then.
    const result = await run().then(
      (value) => () => value,
      (error: unknown) => () => {
        throw error
      },
    )
    gate!.reached()
    await gate!.open
    return result()
  }
  const refuse = (code: string, file: unknown) =>
    Promise.reject(Object.assign(new Error(`${code}: ${String(file)}`), { code }))
  return {
    ...actual,
    stat: (file: string) =>
      fake.isMissing(String(file)) ?
        refuse('ENOENT', file)
      : held('stat', file, () => actual.stat(file)),
    rename: (from: string, to: string) =>
      fake.cannotRename(String(to)) ?
        refuse('EPERM', to)
      : held('rename', to, () => actual.rename(from, to)),
    readFile: (file: string, encoding: BufferEncoding) =>
      fake.cannotRead(String(file)) ?
        refuse('EBUSY', file)
      : held('readFile', file, () => actual.readFile(file, encoding)),
    open: async (file: string, flags?: string) => {
      if (fake.cannotCreate(String(file))) return refuse('EPERM', file)
      const meanwhile = fake.tokenWriteFails(String(file))
      if (meanwhile === undefined) {
        return held('open', file, () => actual.open(file, flags))
      }
      // The file is made, and the write into it fails.
      await (await actual.open(file, flags)).close()
      const writeFile = () => {
        meanwhile()
        return refuse('ENOSPC', file)
      }
      return { writeFile, close: () => Promise.resolve() }
    },
    writeFile: (file: string, data: string, options?: Parameters<typeof actual.writeFile>[2]) =>
      held('writeFile', file, () => actual.writeFile(file, data, options)),
    rm: (file: string, options?: Parameters<typeof actual.rm>[1]) =>
      fake.cannotRemove(String(file)) ? refuse('EPERM', file) : actual.rm(file, options),
  }
})

/** Hold the next `call` on a path `matches` accepts, `when` it has run or before. */
function hold(when: Gate['when'], call: Gate['call'], matches: (file: string) => boolean) {
  let reached!: () => void
  let release!: () => void
  const atGate = new Promise<void>((resolve) => (reached = resolve))
  const open = new Promise<void>((resolve) => (release = resolve))
  fake.gates.push({ call, when, matches, reached, open })
  return { atGate, release }
}

const KEY = decodeKey('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')

let root: string
let file: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-secrets-race-'))
  file = path.join(root, 'secrets.json')
})

afterEach(async () => {
  fake.gates.length = 0
  fake.cannotRemove = () => false
  fake.cannotRead = () => false
  fake.cannotRename = () => false
  fake.isMissing = () => false
  fake.cannotCreate = () => false
  fake.tokenWriteFails = () => undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const storeFor = (key: Buffer) => new LocalSecrets({ filePath: file, getKey: () => key })

/** The store as another process has it: its own copy of the module, so its own in-process queue. */
async function otherProcessStore(key: Buffer): Promise<LocalSecrets> {
  vi.resetModules()
  const other = await import('../index.js')
  return new other.LocalSecrets({ filePath: file, getKey: () => key })
}

const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis))

describe('a stale lock with two waiters', () => {
  /* The interleaving: B sees the stale lock; A sees it too, removes it, takes its own lock and
   * starts writing; only then does B act on what it saw. B must not remove A's lock. */
  test('a waiter acting late does not remove the lock the other one just took', async () => {
    const lock = `${file}.lock`
    await fs.writeFile(lock, '')
    const old = new Date(Date.now() - 60_000)
    await fs.utimes(lock, old, old)
    const first = await otherProcessStore(KEY)
    const second = await otherProcessStore(KEY)

    const bSeesTheStaleLock = hold('after', 'stat', (f) => f === lock)
    const b = second.create('b', 'value-b')
    await bSeesTheStaleLock.atGate
    const aIsWriting = hold('before', 'rename', (f) => f === file)
    const a = first.create('a', 'value-a')
    await aIsWriting.atGate

    bSeesTheStaleLock.release()
    // Long enough for B to have written, had it got the lock while A holds it.
    await Promise.race([b.catch(() => undefined), sleep(500)])
    aIsWriting.release()
    await Promise.all([a, b])

    expect((await storeFor(KEY).list()).map((s) => s.name)).toEqual(['a', 'b'])
    expect(await fs.readdir(root)).toEqual(['secrets.json'])
  })
})

describe('a lock that could not be removed', () => {
  test('the next write of this process takes it over at once', async () => {
    const lock = `${file}.lock`
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.cannotRemove = (f) => f === lock
    await storeFor(KEY).create('a', 'value-a')
    expect(warn).toHaveBeenCalled()
    expect(await fs.readdir(root)).toContain('secrets.json.lock')

    fake.cannotRemove = () => false
    // Far less than the 30 s the lock takes to go stale, or the 10 s a writer waits.
    await storeFor(KEY).create('b', 'value-b')
    expect(await fs.readdir(root)).toEqual(['secrets.json'])
  })

  test('a removal that fails only for a moment leaves no lock behind', async () => {
    const lock = `${file}.lock`
    let failures = 3
    fake.cannotRemove = (f) => f === lock && failures-- > 0
    await storeFor(KEY).create('a', 'value-a')
    expect(await fs.readdir(root)).toEqual(['secrets.json'])
  })

  // The store's own retries take over 4 s of real time, close to the default limit.
  test(
    'a lock that stays unremovable fails the next write with that reason',
    { timeout: 30_000 },
    async () => {
      const lock = `${file}.lock`
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      fake.cannotRemove = (f) => f === lock
      await storeFor(KEY).create('a', 'value-a')
      await expect(storeFor(KEY).create('b', 'value-b')).rejects.toThrow('EPERM')
      expect((await storeFor(KEY).list()).map((s) => s.name)).toEqual(['a'])
    },
  )
})

describe('a status read while the key is rotated', () => {
  const NEW_KEY = Buffer.alloc(32, 7)

  /** A store whose key the rotation switches, as Electron main's does. */
  async function rotating() {
    let current = KEY
    const store = new LocalSecrets({ filePath: file, getKey: () => current })
    await store.create('a', 'value-a')
    const rotate = () =>
      store.rotate(KEY, NEW_KEY, () => {
        current = NEW_KEY
      })
    return { store, rotate }
  }

  /* The interleaving: the rotated file is in place, and the key is not switched yet. */
  test('after the file is replaced and before the key is, it is still ready', async () => {
    const { store, rotate } = await rotating()
    const replaced = hold('after', 'rename', (f) => f === file)
    const rotation = rotate()
    await replaced.atGate
    const status = store.status()
    await sleep(50)
    replaced.release()
    await rotation
    expect(await status).toMatchObject({ state: 'ready' })
  })

  /* The interleaving: the file is read before the rotation, and the key after it. */
  test('with the file read before the rotation and the key after it, it is ready', async () => {
    const { store, rotate } = await rotating()
    const read = hold('after', 'readFile', (f) => f === file)
    const status = store.status()
    await read.atGate
    await rotate()
    read.release()
    expect(await status).toMatchObject({ state: 'ready' })
  })

  test('a key that does not fit the file is still wrong', async () => {
    await storeFor(KEY).create('a', 'value-a')
    expect(await storeFor(NEW_KEY).status()).toEqual({ state: 'wrong' })
    await expect(readValueForTests(storeFor(NEW_KEY), 'a')).rejects.toThrow('different key')
  })

  test('a value read in either window decrypts', async () => {
    const { store, rotate } = await rotating()
    const replaced = hold('after', 'rename', (f) => f === file)
    const rotation = rotate()
    await replaced.atGate
    const value = readValueForTests(store, 'a')
    await sleep(50)
    replaced.release()
    await rotation
    expect(await value).toBe('value-a')
  })
})

/** Make `file` look as if it was left a minute ago. */
async function age(file: string) {
  const old = new Date(Date.now() - 60_000)
  await fs.utimes(file, old, old)
}

/** A predicate that is true once, for `target`, running `meanwhile` as it is. */
function once(target: string, meanwhile: () => void) {
  let done = false
  return (f: string) => {
    if (f !== target || done) return false
    done = true
    meanwhile()
    return true
  }
}

/* Between two attempts of a refused removal, time passes: the file may be somebody else's by the
 * second one. */
describe('a removal that is refused once', () => {
  test('in a release, does not remove the lock another writer has taken since', async () => {
    const lock = `${file}.lock`
    fake.cannotRemove = once(lock, () => writeFileSync(lock, 'the next writer'))
    await storeFor(KEY).create('a', 'value-a')
    expect(await fs.readFile(lock, 'utf8')).toBe('the next writer')
  })

  test('in a takeover, does not remove the lock another writer has taken since', async () => {
    const lock = `${file}.lock`
    await fs.writeFile(lock, 'the stalled writer')
    await age(lock)
    let atItsRelease: string | undefined
    let released!: Promise<void>
    fake.cannotRemove = once(lock, () => {
      writeFileSync(lock, 'the next writer')
      released = sleep(300).then(() => {
        atItsRelease = existsSync(lock) ? readFileSync(lock, 'utf8') : 'removed'
        rmSync(lock, { force: true })
      })
    })
    await storeFor(KEY).create('a', 'value-a')
    await released
    expect(atItsRelease).toBe('the next writer')
  })

  test('of the takeover file, does not remove one another waiter has made since', async () => {
    const lock = `${file}.lock`
    const takeover = `${lock}.takeover`
    await fs.writeFile(lock, 'the stalled writer')
    await age(lock)
    fake.cannotRemove = once(takeover, () => writeFileSync(takeover, 'another waiter'))
    await storeFor(KEY).create('a', 'value-a')
    expect(await fs.readFile(takeover, 'utf8')).toBe('another waiter')
  })
})

test('a release whose reads of the lock are refused for a moment still removes it', async () => {
  const lock = `${file}.lock`
  let refusals = 3
  // Only once the secrets file is in place, so that it is the release that is refused.
  fake.cannotRead = (f) => f === lock && existsSync(file) && refusals-- > 0
  await storeFor(KEY).create('a', 'value-a')
  expect(await fs.readdir(root)).toEqual(['secrets.json'])
})

/* The interleaving: A takes the lock and reads the file, then stalls for over 30 s; B takes the
 * lock over and writes; A goes on. A must not replace B's file with what it made from the old. */
describe('a writer taken over before it committed', () => {
  test('writes nothing, and says so', async () => {
    await storeFor(KEY).create('first', 'value')
    const first = await otherProcessStore(KEY)
    const second = await otherProcessStore(KEY)
    const aStalls = hold('before', 'writeFile', (f) => f.endsWith('.tmp'))
    const a = first.create('a', 'value-a')
    a.catch(() => undefined)
    await aStalls.atGate
    await age(`${file}.lock`)
    await second.create('b', 'value-b')
    aStalls.release()
    await expect(a).rejects.toThrow('Could not lock')
    expect((await storeFor(KEY).list()).map((s) => s.name)).toEqual(['b', 'first'])
    expect(await fs.readdir(root)).toEqual(['secrets.json'])
  })

  test('nor on a later attempt of a rename that was refused', async () => {
    const lock = `${file}.lock`
    await storeFor(KEY).create('first', 'value')
    const before = await fs.readFile(file, 'utf8')
    fake.cannotRename = once(file, () => writeFileSync(lock, 'the next writer'))
    await expect(storeFor(KEY).create('a', 'value-a')).rejects.toThrow('Could not lock')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect((await fs.readdir(root)).sort()).toEqual(['secrets.json', 'secrets.json.lock'])
  })
})

test('a lock that looks gone on every look still times out', async () => {
  await fs.writeFile(`${file}.lock`, 'someone else')
  fake.isMissing = (f) => f === `${file}.lock`
  // Only the clock is faked: the wait compares Date.now() with its 10 s deadline.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const pending = storeFor(KEY).create('a', 'value-a')
  pending.catch(() => undefined)
  await sleep(100)
  vi.setSystemTime(Date.now() + 11_000)
  await expect(pending).rejects.toThrow('Timed out waiting for')
})

/* Windows answers EPERM, not EEXIST, to creating a file whose deletion is still pending. */
describe('a create that is refused for a moment', () => {
  test.each(['lock', 'lock.takeover'])('of the %s file is waited out', async (suffix) => {
    const target = `${file}.${suffix}`
    await fs.writeFile(`${file}.lock`, 'the stalled writer')
    await age(`${file}.lock`)
    let refusals = 2
    fake.cannotCreate = (f) => f === target && refusals-- > 0
    await storeFor(KEY).create('a', 'value-a')
    expect(await fs.readdir(root)).toEqual(['secrets.json'])
  })
})

/* The interleaving: A creates the file and stalls while writing its token; B takes it over; A's
 * write then fails. Without a whole token there is no saying whose the file is. */
describe('a token that could not be written', () => {
  test.each(['lock', 'lock.takeover'])('leaves the %s file, which may be another', async (name) => {
    const target = `${file}.${name}`
    await fs.writeFile(`${file}.lock`, 'the stalled writer')
    await age(`${file}.lock`)
    if (name === 'lock') rmSync(target)
    let failed = false
    fake.tokenWriteFails = (f) => {
      if (f !== target || failed) return undefined
      failed = true
      // B's file, where A's was.
      return () => {
        rmSync(target)
        writeFileSync(target, 'the next writer')
      }
    }
    await expect(storeFor(KEY).create('a', 'value-a')).rejects.toThrow('ENOSPC')
    expect(await fs.readFile(target, 'utf8')).toBe('the next writer')
  })
})

describe('a create refused for good', () => {
  test.each(['lock', 'lock.takeover'])('of the %s file fails soon, with why', async (name) => {
    const target = `${file}.${name}`
    if (name === 'lock.takeover') {
      await fs.writeFile(`${file}.lock`, 'the stalled writer')
      await age(`${file}.lock`)
    }
    let attempts = 0
    fake.cannotCreate = (f) => f === target && ++attempts > 0
    const started = Date.now()
    await expect(storeFor(KEY).create('a', 'value-a')).rejects.toThrow('EPERM')
    expect(Date.now() - started).toBeLessThan(4_000)
    // Not in a spin: about one every 50 ms.
    expect(attempts).toBeLessThan(30)
  })
})

describe('the ten seconds a write waits', () => {
  /* The interleaving: the lock is freed only after the wait is over. */
  test('a lock that comes free after them is not taken', async () => {
    const lock = `${file}.lock`
    await fs.writeFile(lock, 'someone else')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const trying = hold('before', 'open', (f) => f === lock)
    const pending = storeFor(KEY).create('a', 'value-a')
    pending.catch(() => undefined)
    await trying.atGate
    rmSync(lock)
    vi.setSystemTime(Date.now() + 11_000)
    trying.release()
    await expect(pending).rejects.toThrow('Timed out waiting for')
    expect(await fs.readdir(root)).toEqual([])
  })

  test('end the retries made within them', async () => {
    const lock = `${file}.lock`
    await fs.writeFile(lock, 'the stalled writer')
    await age(lock)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    let attempts = 0
    fake.cannotRemove = (f) => {
      if (f !== lock) return false
      attempts += 1
      // Each attempt takes 4 s: the third ends after the ten.
      vi.setSystemTime(Date.now() + 4_000)
      return true
    }
    await expect(storeFor(KEY).create('a', 'value-a')).rejects.toThrow('EPERM')
    expect(attempts).toBe(3)
  })
})

test('temporary files a killed writer left are removed by a write, and by Reset', async () => {
  const left = `${file}.0f8fad5b-d9cb-469f-a165-70867728950e.tmp`
  // What versions before this one named it.
  const shared = `${file}.tmp`
  const fresh = `${file}.7c9e6679-7425-40de-944b-e07fc1f90ae7.tmp`
  const another = `${file}.backup.tmp`
  for (const written of [left, shared, fresh, another]) await fs.writeFile(written, '')
  for (const old of [left, shared, another]) await age(old)
  const names = (...files: string[]) => files.map((f) => path.basename(f)).sort()

  await storeFor(KEY).create('a', 'value-a')
  expect((await fs.readdir(root)).sort()).toEqual(names(file, fresh, another))

  await storeFor(KEY).reset()
  expect(await fs.readdir(root)).toEqual(names(another))
})

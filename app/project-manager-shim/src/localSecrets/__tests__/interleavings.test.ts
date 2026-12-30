/**
 * @file Races of the secrets store, each replayed in one fixed order: a file system call is held,
 * before or after it runs, so that the other party acts on exactly the state in between.
 */
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readValueForTests } from '../crypto.js'
import { decodeKey, LocalSecrets } from '../index.js'

/** A call to hold: the first one `matches` picks reports `reached` and waits for `open`. */
interface Gate {
  readonly call: 'stat' | 'rename' | 'readFile'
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
  return {
    ...actual,
    stat: (file: string) => held('stat', file, () => actual.stat(file)),
    rename: (from: string, to: string) => held('rename', to, () => actual.rename(from, to)),
    readFile: (file: string, encoding: BufferEncoding) =>
      held('readFile', file, () => actual.readFile(file, encoding)),
    rm: (file: string, options?: Parameters<typeof actual.rm>[1]) =>
      fake.cannotRemove(String(file)) ?
        Promise.reject(Object.assign(new Error(`EPERM: ${file}`), { code: 'EPERM' }))
      : actual.rm(file, options),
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

  test('a lock that stays unremovable fails the next write with that reason', async () => {
    const lock = `${file}.lock`
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.cannotRemove = (f) => f === lock
    await storeFor(KEY).create('a', 'value-a')
    await expect(storeFor(KEY).create('b', 'value-b')).rejects.toThrow('EPERM')
    expect((await storeFor(KEY).list()).map((s) => s.name)).toEqual(['a'])
  })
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

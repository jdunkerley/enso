import { readFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { allowForRealIo } from '../../__tests__/timeBudget.js'
import { readValueForTests } from '../crypto.js'
import {
  decodeKey,
  defaultSecretsFilePath,
  encodeKey,
  keyId,
  LocalSecrets,
  LocalSecretsError,
  SECRET_PATH_PREFIX,
  type KeyVariable,
  type SecretsErrorKind,
} from '../index.js'
import { withLockFile } from '../lockFile.js'

allowForRealIo()

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..')
const JAVA_FIXTURE = path.join(REPO_ROOT, 'test/fixtures/local-secrets/java-written.json')
const FIXTURE_KEY = decodeKey('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')
const OTHER_KEY = Buffer.alloc(32, 7)
const NOW = new Date('2026-10-18T14:02:11.789Z')

let root: string
let file: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-secrets-'))
  file = path.join(root, 'sub', 'secrets.json')
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function storeFor(key: Buffer | null, filePath = file, now = NOW) {
  return new LocalSecrets({ filePath, getKey: () => key, now: () => now })
}

async function readFile() {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  )
}

async function expectKind(promise: Promise<unknown>, kind: SecretsErrorKind) {
  const error = await rejection(promise)
  expect(error).toBeInstanceOf(LocalSecretsError)
  expect((error as LocalSecretsError).kind).toBe(kind)
}

describe('the Java-written fixture', () => {
  test('lists the names and reads the values', async () => {
    const store = storeFor(FIXTURE_KEY, JAVA_FIXTURE)
    expect((await store.list()).map((s) => s.name)).toEqual(['alpha', 'unicode-é'])
    expect(await readValueForTests(store, 'alpha')).toBe('first value')
    expect(await readValueForTests(store, 'unicode-é')).toBe('ünïcödé ✓')
  })

  test('another key reads as WRONG_KEY', async () => {
    await expectKind(readValueForTests(storeFor(OTHER_KEY, JAVA_FIXTURE), 'alpha'), 'WRONG_KEY')
  })
})

describe('writing', () => {
  test('create, update and delete round-trip in the documented format', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('one', 'v1')
    const created = await readFile()
    expect(created).toEqual({
      version: 1,
      keyId: keyId(FIXTURE_KEY),
      keyCreated: '2026-10-18T14:02:11Z',
      secrets: {
        one: {
          nonce: expect.stringMatching(/^[A-Za-z0-9+/]{16}$/),
          value: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/),
          created: '2026-10-18T14:02:11Z',
          updated: '2026-10-18T14:02:11Z',
        },
      },
    })
    expect(Object.keys(created)).toEqual(['version', 'keyId', 'keyCreated', 'secrets'])
    expect(Object.keys(created.secrets.one)).toEqual(['nonce', 'value', 'created', 'updated'])
    const text = await fs.readFile(file, 'utf8')
    expect(text.endsWith('}\n')).toBe(true)
    expect(text).not.toContain('\r')
    expect(text).toContain('\n  "version": 1,')
    expect(await readValueForTests(store, 'one')).toBe('v1')

    const later = storeFor(FIXTURE_KEY, file, new Date('2026-10-19T00:00:00Z'))
    await later.update('one', 'v2')
    const updated = await readFile()
    expect(updated.secrets.one.created).toBe('2026-10-18T14:02:11Z')
    expect(updated.secrets.one.updated).toBe('2026-10-19T00:00:00Z')
    expect(updated.secrets.one.nonce).not.toBe(created.secrets.one.nonce)
    expect(await readValueForTests(later, 'one')).toBe('v2')
    expect(await later.list()).toEqual([
      { name: 'one', created: '2026-10-18T14:02:11Z', updated: '2026-10-19T00:00:00Z' },
    ])

    await later.delete('one')
    expect(await later.list()).toEqual([])
    expect((await readFile()).secrets).toEqual({})
  })

  test('leaves no lock or temporary file behind', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'b')
    expect((await fs.readdir(path.dirname(file))).sort()).toEqual(['secrets.json'])
  })

  test('unknown fields survive a write', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('a', 'b')
    const json = await readFile()
    json.extra = { keep: true }
    json.secrets.a.note = 'hi'
    await fs.writeFile(file, JSON.stringify(json))
    await store.create('c', 'd')
    const after = await readFile()
    expect(after.extra).toEqual({ keep: true })
    expect(after.secrets.a.note).toBe('hi')
  })

  test('a stale lock is taken over and removed', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const lock = `${file}.lock`
    await fs.writeFile(lock, '')
    const old = new Date(Date.now() - 60_000)
    await fs.utimes(lock, old, old)
    await storeFor(FIXTURE_KEY).create('a', 'b')
    await expect(fs.access(lock)).rejects.toThrow()
    expect((await storeFor(FIXTURE_KEY).list()).map((s) => s.name)).toEqual(['a'])
  })

  test('a takeover file left by a crash does not keep a stale lock in place', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const old = new Date(Date.now() - 60_000)
    for (const left of [`${file}.lock`, `${file}.lock.takeover`]) {
      await fs.writeFile(left, '')
      await fs.utimes(left, old, old)
    }
    await storeFor(FIXTURE_KEY).create('a', 'b')
    expect(await fs.readdir(path.dirname(file))).toEqual(['secrets.json'])
  })

  test("a writer whose lock was taken over leaves the next writer's lock", async () => {
    const lock = `${file}.lock`
    await fs.mkdir(path.dirname(file), { recursive: true })
    // As after a stall of over 30 s: by the release, the lock holds another writer's token.
    await withLockFile(lock, () => fs.writeFile(lock, 'the next writer'))
    expect(await fs.readFile(lock, 'utf8')).toBe('the next writer')
  })

  test('concurrent writers lose nothing', async () => {
    const stores = [storeFor(FIXTURE_KEY), storeFor(FIXTURE_KEY)]
    await Promise.all(Array.from({ length: 10 }, (_, i) => stores[i % 2]!.create(`s${i}`, 'v')))
    expect(await stores[0]!.list()).toHaveLength(10)
  })
})

describe('errors', () => {
  test('NOT_FOUND on update and delete, with the shared message', async () => {
    const store = storeFor(FIXTURE_KEY)
    await expectKind(store.update('x', 'v'), 'NOT_FOUND')
    await expectKind(store.delete('x'), 'NOT_FOUND')
    await expect(store.delete('x')).rejects.toThrow('Cannot find secret: secret://x')
  })

  test('update and delete of a missing name leave the file byte for byte', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('a', 'v')
    const before = await fs.readFile(file, 'utf8')
    await expectKind(store.update('missing', 'w'), 'NOT_FOUND')
    await expectKind(store.delete('missing'), 'NOT_FOUND')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect(await fs.readdir(path.dirname(file))).toEqual(['secrets.json'])
  })

  test('update and delete with no file create neither its directory nor a lock', async () => {
    const store = storeFor(FIXTURE_KEY)
    await expectKind(store.update('x', 'v'), 'NOT_FOUND')
    await expectKind(store.delete('x'), 'NOT_FOUND')
    await expect(fs.access(path.dirname(file))).rejects.toThrow()
  })

  test('a write gives up waiting for a lock another process holds', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(`${file}.lock`, '')
    // Only the clock is faked: the wait loop compares Date.now() with its 10 s deadline.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      const pending = rejection(storeFor(FIXTURE_KEY).create('a', 'v'))
      await new Promise((resolve) => setTimeout(resolve, 100))
      vi.setSystemTime(Date.now() + 11_000)
      const error = await pending
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(/Timed out waiting for/)
    } finally {
      vi.useRealTimers()
    }
  })

  test('ALREADY_EXISTS', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('x', 'v')
    await expectKind(store.create('x', 'v'), 'ALREADY_EXISTS')
    await expect(store.create('x', 'v')).rejects.toThrow(
      'A secret with the name "x" already exists.',
    )
  })

  test('LOCKED without a key, on writes', async () => {
    const store = storeFor(null)
    await expectKind(store.create('x', 'v'), 'LOCKED')
    await expect(store.create('x', 'v')).rejects.toThrow(
      'Local secrets are locked: set ENSO_SECRETS_KEY or use Enso on the desktop where they were created.',
    )
  })

  test('list needs neither a key nor a lock', async () => {
    expect((await storeFor(null, JAVA_FIXTURE).list()).map((s) => s.name)).toEqual([
      'alpha',
      'unicode-é',
    ])
    expect(await storeFor(null).list()).toEqual([])
  })

  test('WRONG_KEY on a write with another key', async () => {
    await storeFor(FIXTURE_KEY).create('x', 'v')
    const other = storeFor(OTHER_KEY)
    await expectKind(other.create('y', 'v'), 'WRONG_KEY')
    await expect(other.create('y', 'v')).rejects.toThrow(
      'The local secrets file was created with a different key.',
    )
  })

  test('a file with no secrets under another key adopts the current key on a write', async () => {
    await storeFor(OTHER_KEY).create('a', 'v')
    await storeFor(OTHER_KEY).delete('a')
    const json = await readFile()
    json.futureField = 42
    json.keyCreated = '2020-01-01T00:00:00Z'
    await fs.writeFile(file, JSON.stringify(json))
    const store = storeFor(FIXTURE_KEY)
    expect(await store.status()).toEqual({ state: 'empty' })
    await store.create('b', 'v2')
    const after = await readFile()
    expect(after.keyId).toBe(keyId(FIXTURE_KEY))
    expect(after.keyCreated).toBe('2026-10-18T14:02:11Z')
    expect(after.futureField).toBe(42)
    expect(await readValueForTests(store, 'b')).toBe('v2')
    expect(await store.status()).toEqual({ state: 'ready', keyCreated: '2026-10-18T14:02:11Z' })
  })

  test('a file with secrets under another key stays WRONG_KEY and unchanged', async () => {
    await storeFor(OTHER_KEY).create('a', 'v')
    const before = await fs.readFile(file, 'utf8')
    await expectKind(storeFor(FIXTURE_KEY).delete('a'), 'WRONG_KEY')
    await expectKind(storeFor(FIXTURE_KEY).create('b', 'v'), 'WRONG_KEY')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  test('a value moved to another name is WRONG_KEY', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('a', 'v')
    const json = await readFile()
    json.secrets.b = json.secrets.a
    await fs.writeFile(file, JSON.stringify(json))
    await expectKind(readValueForTests(store, 'b'), 'WRONG_KEY')
  })

  test('NEWER_VERSION on any read', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ version: 2, secrets: {} }))
    const store = storeFor(FIXTURE_KEY)
    await expectKind(store.list(), 'NEWER_VERSION')
    await expectKind(store.status(), 'NEWER_VERSION')
    await expectKind(store.create('a', 'b'), 'NEWER_VERSION')
  })
})

test('a file that is not an object, or of a newer version, is reported with its path', async () => {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, '[]')
  await expect(storeFor(FIXTURE_KEY).list()).rejects.toThrow(
    `The local secrets file is not a JSON object: ${file}`,
  )
  await fs.writeFile(file, JSON.stringify({ version: 2, secrets: {} }))
  await expect(storeFor(FIXTURE_KEY).list()).rejects.toThrow(
    `The local secrets file was written by a newer version of Enso: ${file}`,
  )
})

test('a file with more after its object is refused, and left as it is', async () => {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const text = '{"version": 1, "secrets": {}} hunter2-made-up'
  await fs.writeFile(file, text)
  await expect(storeFor(FIXTURE_KEY).create('a', 'v')).rejects.toThrow(
    `The secrets file is not valid JSON: ${file}`,
  )
  expect(await fs.readFile(file, 'utf8')).toBe(text)
})

test('a file that is not JSON is reported without quoting it', async () => {
  await fs.mkdir(path.dirname(file), { recursive: true })
  // Made up: what a wrong `ENSO_SECRETS_FILE` might point at.
  await fs.writeFile(file, 'hunter2-made-up')
  const store = storeFor(FIXTURE_KEY)
  for (const call of [
    () => store.list(),
    () => store.status(),
    () => store.create('a', 'v'),
    () => store.update('a', 'v'),
    () => store.delete('a'),
    () => store.fileKeyId(),
    () => store.rotate(FIXTURE_KEY, OTHER_KEY),
  ]) {
    const error = (await rejection(call())) as Error
    expect(error.message).toBe(`The secrets file is not valid JSON: ${file}`)
    expect(error.cause).toBeUndefined()
  }
  expect(await fs.readFile(file, 'utf8')).toBe('hunter2-made-up')
})

describe('status', () => {
  test('empty with no file, and with no secrets', async () => {
    expect(await storeFor(FIXTURE_KEY).status()).toEqual({ state: 'empty' })
    expect(await storeFor(null).status()).toEqual({ state: 'empty' })
    await storeFor(FIXTURE_KEY).create('a', 'b')
    await storeFor(FIXTURE_KEY).delete('a')
    expect(await storeFor(FIXTURE_KEY).status()).toEqual({ state: 'empty' })
  })

  test('ready, missing and wrong', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'b')
    expect(await storeFor(FIXTURE_KEY).status()).toEqual({
      state: 'ready',
      keyCreated: '2026-10-18T14:02:11Z',
    })
    expect(await storeFor(null).status()).toEqual({ state: 'missing' })
    expect(await storeFor(OTHER_KEY).status()).toEqual({ state: 'wrong' })
  })

  test('unavailable, not missing, when the keychain could not be read', async () => {
    const unreadable = (key: Buffer | null) =>
      new LocalSecrets({ filePath: file, getKey: () => key, isKeyUnavailable: () => true })
    expect(await unreadable(null).status()).toEqual({ state: 'unavailable' })
    await storeFor(FIXTURE_KEY).create('a', 'b')
    expect(await unreadable(null).status()).toEqual({ state: 'unavailable' })
    // A key that is known is used, whatever the last keychain read did.
    expect(await unreadable(FIXTURE_KEY).status()).toMatchObject({ state: 'ready' })
  })

  test('a file without keyCreated gets one on the first status, and keeps it', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'b')
    const json = await readFile()
    delete json.keyCreated
    await fs.writeFile(file, JSON.stringify(json))
    const first = await storeFor(FIXTURE_KEY).status()
    expect(first).toEqual({ state: 'ready', keyCreated: '2026-10-18T14:02:11Z' })
    expect((await readFile()).keyCreated).toBe('2026-10-18T14:02:11Z')
    const later = storeFor(FIXTURE_KEY, file, new Date('2027-01-01T00:00:00Z'))
    expect(await later.status()).toEqual(first)
  })
})

describe('a damaged key', () => {
  const damaged = () =>
    new LocalSecrets({ filePath: file, getKey: () => null, isKeyDamaged: () => true })
  const MESSAGE =
    'The secrets key in your keychain is damaged. Your saved secrets cannot be read without it. ' +
    'Repair or restore the key, then restart Enso, or reset your secrets in Settings.'

  test('is its own state, with secrets or without', async () => {
    expect(await damaged().status()).toEqual({ state: 'damaged' })
    await storeFor(FIXTURE_KEY).create('a', 'b')
    expect(await damaged().status()).toEqual({ state: 'damaged' })
    expect((await damaged().list()).map((s) => s.name)).toEqual(['a'])
  })

  test('gives way to a keychain that cannot be read, and to a file that cannot', async () => {
    const both = new LocalSecrets({
      filePath: file,
      getKey: () => null,
      isKeyDamaged: () => true,
      isKeyUnavailable: () => true,
    })
    expect(await both.status()).toEqual({ state: 'unavailable' })
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ version: 2, secrets: {} }))
    // A newer Enso's secrets: nothing here may offer to reset them.
    await expectKind(damaged().status(), 'NEWER_VERSION')
  })

  test('refuses writes with why, and leaves the file', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'b')
    const before = await fs.readFile(file, 'utf8')
    for (const call of [
      () => damaged().create('c', 'd'),
      () => damaged().update('a', 'd'),
      () => damaged().delete('a'),
    ]) {
      await expectKind(call(), 'DAMAGED_KEY')
      await expect(call()).rejects.toThrow(MESSAGE)
    }
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })
})

describe('a key that is no use while ENSO_SECRETS_KEY is set', () => {
  const NOT_A_KEY =
    'The secrets key is taken from the ENSO_SECRETS_KEY environment variable, which is not a key. ' +
    'Correct or remove the variable and restart Enso.'
  const DOES_NOT_FIT =
    'The secrets key is taken from the ENSO_SECRETS_KEY environment variable, and it does not fit ' +
    'your saved secrets. Correct or remove the variable and restart Enso.'

  const store = (key: Buffer | null, keyVariable: KeyVariable, isKeyDamaged = false) =>
    new LocalSecrets({
      filePath: file,
      getKey: () => key,
      keyVariable: () => keyVariable,
      isKeyDamaged: () => isKeyDamaged,
    })

  test('a value that is not a key is its own state, with secrets or without', async () => {
    expect(await store(null, 'invalid').status()).toEqual({ state: 'invalidVariable' })
    await storeFor(FIXTURE_KEY).create('a', 'b')
    expect(await store(null, 'invalid').status()).toEqual({ state: 'invalidVariable' })
    await expect(store(null, 'invalid').create('c', 'd')).rejects.toThrow(NOT_A_KEY)
    await expectKind(store(null, 'invalid').create('c', 'd'), 'LOCKED')
  })

  test('a key that does not fit is its own state, and says which variable', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'b')
    const before = await fs.readFile(file, 'utf8')
    expect(await store(OTHER_KEY, 'key').status()).toEqual({ state: 'wrongVariable' })
    await expect(store(OTHER_KEY, 'key').create('c', 'd')).rejects.toThrow(DOES_NOT_FIT)
    await expectKind(store(OTHER_KEY, 'key').update('a', 'd'), 'WRONG_KEY')
    await expect(readValueForTests(store(OTHER_KEY, 'key'), 'a')).rejects.toThrow(DOES_NOT_FIT)
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  /* An empty variable leaves the key to the keychain; a key lost there may be the variable's. */
  test.each([
    ['missing', null, false],
    ['damaged', null, true],
    ['wrong', OTHER_KEY, false],
  ] as const)(
    'an empty one with a %s keychain key has words of its own',
    async (_, key, damaged) => {
      await storeFor(FIXTURE_KEY).create('a', 'b')
      expect(await store(key, 'empty', damaged).status()).toEqual({ state: 'emptyVariable' })
      await expect(store(key, 'empty', damaged).create('c', 'd')).rejects.toThrow(
        'ENSO_SECRETS_KEY is set but empty, so Enso uses the key in your keychain, and that key is ' +
          'missing, damaged or does not fit your saved secrets. To be able to reset your secrets, ' +
          'remove the empty variable and restart Enso.',
      )
    },
  )

  test('a value that is not a key is said even when the file cannot be read', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '{ not JSON')
    expect(await store(null, 'invalid').status()).toEqual({ state: 'invalidVariable' })
  })

  test('a key that works is ready, whatever the variable holds', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'b')
    for (const variable of ['key', 'empty'] as const) {
      expect(await store(FIXTURE_KEY, variable).status()).toMatchObject({ state: 'ready' })
    }
    expect(await store(FIXTURE_KEY, 'empty').status()).toMatchObject({ state: 'ready' })
  })
})

describe('reset and fileKeyId', () => {
  test('a reset looks before it deletes, under the lock, and a refusal keeps the file', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('a', 'b')
    let lockedDuringCheck: boolean | undefined
    await expect(
      store.reset(async () => {
        lockedDuringCheck = (await fs.readdir(path.dirname(file))).includes('secrets.json.lock')
        throw new Error('not now')
      }),
    ).rejects.toThrow('not now')
    expect(lockedDuringCheck).toBe(true)
    expect((await store.list()).map((s) => s.name)).toEqual(['a'])
  })

  test('fileKeyId reads the id; reset deletes the file', async () => {
    const store = storeFor(FIXTURE_KEY)
    expect(await store.fileKeyId()).toBeNull()
    await store.create('a', 'b')
    expect(await store.fileKeyId()).toBe(keyId(FIXTURE_KEY))
    await store.reset()
    await expect(fs.access(file)).rejects.toThrow()
    await store.reset()
  })
})

/** What the engine's `LocalSecretStore.decodeKey` is tested with too. */
const KEY_TEXTS: { accepted: string[]; rejected: string[] } = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'test/fixtures/local-secrets/key-texts.json'), 'utf8'),
)

describe('what counts as a key', () => {
  test.each(KEY_TEXTS.accepted)('%j is one', (text) => {
    expect(decodeKey(text)).toEqual(FIXTURE_KEY)
  })

  test.each(KEY_TEXTS.rejected)('%j is not one', (text) => {
    expect(() => decodeKey(text)).toThrow('The secrets key')
  })
})

describe('paths, keys and names', () => {
  test('defaultSecretsFilePath', () => {
    expect(defaultSecretsFilePath({ ENSO_SECRETS_FILE: '/x' }, '/home')).toBe('/x')
    expect(defaultSecretsFilePath({}, '/home')).toBe(path.join('/home', '.enso', 'secrets.json'))
  })

  test('key encoding', () => {
    expect(encodeKey(FIXTURE_KEY)).toBe('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')
    expect(keyId(FIXTURE_KEY)).toBe('630dcd2966c43366')
    expect(() => decodeKey('AAEC')).toThrow()
    expect(() => decodeKey('!!!')).toThrow()
    expect(SECRET_PATH_PREFIX).toBe('secret://')
  })

  test.each(['', 'a/b', 'connection-x', 'secret://x', 'a'.repeat(201)])(
    'the name %j is rejected with a plain Error',
    async (name) => {
      const store = storeFor(FIXTURE_KEY)
      for (const call of [
        () => store.create(name, 'v'),
        () => store.update(name, 'v'),
        () => store.delete(name),
      ]) {
        const error = await rejection(call())
        expect(error).toBeInstanceOf(Error)
        expect(error).not.toBeInstanceOf(LocalSecretsError)
      }
    },
  )

  test.each(['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty'])(
    'the name %s is stored like any other',
    async (name) => {
      const store = storeFor(FIXTURE_KEY)
      await expectKind(readValueForTests(store, name), 'NOT_FOUND')
      await expectKind(store.update(name, 'x'), 'NOT_FOUND')
      await expectKind(store.delete(name), 'NOT_FOUND')
      await store.create('plain', 'p')
      await store.create(name, 'v1')
      expect((await store.list()).map((s) => s.name)).toEqual([name, 'plain'].sort())
      expect(Object.keys((await readFile()).secrets)).toContain(name)
      expect(await readValueForTests(store, name)).toBe('v1')
      await expectKind(store.create(name, 'again'), 'ALREADY_EXISTS')
      await store.update(name, 'v2')
      expect(await readValueForTests(store, name)).toBe('v2')
      expect(await readValueForTests(store, 'plain')).toBe('p')
      expect(Object.getPrototypeOf((await readFile()).secrets)).toBe(Object.prototype)
      await store.delete(name)
      expect((await store.list()).map((s) => s.name)).toEqual(['plain'])
    },
  )

  test('a 200-character name is accepted', async () => {
    await storeFor(FIXTURE_KEY).create('a'.repeat(200), 'v')
  })
})

describe('rotate', () => {
  const LATER = new Date('2027-11-19T08:09:10.500Z')

  test('re-encrypts every value under the new key and renews keyId and keyCreated', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'first')
    await storeFor(FIXTURE_KEY).create('__proto__', 'second')
    const json = await readFile()
    json.futureField = { kept: true }
    json.secrets.a.futureEntryField = 'kept too'
    await fs.writeFile(file, JSON.stringify(json))

    await storeFor(FIXTURE_KEY, file, LATER).rotate(FIXTURE_KEY, OTHER_KEY)

    const after = await readFile()
    expect(after.keyId).toBe(keyId(OTHER_KEY))
    expect(after.keyCreated).toBe('2027-11-19T08:09:10Z')
    expect(after.futureField).toEqual({ kept: true })
    expect(after.secrets.a.futureEntryField).toBe('kept too')
    // A value's own times do not change: only the key did.
    expect(after.secrets.a.created).toBe('2026-10-18T14:02:11Z')
    expect(after.secrets.a.updated).toBe('2026-10-18T14:02:11Z')
    expect(after.secrets.a.nonce).not.toBe(json.secrets.a.nonce)
    const rotated = storeFor(OTHER_KEY)
    expect(await readValueForTests(rotated, 'a')).toBe('first')
    expect(await readValueForTests(rotated, '__proto__')).toBe('second')
    await expectKind(readValueForTests(storeFor(FIXTURE_KEY), 'a'), 'WRONG_KEY')
    expect(await rotated.status()).toEqual({ state: 'ready', keyCreated: '2027-11-19T08:09:10Z' })
  })

  test('keyCreated is added after keyId when the file had none', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'v')
    const json = await readFile()
    delete json.keyCreated
    await fs.writeFile(file, JSON.stringify(json))
    await storeFor(FIXTURE_KEY, file, LATER).rotate(FIXTURE_KEY, OTHER_KEY)
    const after = await readFile()
    expect(Object.keys(after)).toEqual(['version', 'keyId', 'keyCreated', 'secrets'])
    expect(after.keyCreated).toBe('2027-11-19T08:09:10Z')
  })

  test('the wrong old key is WRONG_KEY and leaves the file byte for byte', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'v')
    const before = await fs.readFile(file, 'utf8')
    const third = Buffer.alloc(32, 9)
    await expectKind(storeFor(OTHER_KEY).rotate(OTHER_KEY, third), 'WRONG_KEY')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect(await fs.readdir(path.dirname(file))).toEqual(['secrets.json'])
  })

  test('a value that does not decrypt is WRONG_KEY and leaves the file byte for byte', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('a', 'v')
    await store.create('b', 'w')
    const json = await readFile()
    // Under the right keyId, but encrypted for another name.
    json.secrets.b = json.secrets.a
    await fs.writeFile(file, JSON.stringify(json))
    const before = await fs.readFile(file, 'utf8')
    await expectKind(store.rotate(FIXTURE_KEY, OTHER_KEY), 'WRONG_KEY')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  test('with no file, writes an empty file under the new key', async () => {
    await storeFor(null, file, LATER).rotate(FIXTURE_KEY, OTHER_KEY)
    expect(Object.keys(await readFile())).toEqual(['version', 'keyId', 'keyCreated', 'secrets'])
    expect(await readFile()).toEqual({
      version: 1,
      keyId: keyId(OTHER_KEY),
      keyCreated: '2027-11-19T08:09:10Z',
      secrets: {},
    })
  })

  test('NEWER_VERSION is refused', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ version: 2, secrets: {} }))
    await expectKind(storeFor(FIXTURE_KEY).rotate(FIXTURE_KEY, OTHER_KEY), 'NEWER_VERSION')
  })

  test('runs under the lock, after a pending write', async () => {
    const store = storeFor(FIXTURE_KEY)
    await store.create('a', 'v')
    await Promise.all([store.create('b', 'w'), store.rotate(FIXTURE_KEY, OTHER_KEY)])
    const rotated = storeFor(OTHER_KEY)
    expect(await readValueForTests(rotated, 'b')).toBe('w')
    expect(await fs.readdir(path.dirname(file))).toEqual(['secrets.json'])
  })

  /** A store whose key the rotation switches inside the lock, as Electron main's does. */
  function switchingStore() {
    let current = FIXTURE_KEY
    const store = new LocalSecrets({ filePath: file, getKey: () => current, now: () => NOW })
    const rotate = () =>
      store.rotate(FIXTURE_KEY, OTHER_KEY, () => {
        current = OTHER_KEY
      })
    return { store, rotate }
  }

  test('a write queued behind a rotation uses the key in force when it writes', async () => {
    const { store, rotate } = switchingStore()
    await store.create('a', 'v')
    await Promise.all([rotate(), store.create('b', 'w')])
    expect((await readFile()).keyId).toBe(keyId(OTHER_KEY))
    const rotated = storeFor(OTHER_KEY)
    expect(await readValueForTests(rotated, 'a')).toBe('v')
    expect(await readValueForTests(rotated, 'b')).toBe('w')
  })

  test('an empty file rotated with a write queued behind keeps the new key', async () => {
    const { store, rotate } = switchingStore()
    await store.create('a', 'v')
    await store.delete('a')
    await Promise.all([rotate(), store.create('b', 'w')])
    // Before the fix, the write adopted the key it had read before the lock: the old one.
    expect((await readFile()).keyId).toBe(keyId(OTHER_KEY))
    expect(await readValueForTests(storeFor(OTHER_KEY), 'b')).toBe('w')
  })

  test('onReplaced is not called when the rotation fails', async () => {
    await storeFor(FIXTURE_KEY).create('a', 'v')
    let called = false
    await expectKind(
      storeFor(OTHER_KEY).rotate(OTHER_KEY, FIXTURE_KEY, () => {
        called = true
      }),
      'WRONG_KEY',
    )
    expect(called).toBe(false)
  })
})

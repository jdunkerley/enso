/** @file The master key's sources in Electron main (`src/secretsKey.ts`), against an in-memory keyring. */
import { createDecipheriv, randomBytes } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { decodeKey, encodeKey, keyId, LocalSecrets } from 'project-manager-shim/localSecrets'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  lazyKeyringEntries,
  RESET_BLOCKED_BY_CHANGED_KEY,
  RESET_BLOCKED_BY_EMPTY_VARIABLE,
  RESET_BLOCKED_BY_KEYCHAIN,
  RESET_BLOCKED_BY_VARIABLE,
  resetSecrets,
  retrySecretsKey,
  rotateSecretsKey,
  SecretsKeySource,
  type KeyringEntryLike,
} from '../../src/secretsKey'

/** An in-memory keyring keyed by account; the service is always `Enso`. */
class FakeKeyring {
  readonly items = new Map<string, string>()
  readonly accounts: string[] = []
  readonly setPassword = vi.fn((account: string, password: string) => {
    this.items.set(account, password)
  })
  getPassword: (account: string) => string | null = (account) => this.items.get(account) ?? null

  entry = async (account: string): Promise<KeyringEntryLike> => this.syncEntry(account)

  /** What `@napi-rs/keyring`'s `new Entry(...)` gives once loaded. */
  syncEntry = (account: string): KeyringEntryLike => {
    this.accounts.push(account)
    return {
      getPassword: () => this.getPassword(account),
      setPassword: (password) => this.setPassword(account, password),
      deletePassword: () => this.items.delete(account),
    }
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  )
}

function source(
  keyring: FakeKeyring,
  options: {
    env?: { ENSO_SECRETS_KEY?: string }
    fileHasSecrets?: boolean
    fileKeyId?: string | null
  } = {},
) {
  return new SecretsKeySource({
    env: options.env ?? {},
    entry: keyring.entry,
    fileKeyId: async () => options.fileKeyId ?? null,
    fileHasSecrets: async () => options.fileHasSecrets ?? false,
  })
}

describe('SecretsKeySource', () => {
  test('ENSO_SECRETS_KEY wins and the keyring is never touched', async () => {
    const key = randomBytes(32)
    const keySource = new SecretsKeySource({
      env: { ENSO_SECRETS_KEY: encodeKey(key) },
      entry: () => Promise.reject(new Error('The keyring must not be used.')),
      fileKeyId: async () => null,
      fileHasSecrets: async () => true,
    })
    expect(keySource.fromEnvironment).toBe(true)
    await keySource.initialise()
    expect(keySource.current()).toEqual(key)
  })

  test('creates a 32-byte key when there is no item and no file', async () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring)
    expect(keySource.fromEnvironment).toBe(false)
    await keySource.initialise()
    const stored = keyring.items.get('secrets-key')
    expect(stored).toBeDefined()
    expect(decodeKey(stored!)).toHaveLength(32)
    expect(keySource.current()).toEqual(decodeKey(stored!))
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
  })

  test('creates nothing when a file with secrets exists but no key does', async () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring, { fileHasSecrets: true, fileKeyId: '0123456789abcdef' })
    await keySource.initialise()
    expect(keyring.items.size).toBe(0)
    expect(keySource.current()).toBeNull()
    expect(keySource.exportKey()).toBeNull()
  })

  test('reuses an existing item', async () => {
    const keyring = new FakeKeyring()
    const key = randomBytes(32)
    keyring.items.set('secrets-key', encodeKey(key))
    const keySource = source(keyring, { fileHasSecrets: true })
    await keySource.initialise()
    expect(keySource.current()).toEqual(key)
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(key))
  })

  test('current() never creates a key', () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring)
    expect(keySource.current()).toBeNull()
    expect(keyring.items.size).toBe(0)
  })

  test('exportKey() round-trips through decodeKey', async () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring)
    await keySource.initialise()
    const exported = keySource.exportKey()
    expect(exported).not.toBeNull()
    expect(exported).not.toContain('=')
    expect(decodeKey(exported!)).toEqual(keySource.current())
  })

  test('forget() deletes the item, and initialise() then creates a new key', async () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring)
    await keySource.initialise()
    const first = keySource.current()
    await keySource.forget()
    expect(keyring.items.has('secrets-key')).toBe(false)
    expect(keySource.current()).toBeNull()
    await keySource.initialise()
    expect(keySource.current()).not.toBeNull()
    expect(keySource.current()).not.toEqual(first)
  })

  test('forget() leaves an environment key alone', async () => {
    const key = randomBytes(32)
    const keySource = new SecretsKeySource({
      env: { ENSO_SECRETS_KEY: encodeKey(key) },
      entry: () => Promise.reject(new Error('The keyring must not be used.')),
      fileKeyId: async () => null,
      fileHasSecrets: async () => false,
    })
    await keySource.forget()
    expect(keySource.current()).toEqual(key)
  })

  test('a keychain that throws on read is never written to', async () => {
    const keyring = new FakeKeyring()
    keyring.getPassword = () => {
      throw new Error('The keychain is locked.')
    }
    const keySource = source(keyring)
    await expect(keySource.initialise()).rejects.toThrow('The keychain is locked.')
    expect(keyring.setPassword).not.toHaveBeenCalled()
    expect(keySource.current()).toBeNull()
  })

  test('a keychain that could not be read is unavailable, and forget() refuses', async () => {
    const keyring = new FakeKeyring()
    keyring.items.set('secrets-key', encodeKey(randomBytes(32)))
    const realGetPassword = keyring.getPassword
    keyring.getPassword = () => {
      throw new Error('The keychain is locked.')
    }
    const keySource = source(keyring, { fileHasSecrets: true })
    expect(keySource.keychainUnavailable).toBe(false)
    await expect(keySource.initialise()).rejects.toThrow('The keychain is locked.')
    expect(keySource.keychainUnavailable).toBe(true)
    expect(() => keySource.assertKeychainReadable()).toThrow(RESET_BLOCKED_BY_KEYCHAIN)
    await expect(keySource.forget()).rejects.toThrow(RESET_BLOCKED_BY_KEYCHAIN)
    // The item nobody could read is still there.
    expect(keyring.items.has('secrets-key')).toBe(true)
    // Once the keychain can be read again, so can the key, and the state clears.
    keyring.getPassword = realGetPassword
    await keySource.initialise()
    expect(keySource.keychainUnavailable).toBe(false)
    expect(keySource.current()).not.toBeNull()
    expect(() => keySource.assertKeychainReadable()).not.toThrow()
  })

  test('a keychain that reads but has no key is not unavailable', async () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring, { fileHasSecrets: true })
    await keySource.initialise()
    expect(keySource.current()).toBeNull()
    expect(keySource.keychainUnavailable).toBe(false)
    expect(() => keySource.assertKeychainReadable()).not.toThrow()
  })

  test.each([
    ['not base64url', 'hunter2 is not a key!'],
    ['the wrong length', encodeKey(randomBytes(16))],
    ['blank', '   '],
  ])('a stored item that is %s is damaged, left as it is and never logged', async (_, stored) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const keyring = new FakeKeyring()
    keyring.items.set('secrets-key', stored)
    for (const fileHasSecrets of [true, false]) {
      const keySource = source(keyring, { fileHasSecrets })
      await keySource.initialise()
      expect(keySource.keyDamaged).toBe(true)
      expect(keySource.keychainUnavailable).toBe(false)
      expect(keySource.current()).toBeNull()
      expect(keySource.exportKey()).toBeNull()
    }
    expect(keyring.setPassword).not.toHaveBeenCalled()
    expect(keyring.items.get('secrets-key')).toBe(stored)
    expect(logged).toHaveBeenCalled()
    if (stored.trim() !== '') expect(String(logged.mock.calls)).not.toContain(stored)
    logged.mockRestore()
  })

  const locked = () => {
    throw new Error('The keychain is locked.')
  }

  /* Whatever goes wrong short of reading an item that is not a key is "unreadable": the secrets
   * may be fine, so nothing must offer to delete them. */
  test.each([
    ['cannot be read: locked, ambiguous or not text', (k: FakeKeyring) => (k.getPassword = locked)],
    ['refuses a write', (k: FakeKeyring) => k.setPassword.mockImplementation(locked)],
  ])('a keychain that %s is unavailable, not damaged', async (_, breakIt) => {
    const keyring = new FakeKeyring()
    breakIt(keyring)
    const keySource = source(keyring)
    await rejection(keySource.initialise())
    expect(keySource.keychainUnavailable).toBe(true)
    expect(keySource.keyDamaged).toBe(false)
  })

  test('a keychain module that fails to load is unavailable, not damaged', async () => {
    const keySource = new SecretsKeySource({
      env: {},
      entry: lazyKeyringEntries(() => Promise.reject(new Error('Cannot find module'))),
      fileKeyId: async () => null,
      fileHasSecrets: async () => true,
    })
    await rejection(keySource.initialise())
    expect(keySource.keychainUnavailable).toBe(true)
    expect(keySource.keyDamaged).toBe(false)
  })

  test('a damaged item is found by Try again, and forgotten once it is repaired', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const keyring = new FakeKeyring()
    const realGetPassword = keyring.getPassword
    keyring.items.set('secrets-key', 'damaged')
    keyring.getPassword = locked
    const keySource = source(keyring, { fileHasSecrets: true })
    await rejection(keySource.initialise())
    keyring.getPassword = realGetPassword
    await retrySecretsKey({ keySource })
    expect(keySource.keyDamaged).toBe(true)
    expect(keySource.keychainUnavailable).toBe(false)
    keyring.items.set('secrets-key', encodeKey(randomBytes(32)))
    await keySource.initialise()
    expect(keySource.keyDamaged).toBe(false)
    expect(keySource.current()).not.toBeNull()
    vi.restoreAllMocks()
  })
})

describe('retrySecretsKey', () => {
  /** A source whose first read of the keychain fails, and whose keychain then works. */
  async function unreadable() {
    const keyring = new FakeKeyring()
    const realGetPassword = keyring.getPassword
    keyring.getPassword = () => {
      throw new Error('The keychain is locked.')
    }
    const keySource = source(keyring, { fileHasSecrets: true })
    await rejection(keySource.initialise())
    return { keyring, keySource, unlock: () => (keyring.getPassword = realGetPassword) }
  }

  test('reads the key once the keychain can be read, and refreshes the spare engine', async () => {
    const { keyring, keySource, unlock } = await unreadable()
    const key = randomBytes(32)
    keyring.items.set('secrets-key', encodeKey(key))
    unlock()
    const afterKeyChange = vi.fn(async () => {})
    await retrySecretsKey({ keySource, afterKeyChange })
    expect(keySource.keychainUnavailable).toBe(false)
    expect(keySource.current()).toEqual(key)
    expect(keyring.setPassword).not.toHaveBeenCalled()
    expect(afterKeyChange).toHaveBeenCalledOnce()
  })

  test('a keychain still unreadable is only logged, and nothing is written', async () => {
    const { keyring, keySource } = await unreadable()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const afterKeyChange = vi.fn(async () => {})
    await retrySecretsKey({ keySource, afterKeyChange })
    expect(keySource.keychainUnavailable).toBe(true)
    expect(keyring.setPassword).not.toHaveBeenCalled()
    expect(afterKeyChange).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  test('does nothing while the keychain can be read', async () => {
    const keyring = new FakeKeyring()
    const keySource = source(keyring)
    await keySource.initialise()
    const reads = keyring.accounts.length
    await retrySecretsKey({ keySource })
    expect(keyring.accounts.length).toBe(reads)
  })
})

describe('lazyKeyringEntries', () => {
  test('loads the native module on the first entry, once', async () => {
    const keyring = new FakeKeyring()
    const load = vi.fn(async () => keyring.syncEntry)
    const entries = lazyKeyringEntries(load)
    expect(load).not.toHaveBeenCalled()
    const keySource = new SecretsKeySource({
      env: {},
      entry: entries,
      fileKeyId: async () => null,
      fileHasSecrets: async () => false,
    })
    expect(load).not.toHaveBeenCalled()
    await keySource.initialise()
    await keySource.forget()
    expect(load).toHaveBeenCalledTimes(1)
    // `initialise` also looks for a pending rotation, and `forget` deletes both items.
    expect(keyring.accounts).toEqual([
      'secrets-key',
      'secrets-key-next',
      'secrets-key',
      'secrets-key-next',
    ])
  })

  test('is never loaded when ENSO_SECRETS_KEY is set', async () => {
    const load = vi.fn(() => Promise.reject(new Error('must not load')))
    const keySource = new SecretsKeySource({
      env: { ENSO_SECRETS_KEY: encodeKey(randomBytes(32)) },
      entry: lazyKeyringEntries(load),
      fileKeyId: async () => null,
      fileHasSecrets: async () => false,
    })
    await keySource.initialise()
    await keySource.forget()
    expect(load).not.toHaveBeenCalled()
  })

  test('a failed load is not remembered, so that Try again loads it anew', async () => {
    const keyring = new FakeKeyring()
    const load = vi
      .fn<() => Promise<(account: string) => KeyringEntryLike>>()
      .mockRejectedValueOnce(new Error('Cannot find module keyring.win32-x64-msvc.node'))
      .mockResolvedValue(keyring.syncEntry)
    const keySource = new SecretsKeySource({
      env: {},
      entry: lazyKeyringEntries(load),
      fileKeyId: async () => null,
      fileHasSecrets: async () => false,
    })
    await rejection(keySource.initialise())
    expect(keySource.keychainUnavailable).toBe(true)
    await retrySecretsKey({ keySource })
    expect(keySource.keychainUnavailable).toBe(false)
    expect(keySource.current()).not.toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
  })

  test('a module that fails to load leaves no key', async () => {
    const load = vi.fn(() =>
      Promise.reject(new Error('Cannot find module keyring.win32-x64-msvc.node')),
    )
    const keySource = new SecretsKeySource({
      env: {},
      entry: lazyKeyringEntries(load),
      fileKeyId: async () => null,
      fileHasSecrets: async () => false,
    })
    await expect(keySource.initialise()).rejects.toThrow('Cannot find module')
    expect(keySource.current()).toBeNull()
    expect(keySource.exportKey()).toBeNull()
    expect(keySource.keychainUnavailable).toBe(true)
  })
})

describe('rotation', () => {
  let root: string
  let file: string
  let keyring: FakeKeyring
  let keySource: SecretsKeySource
  let store: LocalSecrets

  /** A key source over the shared keyring and file, as a fresh start of the app makes. */
  function newSource(): SecretsKeySource {
    return new SecretsKeySource({
      env: {},
      entry: keyring.entry,
      fileKeyId: () => store.fileKeyId(),
      fileHasSecrets: async () => (await store.list()).length > 0,
    })
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'secrets-rotation-'))
    file = path.join(root, 'secrets.json')
    keyring = new FakeKeyring()
    store = new LocalSecrets({
      filePath: file,
      getKey: () => keySource.current(),
      isKeyUnavailable: () => keySource.keychainUnavailable,
      isKeyDamaged: () => keySource.keyDamaged,
    })
    keySource = newSource()
    await keySource.initialise()
    await store.create('a', 'first')
    await store.create('b', 'second')
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  /** Decrypt a value straight from the file, independently of the store. */
  async function readWith(key: Buffer, name: string): Promise<string> {
    const json = JSON.parse(await fs.readFile(file, 'utf8'))
    const entry = json.secrets[name]
    const body = Buffer.from(entry.value, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.nonce, 'base64'))
    decipher.setAAD(Buffer.from(name, 'utf8'))
    decipher.setAuthTag(body.subarray(body.length - 16))
    return Buffer.concat([
      decipher.update(body.subarray(0, body.length - 16)),
      decipher.final(),
    ]).toString('utf8')
  }

  async function expectReadable(key: Buffer) {
    expect(await store.fileKeyId()).toBe(keyId(key))
    expect(await readWith(key, 'a')).toBe('first')
    expect(await readWith(key, 'b')).toBe('second')
  }

  /** A fresh start of the app, over the same keyring and file. */
  async function restart(): Promise<SecretsKeySource> {
    keySource = newSource()
    await keySource.initialise()
    return keySource
  }

  /** A start with a keychain key the file was not written with, which Reset is offered for. */
  async function withAnotherKey() {
    keyring.items.set('secrets-key', encodeKey(randomBytes(32)))
    await restart()
  }

  test('a full rotation leaves one keychain item and a readable file', async () => {
    const oldKey = keySource.current()!
    await keySource.rotate(store)
    const newKey = keySource.current()!
    expect(newKey).not.toEqual(oldKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(decodeKey(keyring.items.get('secrets-key')!)).toEqual(newKey)
    await expectReadable(newKey)
    await expect(readWith(oldKey, 'a')).rejects.toThrow()
    // The pending item is written before the file, and the main item after it.
    expect(keyring.setPassword.mock.calls.map(([account]) => account)).toEqual([
      'secrets-key',
      'secrets-key-next',
      'secrets-key',
    ])
    expect((await store.status()).state).toBe('ready')
    // A restart finds nothing to recover.
    expect((await restart()).current()).toEqual(newKey)
  })

  test('crash after step 2: start-up deletes the pending item and keeps the old key', async () => {
    const oldKey = keySource.current()!
    keyring.items.set('secrets-key-next', encodeKey(randomBytes(32)))
    const restarted = await restart()
    expect(restarted.current()).toEqual(oldKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(oldKey))
    await expectReadable(oldKey)
  })

  test('crash after step 3: start-up promotes the pending item, and values read', async () => {
    const oldKey = keySource.current()!
    const newKey = randomBytes(32)
    keyring.items.set('secrets-key-next', encodeKey(newKey))
    await store.rotate(oldKey, newKey)
    const restarted = await restart()
    expect(restarted.current()).toEqual(newKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(newKey))
    await expectReadable(newKey)
    expect((await store.status()).state).toBe('ready')
  })

  test('an unreadable pending item is deleted, and never replaces the key', async () => {
    const oldKey = keySource.current()!
    keyring.items.set('secrets-key-next', 'not a key!')
    expect((await restart()).current()).toEqual(oldKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
  })

  test('a keychain that throws on reading the pending item is never written to', async () => {
    keyring.items.set('secrets-key-next', encodeKey(randomBytes(32)))
    keyring.setPassword.mockClear()
    keyring.getPassword = () => {
      throw new Error('The keychain is locked.')
    }
    await expect(newSource().initialise()).rejects.toThrow('The keychain is locked.')
    expect(keyring.setPassword).not.toHaveBeenCalled()
    expect(keyring.items.has('secrets-key-next')).toBe(true)
  })

  test('a failed re-encryption deletes the pending item and keeps the old key', async () => {
    const oldKey = keySource.current()!
    // Put the file under another key, so that the store refuses with WRONG_KEY.
    await store.reset()
    const other = new LocalSecrets({ filePath: file, getKey: () => Buffer.alloc(32, 7) })
    await other.create('c', 'v')
    const before = await fs.readFile(file, 'utf8')
    await expect(keySource.rotate(store)).rejects.toThrow(
      'The local secrets file was created with a different key.',
    )
    expect(keySource.current()).toEqual(oldKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(oldKey))
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  test('a padded or whitespace-wrapped stored key does not stop a rotation', async () => {
    const oldKey = (await restart()).current()!
    keyring.items.set('secrets-key', `  ${encodeKey(oldKey)}==` + String.fromCharCode(10))
    const restarted = await restart()
    expect(restarted.current()).toEqual(oldKey)
    await restarted.rotate(store)
    const newKey = restarted.current()!
    expect(newKey).not.toEqual(oldKey)
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(newKey))
    await expectReadable(newKey)
  })

  test('with ENSO_SECRETS_KEY, rotate throws and touches nothing', async () => {
    const envSource = new SecretsKeySource({
      env: { ENSO_SECRETS_KEY: encodeKey(randomBytes(32)) },
      entry: () => Promise.reject(new Error('The keyring must not be used.')),
      fileKeyId: async () => null,
      fileHasSecrets: async () => true,
    })
    const before = await fs.readFile(file, 'utf8')
    await expect(envSource.rotate(store)).rejects.toThrow('The key is set by ENSO_SECRETS_KEY.')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  test('with no key, rotate throws and touches nothing', async () => {
    const empty = new FakeKeyring()
    const locked = new SecretsKeySource({
      env: {},
      entry: empty.entry,
      fileKeyId: () => store.fileKeyId(),
      fileHasSecrets: async () => true,
    })
    await locked.initialise()
    const before = await fs.readFile(file, 'utf8')
    await expect(locked.rotate(store)).rejects.toThrow('There is no secrets key to rotate.')
    expect(empty.items.size).toBe(0)
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  test('crash after setting secrets-key, before deleting -next: one item remains', async () => {
    const oldKey = keySource.current()!
    const newKey = randomBytes(32)
    await store.rotate(oldKey, newKey)
    keyring.items.set('secrets-key', encodeKey(newKey))
    keyring.items.set('secrets-key-next', encodeKey(newKey))
    const restarted = await restart()
    expect(restarted.current()).toEqual(newKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    await expectReadable(newKey)
  })

  test('a store that fails after replacing the file still completes the rotation', async () => {
    const oldKey = keySource.current()!
    // As when removing the lock or `.tmp` fails (EPERM from an indexer) after the rename.
    const failingAfterRename: Pick<LocalSecrets, 'rotate' | 'fileKeyId'> = {
      rotate: async (from, to, onReplaced) => {
        await store.rotate(from, to, onReplaced)
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      },
      fileKeyId: () => store.fileKeyId(),
    }
    await keySource.rotate(failingAfterRename)
    const newKey = keySource.current()!
    expect(newKey).not.toEqual(oldKey)
    await expectReadable(newKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect((await restart()).current()).toEqual(newKey)
    await expectReadable(newKey)
  })

  test('a store failure with the file unknown keeps -next for start-up', async () => {
    const failing: Pick<LocalSecrets, 'rotate' | 'fileKeyId'> = {
      rotate: async (from, to) => {
        // The file was replaced, but the store did not get as far as reporting it.
        await store.rotate(from, to)
        throw new Error('EBUSY')
      },
      fileKeyId: () => Promise.reject(new Error('EBUSY')),
    }
    await expect(keySource.rotate(failing)).rejects.toThrow('EBUSY')
    expect(keyring.items.has('secrets-key-next')).toBe(true)
    // A restart reaches a key that opens the file.
    const restarted = await restart()
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    await expectReadable(restarted.current()!)
  })

  test('a keychain that does not keep -next aborts before the file changes', async () => {
    const oldKey = keySource.current()!
    keyring.setPassword.mockImplementation((account, password) => {
      if (account !== 'secrets-key-next') keyring.items.set(account, password)
    })
    const before = await fs.readFile(file, 'utf8')
    await expect(keySource.rotate(store)).rejects.toThrow('The keychain did not keep')
    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect(keySource.current()).toEqual(oldKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
  })

  test('a keychain that does not keep secrets-key leaves -next for start-up', async () => {
    keyring.setPassword.mockImplementation((account, password) => {
      if (account !== 'secrets-key') keyring.items.set(account, password)
    })
    await expect(keySource.rotate(store)).rejects.toThrow('The keychain did not keep')
    const newKey = keySource.current()!
    await expectReadable(newKey)
    expect(keyring.items.get('secrets-key-next')).toBe(encodeKey(newKey))
    keyring.setPassword.mockImplementation((account, password) => {
      keyring.items.set(account, password)
    })
    expect((await restart()).current()).toEqual(newKey)
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    await expectReadable(newKey)
  })

  test('two rotations at once run one after the other and end consistent', async () => {
    const options = { keySource, store, hasRunningProjects: async () => false }
    const results = await Promise.allSettled([rotateSecretsKey(options), rotateSecretsKey(options)])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    const key = keySource.current()!
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(key))
    await expectReadable(key)
  })

  test('a reset and a rotation at once do not interleave', async () => {
    await withAnotherKey()
    const options = { keySource, store, hasRunningProjects: async () => false }
    const results = await Promise.allSettled([resetSecrets(options), rotateSecretsKey(options)])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    const key = keySource.current()!
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(key))
    expect(await store.fileKeyId()).toBe(keyId(key))
  })

  /** A store that fails before replacing the file, as a WRONG_KEY or a full disk would. */
  const failingBeforeRename = (): Pick<LocalSecrets, 'rotate' | 'fileKeyId'> => ({
    rotate: () => Promise.reject(new Error('ENOSPC: no space left on device')),
    fileKeyId: () => store.fileKeyId(),
  })

  /** After a fresh start, exactly `secrets-key` opens the file. */
  async function expectOnlySecretsKeyOpensFile() {
    keyring.setPassword.mockImplementation((account, password) => {
      keyring.items.set(account, password)
    })
    keyring.getPassword = (account) => keyring.items.get(account) ?? null
    const restarted = await restart()
    expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    expect(restarted.current()).toEqual(decodeKey(keyring.items.get('secrets-key')!))
    await expectReadable(restarted.current()!)
  }

  test('a failed secrets-key read-back refuses a second rotation while it persists', async () => {
    keyring.setPassword.mockImplementation((account, password) => {
      if (account !== 'secrets-key') keyring.items.set(account, password)
    })
    await expect(keySource.rotate(store)).rejects.toThrow('The keychain did not keep')
    const pending = keyring.items.get('secrets-key-next')!
    await expect(keySource.rotate(failingBeforeRename())).rejects.toThrow('cannot be rotated now')
    // The item holding the file's key is untouched.
    expect(keyring.items.get('secrets-key-next')).toBe(pending)
    await expectReadable(decodeKey(pending))
    await expectOnlySecretsKeyOpensFile()
  })

  test('a failed secrets-key read-back is finished by the next rotation', async () => {
    keyring.setPassword.mockImplementation((account, password) => {
      if (account !== 'secrets-key') keyring.items.set(account, password)
    })
    await expect(keySource.rotate(store)).rejects.toThrow('The keychain did not keep')
    const firstKey = keySource.current()!
    // The keychain works again; the second rotation's store fails before the rename.
    keyring.setPassword.mockImplementation((account, password) => {
      keyring.items.set(account, password)
    })
    await expect(keySource.rotate(failingBeforeRename())).rejects.toThrow('ENOSPC')
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(firstKey))
    expect(keyring.items.has('secrets-key-next')).toBe(false)
    expect(keySource.current()).toEqual(firstKey)
    await expectOnlySecretsKeyOpensFile()
  })

  test('after an unreadable keyId, a rotation is refused, then finishes the first', async () => {
    let fileReadable = false
    const fileKeyId = () =>
      fileReadable ? store.fileKeyId() : Promise.reject(new Error('EBUSY: file key'))
    // The same unreadable file, as both the key source and the store see it.
    keySource = new SecretsKeySource({
      env: {},
      entry: keyring.entry,
      fileKeyId,
      fileHasSecrets: async () => true,
    })
    fileReadable = true
    await keySource.initialise()
    fileReadable = false
    const flaky: Pick<LocalSecrets, 'rotate' | 'fileKeyId'> = {
      rotate: async (from, to, onReplaced) => {
        await store.rotate(from, to, onReplaced)
        throw new Error('EBUSY')
      },
      fileKeyId,
    }
    await expect(keySource.rotate(flaky)).rejects.toThrow('EBUSY')
    const firstKey = keySource.current()!
    expect(keyring.items.get('secrets-key-next')).toBe(encodeKey(firstKey))
    // Still unreadable: refused, and the pending item is kept.
    await expect(keySource.rotate(flaky)).rejects.toThrow('EBUSY: file key')
    expect(keyring.items.get('secrets-key-next')).toBe(encodeKey(firstKey))
    // Readable again, but this rotation's store fails before the rename.
    fileReadable = true
    await expect(
      keySource.rotate({
        rotate: () => Promise.reject(new Error('ENOSPC')),
        fileKeyId: () => store.fileKeyId(),
      }),
    ).rejects.toThrow('ENOSPC')
    expect(keyring.items.get('secrets-key')).toBe(encodeKey(firstKey))
    await expectOnlySecretsKeyOpensFile()
  })

  test('start-up that cannot promote -next still uses its key, and keeps it', async () => {
    const oldKey = keySource.current()!
    const newKey = randomBytes(32)
    await store.rotate(oldKey, newKey)
    keyring.items.set('secrets-key-next', encodeKey(newKey))
    keyring.setPassword.mockImplementation(() => {})
    const restarted = await restart()
    expect(restarted.current()).toEqual(newKey)
    expect(keyring.items.get('secrets-key-next')).toBe(encodeKey(newKey))
    await expectOnlySecretsKeyOpensFile()
  })

  test('forget() also deletes a pending item', async () => {
    keyring.items.set('secrets-key-next', encodeKey(randomBytes(32)))
    await keySource.forget()
    expect(keyring.items.size).toBe(0)
  })

  test('resetSecrets refuses while the keychain could not be read, and changes nothing', async () => {
    const before = await fs.readFile(file, 'utf8')
    const item = keyring.items.get('secrets-key')
    const realGetPassword = keyring.getPassword
    keyring.getPassword = () => {
      throw new Error('The keychain is locked.')
    }
    keySource = newSource()
    await expect(keySource.initialise()).rejects.toThrow('The keychain is locked.')
    await expect(
      resetSecrets({ keySource, store, hasRunningProjects: async () => false }),
    ).rejects.toThrow(RESET_BLOCKED_BY_KEYCHAIN)
    keyring.getPassword = realGetPassword
    expect(keyring.items.get('secrets-key')).toBe(item)
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  describe('reset of a lost key', () => {
    let original: string
    let before: string

    const reset = () => resetSecrets({ keySource, store, hasRunningProjects: async () => false })

    /** A start with `item` where the key was (`null`: no item). */
    async function lose(item: string | null) {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      original = keyring.items.get('secrets-key')!
      before = await fs.readFile(file, 'utf8')
      if (item == null) keyring.items.delete('secrets-key')
      else keyring.items.set('secrets-key', item)
      await restart()
    }

    async function expectNothingDeleted() {
      expect(await fs.readFile(file, 'utf8')).toBe(before)
      expect(keySource.keyDamaged).toBe(false)
    }

    test.each([
      ['damaged', 'damaged'],
      ['missing', null],
    ])('a %s key: the file and item go, and a new key is made', async (_, item) => {
      await lose(item)
      await reset()
      await expect(fs.access(file)).rejects.toThrow()
      expect(keySource.keyDamaged).toBe(false)
      expect(keyring.items.get('secrets-key')).toBe(encodeKey(keySource.current()!))
      expect(keyring.items.get('secrets-key')).not.toBe(original)
    })

    test.each([
      ['damaged', 'damaged'],
      ['missing', null],
    ])('a %s key that has been restored is refused, and taken up', async (_, item) => {
      await lose(item)
      keyring.items.set('secrets-key', original)
      await expect(reset()).rejects.toThrow(RESET_BLOCKED_BY_CHANGED_KEY)
      await expectNothingDeleted()
      expect(encodeKey(keySource.current()!)).toBe(original)
      expect(keyring.items.get('secrets-key')).toBe(original)
    })

    test('a damaged key replaced by another one is refused too, to be asked again', async () => {
      await lose('damaged')
      const another = encodeKey(randomBytes(32))
      keyring.items.set('secrets-key', another)
      await expect(reset()).rejects.toThrow(RESET_BLOCKED_BY_CHANGED_KEY)
      await expectNothingDeleted()
      expect(keyring.items.get('secrets-key')).toBe(another)
    })

    test('a wrong key that has been put right is refused', async () => {
      await lose(encodeKey(randomBytes(32)))
      keyring.items.set('secrets-key', original)
      await expect(reset()).rejects.toThrow(RESET_BLOCKED_BY_CHANGED_KEY)
      await expectNothingDeleted()
    })

    test('a pending item that fits the file refuses it', async () => {
      await lose('damaged')
      keyring.items.set('secrets-key-next', original)
      await expect(reset()).rejects.toThrow(RESET_BLOCKED_BY_CHANGED_KEY)
      // The pending key is used, and both items are left for the next start to settle.
      expect(encodeKey(keySource.current()!)).toBe(original)
      expect(keyring.items.get('secrets-key')).toBe('damaged')
      expect(keyring.items.get('secrets-key-next')).toBe(original)
      await expectNothingDeleted()
    })

    /* A key read earlier, a wrong one included, must not go on looking like the state: Settings
     * would offer the reset again, and no Try again. */
    test.each([
      ['damaged', 'damaged'],
      ['missing', null],
      ['wrong', encodeKey(randomBytes(32))],
    ])('a keychain that can no longer be read refuses it, for a %s key', async (_, item) => {
      await lose(item)
      const realGetPassword = keyring.getPassword
      keyring.getPassword = () => {
        throw new Error('The keychain is locked.')
      }
      await expect(reset()).rejects.toThrow(RESET_BLOCKED_BY_KEYCHAIN)
      expect(keySource.keychainUnavailable).toBe(true)
      expect(keySource.current()).toBeNull()
      expect((await store.status()).state).toBe('unavailable')
      expect(await fs.readFile(file, 'utf8')).toBe(before)
      keyring.getPassword = realGetPassword
      expect(keyring.items.get('secrets-key') ?? null).toBe(item)
    })

    test('a refused reset changes no keychain item, a pending one included', async () => {
      await lose('damaged')
      const pending = encodeKey(randomBytes(32))
      keyring.items.set('secrets-key-next', pending)
      // One read of the pending item fails, in the look made under the lock.
      const realGetPassword = keyring.getPassword
      let failures = 1
      keyring.getPassword = (account) => {
        if (account === 'secrets-key-next' && failures-- > 0) {
          throw new Error('The keychain is locked.')
        }
        return realGetPassword(account)
      }
      keyring.setPassword.mockClear()
      await expect(reset()).rejects.toThrow(RESET_BLOCKED_BY_KEYCHAIN)
      expect([...keyring.items]).toEqual([
        ['secrets-key', 'damaged'],
        ['secrets-key-next', pending],
      ])
      expect(keyring.setPassword).not.toHaveBeenCalled()
      expect(keySource.keyDamaged).toBe(true)
      expect(await fs.readFile(file, 'utf8')).toBe(before)
    })

    /* The interleaving: the reset is asked for, waits for the file's lock, and the key is restored
     * meanwhile. So the look has to be made under the lock. */
    test('a key restored while the reset waits for the lock is seen', async () => {
      await lose('damaged')
      const lock = `${file}.lock`
      await fs.writeFile(lock, 'another writer')
      const result = reset()
      result.catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 200))
      keyring.items.set('secrets-key', original)
      await fs.rm(lock)
      await expect(result).rejects.toThrow(RESET_BLOCKED_BY_CHANGED_KEY)
      await expectNothingDeleted()
    })
  })

  /* A mistyped variable looks like a lost key, and the secrets are fine. */
  describe('reset while ENSO_SECRETS_KEY is set', () => {
    test.each([
      ['not a key', 'hunter2 is not a key!', 'invalid', RESET_BLOCKED_BY_VARIABLE],
      ['another key', encodeKey(randomBytes(32)), 'key', RESET_BLOCKED_BY_VARIABLE],
      // The key comes from the keychain then, so the words must not say otherwise.
      ['empty', '', 'empty', RESET_BLOCKED_BY_EMPTY_VARIABLE],
    ] as const)('is refused when it is %s, and deletes nothing', async (_, value, holds, why) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const before = await fs.readFile(file, 'utf8')
      const items = [...keyring.items]
      keySource = new SecretsKeySource({
        env: { ENSO_SECRETS_KEY: value },
        entry: keyring.entry,
        fileKeyId: () => store.fileKeyId(),
        fileHasSecrets: async () => true,
      })
      expect(keySource.variable).toBe(holds)
      await keySource.initialise()
      const afterKeyChange = vi.fn(async () => {})
      await expect(
        resetSecrets({ keySource, store, hasRunningProjects: async () => false, afterKeyChange }),
      ).rejects.toThrow(why)
      expect(await fs.readFile(file, 'utf8')).toBe(before)
      expect([...keyring.items]).toEqual(items)
      expect(afterKeyChange).not.toHaveBeenCalled()
      if (value !== '') expect(why).not.toContain(value)
      else expect(why).toContain('ENSO_SECRETS_KEY is set but empty')
    })

    test('an unset variable is nothing of the kind', () => {
      expect(newSource().variable).toBeUndefined()
    })
  })

  describe('while a project is running', () => {
    test('rotateSecretsKey refuses, and changes nothing', async () => {
      const oldKey = keySource.current()!
      const before = await fs.readFile(file, 'utf8')
      await expect(
        rotateSecretsKey({ keySource, store, hasRunningProjects: async () => true }),
      ).rejects.toThrow('Close open projects to rotate the key.')
      expect(keySource.current()).toEqual(oldKey)
      expect([...keyring.items.keys()]).toEqual(['secrets-key'])
      expect(await fs.readFile(file, 'utf8')).toBe(before)
    })

    test('resetSecrets refuses, and changes nothing', async () => {
      const oldKey = keySource.current()!
      const before = await fs.readFile(file, 'utf8')
      await expect(
        resetSecrets({ keySource, store, hasRunningProjects: async () => true }),
      ).rejects.toThrow('Close open projects to reset your secrets.')
      expect(keySource.current()).toEqual(oldKey)
      expect([...keyring.items.keys()]).toEqual(['secrets-key'])
      expect(await fs.readFile(file, 'utf8')).toBe(before)
    })

    test('a refused rotation or reset leaves the spare engine alone', async () => {
      const afterKeyChange = vi.fn(async () => {})
      const options = {
        keySource,
        store,
        hasRunningProjects: async () => true,
        afterKeyChange,
      }
      await expect(rotateSecretsKey(options)).rejects.toThrow()
      await expect(resetSecrets(options)).rejects.toThrow()
      expect(afterKeyChange).not.toHaveBeenCalled()
    })
  })

  describe('with no project running', () => {
    test('rotateSecretsKey rotates', async () => {
      const oldKey = keySource.current()!
      await rotateSecretsKey({ keySource, store, hasRunningProjects: async () => false })
      expect(keySource.current()).not.toEqual(oldKey)
      await expectReadable(keySource.current()!)
    })

    test('resetSecrets deletes the file and the key, then creates a new key', async () => {
      await withAnotherKey()
      const oldKey = keySource.current()!
      await resetSecrets({ keySource, store, hasRunningProjects: async () => false })
      await expect(fs.access(file)).rejects.toThrow()
      expect(keySource.current()).not.toBeNull()
      expect(keySource.current()).not.toEqual(oldKey)
      expect([...keyring.items.keys()]).toEqual(['secrets-key'])
    })

    test('a rotation and a reset each refresh the spare engine, which holds the old key', async () => {
      const afterKeyChange = vi.fn(async () => {})
      const options = {
        keySource,
        store,
        hasRunningProjects: async () => false,
        afterKeyChange,
      }
      await rotateSecretsKey(options)
      expect(afterKeyChange).toHaveBeenCalledOnce()
      await withAnotherKey()
      await resetSecrets({ ...options, keySource })
      expect(afterKeyChange).toHaveBeenCalledTimes(2)
    })

    test('a rotation that fails part way refreshes the spare engine too', async () => {
      const afterKeyChange = vi.fn(async () => {})
      vi.spyOn(keySource, 'rotate').mockRejectedValueOnce(new Error('The keychain went away.'))
      await expect(
        rotateSecretsKey({
          keySource,
          store,
          hasRunningProjects: async () => false,
          afterKeyChange,
        }),
      ).rejects.toThrow('The keychain went away.')
      expect(afterKeyChange).toHaveBeenCalledOnce()
    })
  })
})

/**
 * The local secrets file: an encrypted `secrets.json` shared with the engine's Java store
 * (`LocalSecretStore`). Each reads what the other writes, and both lay it out the same way, though
 * not byte for byte: an empty `secrets` is `{}` from here and `{ }` from Java.
 *
 * Format: `{"version": 1, "keyId", "keyCreated", "secrets": {name: {"nonce", "value", "created",
 * "updated"}}}`. Values are AES-256-GCM encrypted with the secret name as the AAD. This class never
 * returns a decrypted value: the app only lists, creates, updates and deletes.
 */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { errorCode, isRecord, renameWithRetry, serialised } from '../localMetadata/jsonFile.js'
import { decodeKey, decrypt, encodeKey, encrypt, keyId, registerTestReader } from './crypto.js'
import { removeQuietly, withLockFile } from './lockFile.js'

export { decodeKey, encodeKey, keyId }

/** The prefix of a secret's path in Enso. */
export const SECRET_PATH_PREFIX = 'secret://'

const VERSION = 1
/** What follows the secrets file's name in a temporary file of either store. */
const TEMPORARY_SUFFIX = /^\.(?:[0-9a-f-]{36}\.)?tmp$/
/** How old a temporary file is before it is taken for a killed writer's. */
const TEMPORARY_MAX_AGE_MILLIS = 30_000
const MAX_NAME_LENGTH = 200

export type SecretsErrorKind =
  'NOT_FOUND' | 'LOCKED' | 'DAMAGED_KEY' | 'WRONG_KEY' | 'ALREADY_EXISTS' | 'NEWER_VERSION'

/** A failure with a kind shared with the Java store. */
export class LocalSecretsError extends Error {
  /**
   *
   */
  constructor(
    readonly kind: SecretsErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'LocalSecretsError'
  }
}

/** The error for a store with no key. */
const locked = () =>
  new LocalSecretsError(
    'LOCKED',
    'Local secrets are locked: set ENSO_SECRETS_KEY or use Enso on the desktop where they were created.',
  )
/** The error for a store whose key is there but is not a key; the engine's says the same. */
const damagedKey = () =>
  new LocalSecretsError(
    'DAMAGED_KEY',
    'The secrets key in your keychain is damaged. Your saved secrets cannot be read without it. ' +
      'Repair or restore the key, then restart Enso, or reset your secrets in Settings.',
  )
/** What to say of a key that is no use while `ENSO_SECRETS_KEY` is set. */
const VARIABLE_IS_NOT_A_KEY =
  'The secrets key is taken from the ENSO_SECRETS_KEY environment variable, which is not a key. ' +
  'Correct or remove the variable and restart Enso.'
const VARIABLE_DOES_NOT_FIT =
  'The secrets key is taken from the ENSO_SECRETS_KEY environment variable, and it does not fit ' +
  'your saved secrets. Correct or remove the variable and restart Enso.'
/** The key is the keychain's then, so the words are its own. */
const VARIABLE_IS_EMPTY =
  'ENSO_SECRETS_KEY is set but empty, so Enso uses the key in your keychain, and that key is ' +
  'missing, damaged or does not fit your saved secrets. To be able to reset your secrets, ' +
  'remove the empty variable and restart Enso.'
/** The error for a file or value made with another key. */
const wrongKey = () =>
  new LocalSecretsError('WRONG_KEY', 'The local secrets file was created with a different key.')
/** The error for a missing secret. */
const notFound = (name: string) =>
  new LocalSecretsError('NOT_FOUND', `Cannot find secret: ${SECRET_PATH_PREFIX}${name}`)

export interface LocalSecretSummary {
  readonly name: string
  readonly created: string
  readonly updated: string
}

export type LocalSecretsStatus =
  /** No file, or no secrets. */
  | { readonly state: 'empty' }
  | { readonly state: 'ready'; readonly keyCreated: string }
  /** Secrets, but no key. */
  | { readonly state: 'missing' }
  /**
   * No key, because the keychain could not be read (locked, or its module failed to load). Not the
   * same as `missing`: the key may well be there, so nothing may be reset.
   */
  | { readonly state: 'unavailable' }
  /** The keychain was read, and what it holds for the key is not a key. */
  | { readonly state: 'damaged' }
  /** Secrets under another key. */
  | { readonly state: 'wrong' }
  /**
   * As `missing`, `damaged` or `wrong`, or a value that is not a key, while `ENSO_SECRETS_KEY` is
   * set. It may only be mistyped, so nothing may be reset: the variable is to be put right.
   */
  | { readonly state: 'invalidVariable' }
  | { readonly state: 'wrongVariable' }
  /** `ENSO_SECRETS_KEY` is set but empty, and the keychain's key, used then, is lost. */
  | { readonly state: 'emptyVariable' }

/** What `ENSO_SECRETS_KEY` holds, when it is set: a key, text that is not one, or nothing. */
export type KeyVariable = 'key' | 'invalid' | 'empty'

export interface LocalSecretsOptions {
  readonly filePath: string
  readonly getKey: () => Buffer | null
  /** Whether the key's source (the keychain) could not be read; `status()` then says so. */
  readonly isKeyUnavailable?: () => boolean
  /** Whether the key's source holds something that is not a key. */
  readonly isKeyDamaged?: () => boolean
  /** What `ENSO_SECRETS_KEY` holds, or `undefined` when it is not set. */
  readonly keyVariable?: () => KeyVariable | undefined
  readonly now?: () => Date
}

type Json = Record<string, unknown>

/** `ENSO_SECRETS_FILE`, or `<home>/.enso/secrets.json`. */
export function defaultSecretsFilePath(env: NodeJS.ProcessEnv, home: string): string {
  const override = env.ENSO_SECRETS_FILE
  return override != null && override !== '' ? override : path.join(home, '.enso', 'secrets.json')
}

/**
 * Check a secret name.
 * @throws {Error} (not a {@link LocalSecretsError}) when the name is not allowed.
 */
function validateName(name: string): void {
  if (name === '') throw new Error('A secret name cannot be empty.')
  if (name.includes('/')) throw new Error('A secret name cannot contain "/".')
  if (name.startsWith('connection-'))
    throw new Error('A secret name cannot start with "connection-".')
  if (name.startsWith(SECRET_PATH_PREFIX)) {
    throw new Error(`A secret name cannot start with "${SECRET_PATH_PREFIX}".`)
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`A secret name cannot be longer than ${MAX_NAME_LENGTH} characters.`)
  }
}

/** The timestamp format of the file: ISO-8601 UTC with seconds. */
function timestamp(date: Date): string {
  return date.toISOString().replace(/\.\d+Z$/, 'Z')
}

function secretsOf(root: Json): Json {
  if (!isRecord(root.secrets)) setOwn(root, 'secrets', {})
  return root.secrets as Json
}

/**
 * Set `object[key]` as an own, enumerable property. A plain assignment to `__proto__` would call
 * `Object.prototype`'s setter instead, so a secret with that name would silently not be stored.
 * `JSON.parse` already defines such keys as own properties, and `JSON.stringify` writes them back.
 */
function setOwn(object: Json, key: string, value: unknown): void {
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

/** `object[key]` when it is an own property, so that `__proto__` or `constructor` read as absent. */
function getOwn(object: Json, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined
}

/**
 * `root` with `keyId` and `keyCreated` set, keeping `keyCreated` right after `keyId` as every
 * writer lays the file out, and every other field (own properties included) where it was.
 */
function withKey(root: Json, id: unknown, created: string): Json {
  const result: Json = {}
  for (const [k, v] of Object.entries(root)) {
    if (k === 'keyCreated') continue
    setOwn(result, k, k === 'keyId' ? id : v)
    if (k === 'keyId') setOwn(result, 'keyCreated', created)
  }
  if (!Object.hasOwn(result, 'keyId')) setOwn(result, 'keyId', id)
  if (!Object.hasOwn(result, 'keyCreated')) setOwn(result, 'keyCreated', created)
  return result
}

/** The encrypted local secrets file. */
export class LocalSecrets {
  readonly #filePath: string
  readonly #getKey: () => Buffer | null
  readonly #isKeyUnavailable: () => boolean
  readonly #isKeyDamaged: () => boolean
  readonly #keyVariable: () => KeyVariable | undefined
  readonly #now: () => Date

  /**
   *
   */
  constructor(options: LocalSecretsOptions) {
    this.#filePath = options.filePath
    this.#getKey = options.getKey
    this.#isKeyUnavailable = options.isKeyUnavailable ?? (() => false)
    this.#isKeyDamaged = options.isKeyDamaged ?? (() => false)
    this.#keyVariable = options.keyVariable ?? (() => undefined)
    this.#now = options.now ?? (() => new Date())
    registerTestReader(this, (name) => this.#readValue(name))
  }

  /** The secrets' names and times. Needs neither the key nor the lock. */
  async list(): Promise<readonly LocalSecretSummary[]> {
    const root = await this.#readRoot()
    if (root == null) return []
    const secrets = secretsOf(root)
    return Object.keys(secrets)
      .sort()
      .map((name) => {
        const value = getOwn(secrets, name)
        const entry = isRecord(value) ? value : {}
        return { name, created: String(entry.created ?? ''), updated: String(entry.updated ?? '') }
      })
  }

  /** Add a secret, failing with `ALREADY_EXISTS`, `LOCKED` or `WRONG_KEY`. */
  async create(name: string, value: string): Promise<void> {
    validateName(name)
    await this.#write((key, root, now) => {
      const secrets = secretsOf(root)
      if (Object.hasOwn(secrets, name)) {
        throw new LocalSecretsError(
          'ALREADY_EXISTS',
          `A secret with the name "${name}" already exists.`,
        )
      }
      setOwn(secrets, name, { ...encrypt(key, name, value), created: now, updated: now })
    })
  }

  /** Replace a secret's value, keeping its creation time. */
  async update(name: string, value: string): Promise<void> {
    validateName(name)
    await this.#requireFile(name)
    await this.#write((key, root, now) => {
      const secrets = secretsOf(root)
      const old = getOwn(secrets, name)
      if (!isRecord(old)) throw notFound(name)
      setOwn(secrets, name, {
        ...encrypt(key, name, value),
        created: typeof old.created === 'string' ? old.created : now,
        updated: now,
      })
    })
  }

  /** Remove a secret. */
  async delete(name: string): Promise<void> {
    validateName(name)
    await this.#requireFile(name)
    await this.#write((_key, root) => {
      const secrets = secretsOf(root)
      if (!Object.hasOwn(secrets, name)) throw notFound(name)
      delete secrets[name]
    })
  }

  /**
   * How the secrets and the key relate. A file without `keyCreated` (one an engine on a server
   * wrote) gets one now, so the key's age counts from the first time the app saw it.
   */
  async status(): Promise<LocalSecretsStatus> {
    if (this.#getKey() == null && this.#isKeyUnavailable()) return { state: 'unavailable' }
    // Before the file is read, so that an unreadable one does not hide it.
    if (this.#keyVariable() === 'invalid') return { state: 'invalidVariable' }
    const { root, key } = await this.#readWithKey()
    // Before `empty`: with no secrets either, nothing can be saved until the key is put right.
    if (key == null && this.#isKeyDamaged()) return this.#lost('damaged')
    if (root == null || Object.keys(secretsOf(root)).length === 0) return { state: 'empty' }
    if (key == null) return this.#lost('missing')
    if (keyId(key) !== root.keyId) return this.#lost('wrong')
    if (typeof root.keyCreated === 'string') return { state: 'ready', keyCreated: root.keyCreated }
    const keyCreated = await this.#withLock(async (assertHeld) => {
      const current = await this.#readRoot()
      if (current == null) return null
      if (typeof current.keyCreated === 'string') return current.keyCreated
      const created = timestamp(this.#now())
      await this.#writeRoot(withKey(current, current.keyId, created), assertHeld)
      return created
    })
    return keyCreated == null ? { state: 'empty' } : { state: 'ready', keyCreated }
  }

  /** The status for a key that is lost: none that offers a reset while the variable is set. */
  #lost(state: 'damaged' | 'missing' | 'wrong'): LocalSecretsStatus {
    const variable = this.#keyVariable()
    if (variable == null) return { state }
    if (variable === 'empty') return { state: 'emptyVariable' }
    return { state: variable === 'key' ? 'wrongVariable' : 'invalidVariable' }
  }

  /**
   * Re-encrypt every value from `oldKey` to `newKey`, and give the file the new `keyId` and a new
   * `keyCreated`. Everything is decrypted before anything is written, under one hold of the lock,
   * and the file is replaced atomically: a wrong `oldKey`, or a value it cannot decrypt, is
   * `WRONG_KEY` with the file untouched. A missing file becomes an empty one under `newKey`. Only
   * Electron main calls this (never over HTTP); see Note [Crash-Safe Key Rotation] in
   * `app/electron-client/src/secretsKey.ts` for the steps around it.
   * @param onReplaced - Called once the file is under `newKey`, still holding the lock, so that the
   * caller's `getKey` returns `newKey` before any write queued behind the rotation runs.
   */
  async rotate(oldKey: Buffer, newKey: Buffer, onReplaced?: () => void): Promise<void> {
    await this.#withLock(async (assertHeld) => {
      const now = timestamp(this.#now())
      const root = (await this.#readRoot()) ?? {
        version: VERSION,
        keyId: keyId(newKey),
        keyCreated: now,
        secrets: {},
      }
      const secrets = secretsOf(root)
      const names = Object.keys(secrets)
      // Note [An Empty File Adopts The Current Key]: with nothing to decrypt, any keyId will do.
      if (names.length !== 0 && root.keyId !== keyId(oldKey)) throw wrongKey()
      const rotated: Json = {}
      for (const name of names) {
        const entry = getOwn(secrets, name)
        if (!isRecord(entry)) throw wrongKey()
        let value: string
        try {
          value = decrypt(oldKey, name, { nonce: String(entry.nonce), value: String(entry.value) })
        } catch {
          throw wrongKey()
        }
        setOwn(rotated, name, { ...entry, ...encrypt(newKey, name, value) })
      }
      setOwn(root, 'secrets', rotated)
      await this.#writeRoot(withKey(root, keyId(newKey), now), assertHeld)
      onReplaced?.()
    })
  }

  /**
   * Delete the file, and any temporary files. Only Electron main calls this (never over HTTP).
   * @param check - Run holding the lock, before anything is deleted; what it throws stops it.
   */
  async reset(check?: () => Promise<void>): Promise<void> {
    await this.#withLock(async (assertHeld) => {
      await check?.()
      await assertHeld()
      await fs.rm(this.#filePath, { force: true })
      await this.#removeTemporaryFiles(0)
    })
  }

  /** The `keyId` the file was written with, or `null` when there is no file. */
  async fileKeyId(): Promise<string | null> {
    const root = await this.#readRoot()
    return root != null && typeof root.keyId === 'string' ? root.keyId : null
  }

  /**
   * Fail with `NOT_FOUND` when there is no file at all, before taking the lock: taking it would
   * create the file's directory and a transient lock file just to say that nothing is there.
   */
  async #requireFile(name: string): Promise<void> {
    if ((await this.#readRoot()) == null) throw notFound(name)
  }

  /**
   * The file and the key, as they stand together. A rotation replaces one and then the other, so a
   * read outside its turn can pair the new file with the old key, or the old file with the new one.
   * A mismatch is therefore read again in the queue the rotation holds, after it has finished.
   */
  async #readWithKey(): Promise<{ root: Json | null; key: Buffer | null }> {
    const root = await this.#readRoot()
    const key = this.#getKey()
    if (root == null || key == null || keyId(key) === root.keyId) return { root, key }
    return await serialised(this.#filePath, async () => ({
      root: await this.#readRoot(),
      key: this.#getKey(),
    }))
  }

  async #readValue(name: string): Promise<string> {
    const { root, key } = await this.#readWithKey()
    if (key == null) throw this.#noKey()
    const entry = root == null ? undefined : getOwn(secretsOf(root), name)
    if (root == null || !isRecord(entry)) throw notFound(name)
    if (keyId(key) !== root.keyId) throw this.#otherKey()
    try {
      return decrypt(key, name, { nonce: String(entry.nonce), value: String(entry.value) })
    } catch {
      throw wrongKey()
    }
  }

  /** The error for a write or read with no key. */
  #noKey() {
    const fault = this.#variableFault()
    if (fault != null) return new LocalSecretsError('LOCKED', fault)
    return this.#isKeyDamaged() ? damagedKey() : locked()
  }

  /** The error for a key the file was not written with. */
  #otherKey() {
    const fault = this.#variableFault()
    return fault == null ? wrongKey() : new LocalSecretsError('WRONG_KEY', fault)
  }

  /** What is wrong with `ENSO_SECRETS_KEY`, for a key that is no use, or `undefined` when unset. */
  #variableFault(): string | undefined {
    const variable = this.#keyVariable()
    if (variable == null) return undefined
    if (variable === 'empty') return VARIABLE_IS_EMPTY
    return variable === 'key' ? VARIABLE_DOES_NOT_FIT : VARIABLE_IS_NOT_A_KEY
  }

  /** Read the file as parsed, or `null` when it does not exist. Refuses a newer version. */
  async #readRoot(): Promise<Json | null> {
    let text: string
    try {
      text = await fs.readFile(this.#filePath, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null
      throw error
    }
    let root: unknown
    try {
      root = JSON.parse(text)
    } catch {
      // Not the parser's message, and no cause: it quotes the file, which may hold anything (a
      // wrong `ENSO_SECRETS_FILE`), and this reaches the log and the GUI.
      throw new Error(`The secrets file is not valid JSON: ${this.#filePath}`)
    }
    if (!isRecord(root)) {
      throw new Error(`The local secrets file is not a JSON object: ${this.#filePath}`)
    }
    if (typeof root.version === 'number' && root.version > VERSION) {
      throw new LocalSecretsError(
        'NEWER_VERSION',
        `The local secrets file was written by a newer version of Enso: ${this.#filePath}`,
      )
    }
    return root
  }

  async #write(mutate: (key: Buffer, root: Json, now: string) => void): Promise<void> {
    await this.#withLock(async (assertHeld) => {
      // Read the key under the lock: a rotation ahead of this write may have replaced it.
      const key = this.#getKey()
      if (key == null) throw this.#noKey()
      const now = timestamp(this.#now())
      let root = await this.#readRoot()
      if (root == null) {
        root = { version: VERSION, keyId: keyId(key), keyCreated: now, secrets: {} }
      } else if (keyId(key) !== root.keyId) {
        // Note [An Empty File Adopts The Current Key]
        if (Object.keys(secretsOf(root)).length !== 0) throw this.#otherKey()
        root.keyId = keyId(key)
        root.keyCreated = now
      }
      mutate(key, root, now)
      await this.#writeRoot(root, assertHeld)
    })
  }

  /* Note [An Empty File Adopts The Current Key]
   * ===========================================
   * A file with no secrets holds nothing the old key could decrypt, and `status()` reports it as
   * `empty`. If its `keyId` is foreign (say the keychain item was lost and the app made a new key),
   * the next write takes the current key, rewriting `keyId` and `keyCreated`, rather than failing
   * every save with `WRONG_KEY`. With one secret or more, a mismatch stays `WRONG_KEY`. The Java
   * `LocalSecretStore` does the same. */

  /** Replace the file, if `assertHeld` still passes just before each attempt to. */
  async #writeRoot(root: Json, assertHeld: () => Promise<void>): Promise<void> {
    // A name of its own: a writer that was taken over must not write into its successor's.
    const temporaryPath = `${this.#filePath}.${crypto.randomUUID()}.tmp`
    try {
      await fs.writeFile(temporaryPath, JSON.stringify(root, null, 2) + '\n')
      await renameWithRetry(temporaryPath, this.#filePath, assertHeld)
    } finally {
      await removeQuietly(temporaryPath)
    }
  }

  /**
   * Remove the temporary files at least `age` milliseconds old, which a killed writer left. Call it
   * holding the lock. A failure is only logged: it is no reason to fail a write.
   */
  async #removeTemporaryFiles(age: number): Promise<void> {
    const directory = path.dirname(this.#filePath)
    const base = path.basename(this.#filePath)
    try {
      for (const name of await fs.readdir(directory)) {
        if (!name.startsWith(base) || !TEMPORARY_SUFFIX.test(name.slice(base.length))) continue
        const temporary = path.join(directory, name)
        if (age > 0 && Date.now() - (await fs.stat(temporary)).mtimeMs < age) continue
        await removeQuietly(temporary)
      }
    } catch (error) {
      console.warn(`Could not look for temporary files beside ${this.#filePath}:`, error)
    }
  }

  /** Run `action` holding both the in-process queue and the cross-process lock file. */
  #withLock<T>(action: (assertHeld: () => Promise<void>) => Promise<T>): Promise<T> {
    return serialised(this.#filePath, async () => {
      await fs.mkdir(path.dirname(path.resolve(this.#filePath)), { recursive: true })
      return await withLockFile(`${this.#filePath}.lock`, async (assertHeld) => {
        await this.#removeTemporaryFiles(TEMPORARY_MAX_AGE_MILLIS)
        return await action(assertHeld)
      })
    })
  }
}

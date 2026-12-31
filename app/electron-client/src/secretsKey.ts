/**
 * @file The local secrets master key, as Electron main holds it.
 *
 * Sources, in order: `ENSO_SECRETS_KEY` in the app's own environment (the keychain is then never
 * touched), then the keychain item service `Enso`, account `secrets-key`. The key is created at
 * start-up only when there is nothing to lose: no environment key, no keychain item, and no secrets
 * file with secrets in it. A file with secrets but no key is the `missing` state, and creating a
 * key then would only make it `wrong`.
 *
 * The key never crosses into the renderer: "Copy secrets key" writes it to the clipboard from main.
 *
 * `@napi-rs/keyring` is a native module, loaded on first use ({@link lazyKeyringEntries}) rather
 * than when the bundle loads: if it cannot load, `initialise` fails, start-up logs that and carries
 * on with no key, instead of the app failing to start.
 *
 * A keychain that could not be read is not a missing key: the item may hold the right key all
 * along. {@link SecretsKeySource.keychainUnavailable} records it, Settings then says so instead of
 * offering a reset, and {@link SecretsKeySource.assertKeychainReadable} stops a reset, which would
 * delete the secrets file and an item nobody could read.
 *
 * An item that was read and is not a key is another thing: {@link SecretsKeySource.keyDamaged}.
 * Nothing is wrong with the keychain, and nothing will make those characters a key, so Settings
 * offers a reset, behind a warning. Only a successful read of such an item says so: whatever fails
 * before that counts as unreadable. No part of an item's value is shown or logged.
 */
import { randomBytes } from 'node:crypto'
import {
  decodeKey,
  encodeKey,
  keyId,
  type KeyVariable,
  type LocalSecrets,
} from 'project-manager-shim/localSecrets'

/** Why a reset is refused while the keychain cannot be read. */
export const RESET_BLOCKED_BY_KEYCHAIN =
  'Your keychain could not be read, so your secrets cannot be reset. Unlock it or restart Enso.'

/**
 * Why a reset is refused when the keychain holds a key it was not offered for: a usable one where
 * there was none, say restored from a backup meanwhile, or one that opens the file. The GUI
 * recognises it with `isSecretsKeyChanged` in `app/gui/src/electronApi.ts` (keep the two in step).
 */
export const RESET_BLOCKED_BY_CHANGED_KEY =
  'The key in your keychain has changed, so nothing was reset.'

/**
 * Why a reset is refused while `ENSO_SECRETS_KEY` is set: a mistyped value looks like a lost key,
 * and the secrets are fine once it is put right.
 */
export const RESET_BLOCKED_BY_VARIABLE =
  'Your secrets key is set by ENSO_SECRETS_KEY, so your secrets cannot be reset. ' +
  'Correct or remove the variable and restart Enso.'

/** As {@link RESET_BLOCKED_BY_VARIABLE}, for an empty one: the key is the keychain's then. */
export const RESET_BLOCKED_BY_EMPTY_VARIABLE =
  'ENSO_SECRETS_KEY is set but empty, so your secrets cannot be reset. ' +
  'Remove the empty variable and restart Enso.'

/** The keychain account of the master key. The service is always `Enso`. */
export const SECRETS_KEY_ACCOUNT = 'secrets-key'
/** The keychain account of a rotation's new key, until the rotation completes. */
export const SECRETS_KEY_NEXT_ACCOUNT = 'secrets-key-next'
/** The environment variable that overrides the keychain. */
export const SECRETS_KEY_VARIABLE = 'ENSO_SECRETS_KEY'

const KEY_BYTES = 32

/**
 * Why `secrets.rotate` and `secrets.reset` refuse while an engine runs. Each engine was started
 * with the key in its environment, and could write under the old key after the file is
 * re-encrypted or deleted. These are the IPC errors' messages; the GUI recognises them with
 * `isSecretsBlockedByProjects` in `app/gui/src/electronApi.ts` (keep the two in step) and shows
 * its own localized text from `english.json`.
 */
export const ROTATE_BLOCKED_BY_PROJECTS = 'Close open projects to rotate the key.'
export const RESET_BLOCKED_BY_PROJECTS = 'Close open projects to reset your secrets.'

/** The slice of `@napi-rs/keyring`'s `Entry` this module uses. */
export interface KeyringEntryLike {
  getPassword(): string | null
  setPassword(password: string): void
  deletePassword(): boolean
}

/** Where {@link SecretsKeySource} looks for the key. */
export interface SecretsKeySourceOptions {
  /**
   * The app's environment (`process.env`). Narrower than `NodeJS.ProcessEnv`, whose index signature
   * here (`globals.d.ts`) admits no object literal, so tests can pass one.
   */
  readonly env: { readonly [SECRETS_KEY_VARIABLE]?: string | undefined }
  /**
   * The keychain entry for an account; the service is always `Enso`. Asynchronous, so the native
   * module behind it can load on first use: see {@link lazyKeyringEntries}.
   */
  readonly entry: (account: string) => Promise<KeyringEntryLike>
  /** The `keyId` the secrets file was written with (from `LocalSecrets`); used by rotation recovery. */
  readonly fileKeyId: () => Promise<string | null>
  /** Whether the secrets file exists and has at least one secret in it. */
  readonly fileHasSecrets: () => Promise<boolean>
}

/** The master key's source: the environment, or the keychain. */
export class SecretsKeySource {
  readonly fromEnvironment: boolean
  /** What `ENSO_SECRETS_KEY` holds, when it is set: an empty one leaves the key to the keychain. */
  readonly variable: KeyVariable | undefined
  readonly #options: SecretsKeySourceOptions
  #key: Buffer | null = null
  #keychainUnavailable = false
  #keyDamaged = false

  /** Read `ENSO_SECRETS_KEY`; an invalid value is reported and leaves the key unset. */
  constructor(options: SecretsKeySourceOptions) {
    this.#options = options
    const fromEnvironment = options.env[SECRETS_KEY_VARIABLE]
    this.fromEnvironment = fromEnvironment != null && fromEnvironment !== ''
    let variable: KeyVariable | undefined = fromEnvironment == null ? undefined : 'empty'
    if (this.fromEnvironment) {
      try {
        this.#key = decodeKey(fromEnvironment!)
        variable = 'key'
      } catch (error) {
        variable = 'invalid'
        console.error(`${SECRETS_KEY_VARIABLE} is set but is not a valid secrets key:`, error)
      }
    }
    this.variable = variable
  }

  /**
   * Called once at start-up (and after a reset): read the keychain key, and create it when there
   * is nothing to lose. Keychain failures propagate, so an unreadable keychain never leads to a key
   * being overwritten, and are remembered: see {@link keychainUnavailable}.
   */
  async initialise(): Promise<void> {
    await this.#takeUp(() => this.#readOrCreate())
  }

  /**
   * {@link initialise} for after a refused reset: take up what the keychain holds now, writing and
   * deleting nothing. What a start would settle (a rotation's pending item, making a first key) is
   * left for the next start.
   */
  async reread(): Promise<void> {
    await this.#takeUp(() => this.#readOnly())
  }

  /** Run a look at the keychain, recording whether it could be made. */
  async #takeUp(look: () => Promise<void>): Promise<void> {
    if (this.fromEnvironment) return
    this.#keyDamaged = false
    try {
      await look()
      this.#keychainUnavailable = false
    } catch (error) {
      // A key read earlier, a wrong one perhaps, would hide that the keychain cannot be read now.
      this.#key = null
      this.#keychainUnavailable = true
      throw error
    }
  }

  /**
   * Whether the last {@link initialise} or {@link reread} failed, so the keychain may hold a key
   * nobody could read. Never true when the key comes from `ENSO_SECRETS_KEY`.
   */
  get keychainUnavailable(): boolean {
    return this.#keychainUnavailable
  }

  /**
   * Whether the last {@link initialise} read a `secrets-key` item that is not a key. Never true
   * while the keychain is unavailable, or when the key comes from `ENSO_SECRETS_KEY`.
   */
  get keyDamaged(): boolean {
    return this.#keyDamaged
  }

  /** Throw {@link RESET_BLOCKED_BY_KEYCHAIN} if the keychain could not be read. */
  assertKeychainReadable(): void {
    if (this.#keychainUnavailable) throw new Error(RESET_BLOCKED_BY_KEYCHAIN)
  }

  /** {@link initialise}'s keychain work. */
  async #readOrCreate(): Promise<void> {
    const entry = await this.#options.entry(SECRETS_KEY_ACCOUNT)
    const unpromoted = await this.#recoverRotation(entry)
    if (unpromoted != null) {
      // The file is under the pending key, which the keychain would not save as `secrets-key`:
      // use it, and keep the item, so that the next start-up tries again.
      console.error(`Could not promote ${SECRETS_KEY_NEXT_ACCOUNT}; using it for now.`)
      this.#key = unpromoted
      return
    }
    const stored = entry.getPassword()
    if (stored != null && stored !== '') {
      this.#use(stored)
      return
    }
    if (await this.#options.fileHasSecrets()) {
      this.#key = null
      return
    }
    const key = randomBytes(KEY_BYTES)
    entry.setPassword(encodeKey(key))
    this.#key = key
  }

  /** {@link reread}'s keychain work: a pending key that opens the file, or else `secrets-key`. */
  async #readOnly(): Promise<void> {
    const stored = (await this.#options.entry(SECRETS_KEY_ACCOUNT)).getPassword()
    const next = (await this.#options.entry(SECRETS_KEY_NEXT_ACCOUNT)).getPassword()
    const pending = keyOrNull(next)
    // A file that cannot be read says nothing about the pending key.
    const fileKeyId = () => this.#options.fileKeyId().catch(() => null)
    if (pending != null && keyId(pending) === (await fileKeyId())) this.#key = pending
    else this.#use(stored)
  }

  /** Take the `secrets-key` item as the key; an item that is not a key is {@link keyDamaged}. */
  #use(stored: string | null): void {
    this.#key = keyOrNull(stored)
    if (this.#key == null && stored != null && stored !== '') {
      this.#keyDamaged = true
      // Without the item, or the decoder's words about it.
      console.error('The secrets key in the keychain is damaged: it is not a 32-byte key.')
    }
  }

  /**
   * Finish or undo a rotation that stopped part way: see Note [Crash-Safe Key Rotation]. A pending
   * key the file was re-encrypted with replaces `secrets-key`; any other is dropped, because the
   * rotation never reached the file, unless it is the key in use. Reading failures propagate
   * before anything is written.
   * @returns the pending key when it is still needed and could not be promoted (the keychain did
   * not keep it as `secrets-key`, or it is the key in use while the file is not under it); the item
   * is then kept. `null` when no rotation is pending any more.
   */
  async #recoverRotation(entry: KeyringEntryLike): Promise<Buffer | null> {
    const nextEntry = await this.#options.entry(SECRETS_KEY_NEXT_ACCOUNT)
    const next = nextEntry.getPassword()
    if (next == null || next === '') return null
    let nextKey: Buffer | null
    try {
      nextKey = decodeKey(next)
    } catch {
      // Not a key, so not the one the file was written with.
      nextKey = null
    }
    if (nextKey != null && keyId(nextKey) === (await this.#options.fileKeyId())) {
      entry.setPassword(next)
      if (entry.getPassword() !== next) return nextKey
    } else if (nextKey != null && this.#key != null && nextKey.equals(this.#key)) {
      return nextKey
    }
    nextEntry.deletePassword()
    return null
  }

  /**
   * Replace the key with a new one, re-encrypting `store`: see Note [Crash-Safe Key Rotation]. The
   * caller makes sure no engine is running, and that rotations and resets do not overlap (see
   * {@link rotateSecretsKey}).
   */
  async rotate(store: Pick<LocalSecrets, 'rotate' | 'fileKeyId'>): Promise<void> {
    if (this.fromEnvironment) throw new Error(`The key is set by ${SECRETS_KEY_VARIABLE}.`)
    const oldKey = this.#key
    if (oldKey == null) throw new Error('There is no secrets key to rotate.')
    // Note [Settle A Pending Rotation First]
    const entry = await this.#options.entry(SECRETS_KEY_ACCOUNT)
    const nextEntry = await this.#options.entry(SECRETS_KEY_NEXT_ACCOUNT)
    const unpromoted = await this.#recoverRotation(entry)
    const current = this.#key
    if (
      unpromoted != null ||
      current == null ||
      !current.equals(oldKey) ||
      !storedKeyEquals(entry.getPassword(), oldKey) ||
      (nextEntry.getPassword() ?? '') !== ''
    ) {
      throw new Error(
        'The secrets key cannot be rotated now: the keychain does not hold the key in use. ' +
          'Restart Enso and try again.',
      )
    }
    const newKey = randomBytes(KEY_BYTES)
    const encoded = encodeKey(newKey)
    nextEntry.setPassword(encoded)
    if (nextEntry.getPassword() !== encoded) {
      // Nothing has touched the file, so whatever the item holds is worthless.
      nextEntry.deletePassword()
      throw new Error(`The keychain did not keep the new key (${SECRETS_KEY_NEXT_ACCOUNT}).`)
    }
    try {
      // Switch to the new key inside the store's lock, before any write queued behind this one.
      await store.rotate(oldKey, newKey, () => {
        this.#key = newKey
      })
    } catch (error) {
      // Note [A Rotation That Fails After The Rename]
      let fileKeyId: string | null | undefined
      try {
        fileKeyId = await store.fileKeyId()
      } catch {
        fileKeyId = undefined
      }
      if (fileKeyId === keyId(newKey)) {
        console.warn('The secrets file was rotated, but the store then failed:', error)
        this.#key = newKey
      } else {
        if (fileKeyId !== undefined) {
          // The file is still under the old key, so the pending key is worthless.
          this.#key = oldKey
          nextEntry.deletePassword()
        }
        // Otherwise, the file is unknown: keep `-next` for start-up's `#recoverRotation`.
        throw error
      }
    }
    entry.setPassword(encoded)
    if (entry.getPassword() !== encoded) {
      // Keep `-next`: the next start-up promotes it, since the file is under it.
      throw new Error(
        `The keychain did not keep the new key (${SECRETS_KEY_ACCOUNT}); ` +
          'Enso will finish the rotation when it next starts.',
      )
    }
    nextEntry.deletePassword()
  }

  /* Note [Settle A Pending Rotation First]
   * =======================================
   * A failed rotation can leave `-next` as the only item holding the file's key (the `secrets-key`
   * read-back failed, or the file's `keyId` could not be read). Another rotation started then would
   * overwrite `-next` before touching the file, or drop it when that rotation fails. So a rotation
   * first runs start-up's recovery against the current file, and goes ahead only when afterwards
   * `secrets-key` holds the key in use and no `-next` is left; otherwise it refuses. Reset needs no
   * such check: it deletes the file along with both items. */

  /* Note [A Rotation That Fails After The Rename]
   * =============================================
   * `LocalSecrets.rotate` can reject after the file was replaced (say, a cleanup or a filesystem
   * error after the rename). Rolling back then would leave the file under a key no item holds. So a
   * failure is judged by the file, not by the rejection: if its `keyId` is the new key's, the
   * rotation goes on to step 4; if it is any other, `-next` is dropped; if it cannot be read,
   * `-next` stays and the next start-up decides, as for a crash. */

  /* Note [Crash-Safe Key Rotation]
   * ==============================
   * 1. Generate a new key.
   * 2. Save it as the keychain item `secrets-key-next`, and read it back.
   * 3. `LocalSecrets.rotate`: under one hold of the lock, decrypt every value with the old key,
   *    re-encrypt it with the new one, and replace the file atomically with the new `keyId` and
   *    `keyCreated`.
   * 4. Save the new key as `secrets-key`, read it back, then delete `secrets-key-next`.
   *
   * At every point some keychain item opens the file. A crash before 3 leaves the file under the
   * old key, and start-up deletes `-next`. A crash after 3 leaves the file under `-next`'s key, and
   * start-up promotes it (`#recoverRotation`, which compares the file's `keyId`).
   *
   * The engine relies on this order too, when a run from a terminal meets a rotation: `-next` is
   * saved before the file is rewritten, and `secrets-key` before `-next` is deleted (Note [A Key
   * Read During A Rotation] in `std-bits`' `LocalSecretStore.java`). */

  /**
   * Before a reset deletes the secrets: read the keychain again, writing nothing, and throw if it
   * cannot be read ({@link RESET_BLOCKED_BY_KEYCHAIN}), or holds a key the reset was not offered
   * for: one that fits the file, or any at all where there was none to use
   * ({@link RESET_BLOCKED_BY_CHANGED_KEY}). Call it holding the secrets file's lock.
   * @param fileKeyId - The `keyId` the file was written with.
   */
  async assertStillLost(fileKeyId: () => Promise<string | null>): Promise<void> {
    if (this.fromEnvironment) return
    let stored: string | null
    let pending: string | null
    try {
      stored = (await this.#options.entry(SECRETS_KEY_ACCOUNT)).getPassword()
      pending = (await this.#options.entry(SECRETS_KEY_NEXT_ACCOUNT)).getPassword()
    } catch {
      // Without the keychain's own message.
      throw new Error(RESET_BLOCKED_BY_KEYCHAIN)
    }
    const id = await fileKeyId()
    const fits = (key: Buffer | null) => key != null && keyId(key) === id
    const found = keyOrNull(stored)
    if ((found != null && this.#key == null) || fits(found) || fits(keyOrNull(pending))) {
      throw new Error(RESET_BLOCKED_BY_CHANGED_KEY)
    }
  }

  /** The key, or null; never creates one. */
  current(): Buffer | null {
    return this.#key
  }

  /** The key as unpadded base64url, for "Copy secrets key"; null when there is none. */
  exportKey(): string | null {
    return this.#key == null ? null : encodeKey(this.#key)
  }

  /**
   * Delete the keychain key, and any pending rotation's; the caller deletes the file and then calls
   * {@link initialise}. An environment key is left alone: it is not ours to forget. Refused while
   * the keychain could not be read: an item nobody could read is never deleted.
   */
  async forget(): Promise<void> {
    if (this.fromEnvironment) return
    this.assertKeychainReadable()
    const entry = await this.#options.entry(SECRETS_KEY_ACCOUNT)
    entry.deletePassword()
    this.#key = null
    this.#keyDamaged = false
    const nextEntry = await this.#options.entry(SECRETS_KEY_NEXT_ACCOUNT)
    nextEntry.deletePassword()
  }
}

/** What the `secrets.rotate` and `secrets.reset` IPC handlers work on. */
export interface SecretsActionOptions {
  readonly keySource: SecretsKeySource
  readonly store: LocalSecrets
  /** Whether any engine is running; see `ProjectService.hasRunningProjects`. */
  readonly hasRunningProjects: () => Promise<boolean>
  /**
   * After the key changed (or a change failed part way): the spare engine holds the key it was
   * started with, and `hasRunningProjects` does not count it, so it is refreshed.
   */
  readonly afterKeyChange?: () => Promise<void>
}

let secretsActionQueue: Promise<unknown> = Promise.resolve()

/**
 * Run `action` after every rotation or reset started before it has settled, so that two IPC calls
 * never interleave their keychain and file steps.
 */
function queued<T>(action: () => Promise<T>): Promise<T> {
  const result = secretsActionQueue.then(action, action)
  secretsActionQueue = result.catch(() => undefined)
  return result
}

/** `secrets.rotate`: rotate the key, unless an engine is running. */
export function rotateSecretsKey(options: SecretsActionOptions): Promise<void> {
  return queued(async () => {
    if (await options.hasRunningProjects()) throw new Error(ROTATE_BLOCKED_BY_PROJECTS)
    try {
      await options.keySource.rotate(options.store)
    } finally {
      await options.afterKeyChange?.()
    }
  })
}

/**
 * `secrets.reset`: delete the file and the key, then create a new key, unless an engine is running,
 * `ENSO_SECRETS_KEY` is set, the keychain cannot be read, or the key can be used after all. The last
 * two are looked at again with the file's lock held, just before the file goes.
 */
export function resetSecrets(options: SecretsActionOptions): Promise<void> {
  return queued(async () => {
    if (await options.hasRunningProjects()) throw new Error(RESET_BLOCKED_BY_PROJECTS)
    const { variable } = options.keySource
    if (variable === 'empty') throw new Error(RESET_BLOCKED_BY_EMPTY_VARIABLE)
    if (variable != null) throw new Error(RESET_BLOCKED_BY_VARIABLE)
    // Before the file goes: a keychain that could not be read may hold the right key.
    options.keySource.assertKeychainReadable()
    try {
      try {
        await options.store.reset(() =>
          options.keySource.assertStillLost(() => options.store.fileKeyId()),
        )
      } catch (error) {
        // Nothing was deleted. The keychain may not be what it was, so look again, for Settings.
        await options.keySource
          .reread()
          .catch(() => console.error('The secrets key could not be read again after a refusal.'))
        throw error
      }
      await options.keySource.forget()
      await options.keySource.initialise()
    } finally {
      await options.afterKeyChange?.()
    }
  })
}

/**
 * `secrets.retry`: read the keychain again after it could not be read, say once it has been
 * unlocked. A failure is only logged, as at start-up: the status stays `unavailable`, and the
 * keychain's own message never reaches the renderer. Deletes nothing.
 */
export function retrySecretsKey(
  options: Pick<SecretsActionOptions, 'keySource' | 'afterKeyChange'>,
): Promise<void> {
  return queued(async () => {
    if (!options.keySource.keychainUnavailable) return
    try {
      await options.keySource.initialise()
    } catch (error) {
      console.error('Failed to read the local secrets key from the keychain:', error)
      return
    }
    await options.afterKeyChange?.()
  })
}

/**
 * A keychain entry factory whose native module is loaded by `load` on the first entry, not before:
 * a module that fails to load then fails that call (which start-up catches and logs), rather than
 * the whole app at start-up. A load that succeeds is kept; a failed one is forgotten, so that the
 * next call (Settings' **Try again**) loads anew.
 */
export function lazyKeyringEntries(
  load: () => Promise<(account: string) => KeyringEntryLike>,
): (account: string) => Promise<KeyringEntryLike> {
  let factory: Promise<(account: string) => KeyringEntryLike> | undefined
  return async (account) => {
    factory ??= load().catch((error: unknown) => {
      factory = undefined
      throw error
    })
    return (await factory)(account)
  }
}

/** Whether the keychain's text decodes to `key`: padding and whitespace around it do not matter. */
function storedKeyEquals(stored: string | null, key: Buffer): boolean {
  if (stored == null) return false
  try {
    return decodeKey(stored).equals(key)
  } catch {
    return false
  }
}

/** The key `stored` holds, or `null` when it is not one. */
function keyOrNull(stored: string | null): Buffer | null {
  if (stored == null || stored === '') return null
  try {
    return decodeKey(stored)
  } catch {
    return null
  }
}

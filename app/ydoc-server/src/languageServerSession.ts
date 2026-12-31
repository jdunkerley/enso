import createDebug from 'debug'
import { Err, Ok, withContext, type Result } from 'enso-common/src/utilities/data/result'
import * as json from 'lib0/json'
import * as map from 'lib0/map'
import { ObservableV2 } from 'lib0/observable'
import * as zlib from 'node:zlib'
import { YjsChannel, type YjsChannelServer } from 'ydoc-channel'
import * as Ast from 'ydoc-shared/ast'
import { astCount } from 'ydoc-shared/ast'
import { combineFileParts, splitFileContents, type EnsoFileParts } from 'ydoc-shared/ensoFile'
import { LanguageServer, LsRpcError, computeTextChecksum } from 'ydoc-shared/languageServer'
import type {
  Checksum,
  FileEdit,
  FileEventKind,
  FileSystemObject,
  Path,
  TextEdit,
  response,
} from 'ydoc-shared/languageServerTypes'
import { assertNever } from 'ydoc-shared/util/assert'
import { AbortScope, exponentialBackoff, printingCallbacks } from 'ydoc-shared/util/net'
import { YjsServerTransport } from 'ydoc-shared/util/net/YjsTransport'
import {
  FLUSH_DEADLINE_MS,
  YDOC_CONTROL_CHANNEL,
  encodeControlMessage,
  moduleStateCovers,
  parseControlMessage,
  type ModuleState,
} from 'ydoc-shared/ydocControl'
import {
  DistributedProject,
  IdMap,
  ModuleDoc,
  type ExternalId,
  type Uuid,
} from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import {
  applyDiffAsTextEdits,
  applyDocumentUpdates,
  applyNodeMetadataFromFile,
  getIdMapToPersist,
  prettyPrintDiff,
} from './edits'
import * as fileFormat from './fileFormat'
import { deserializeIdMap, idMapToArray, serializeIdMap } from './serialization'
import { createVisualizationBridge, type VisualizationBridge } from './visualizationBridge'
import { WSSharedDoc } from './ydoc'
import type { JavaByteBuffer, JavaByteBufferClass } from './YjsBinaryChannel'

const SOURCE_DIR = 'src'
const EXTENSION = '.enso'

const debugLog = createDebug('ydoc-server:session')

/** TODO: Add docs */
export class LanguageServerSession {
  indexDoc: WSSharedDoc
  docs: Map<string, WSSharedDoc>
  retainCount: number
  ls: LanguageServer
  connection: response.InitProtocolConnection | undefined
  model: DistributedProject
  projectRootId: Uuid | null
  authoritativeModules: Map<string, ModulePersistence>
  clientScope: AbortScope
  unregister: () => void
  visualizationBridge: VisualizationBridge
  /** The control channel (`ydoc-shared/ydocControl`): the GUI asks for its modules to be written. */
  control: YjsChannel<string>
  /** Released for the last time: it must not reach the Language Server again. */
  private disposed = false

  static DEBUG = false

  /** Create a {@link LanguageServerSession}. */
  constructor(
    ls: LanguageServer,
    indexDoc: WSSharedDoc,
    unregister: () => void,
    visControlServer: YjsChannelServer<string>,
    visDataServer: YjsChannelServer<JavaByteBuffer>,
    byteBufferClass: JavaByteBufferClass,
  ) {
    this.clientScope = new AbortScope()
    this.docs = new Map()
    this.retainCount = 0
    this.ls = ls
    this.unregister = unregister
    this.indexDoc = indexDoc
    this.docs.set('index', this.indexDoc)
    this.model = new DistributedProject(this.indexDoc.doc)
    // A GUI that reconnects to this session after its previous one went learns from this that its
    // Language Server session and execution context are gone (Note [A New Server Session]).
    this.model.markServerSession(crypto.randomUUID())
    this.projectRootId = null
    this.authoritativeModules = new Map()

    this.indexDoc.doc.on('subdocs', (subdocs: { loaded: Set<Y.Doc> }) => {
      for (const doc of subdocs.loaded) {
        const name = this.model.findModuleByDocId(doc.guid)
        if (!name) continue
        const persistence = this.authoritativeModules.get(name)
        if (!persistence) continue
      }
    })
    this.clientScope.onAbort(() => this.ls.release())

    // Wrap the vis subdoc in a WSSharedDoc so the gateway server can route
    // its own WebSocket connections (keyed by the subdoc's guid) to it.
    // Without this, clients attaching providers to the subdoc would find no
    // endpoint and the slot contents would never sync.
    const visWsDoc = new WSSharedDoc()
    this.model.adoptVisualizationsDoc(visWsDoc.doc)
    this.docs.set(visWsDoc.doc.guid, visWsDoc)
    this.visualizationBridge = createVisualizationBridge(
      this.indexDoc.doc,
      visWsDoc.doc,
      visControlServer,
      visDataServer,
      byteBufferClass,
    )
    // The control channel: the GUI asks for its modules to be written before a version is saved.
    this.control = new YjsChannel<string>(this.indexDoc.doc, YDOC_CONTROL_CHANNEL)
    this.control.subscribe((raw) => void this.handleControlMessage(raw))

    // Note [A Lost Channel Ends The Session]
    // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
    // A session needs all of its channels to the Language Server, and none of them reconnects: a
    // session that lost one would carry on half dead. Without `vis-control` the GUI's attaches never
    // reach the runtime, so nothing executes and the project waits for ever (#646); without
    // `binary` the GUI's data session is gone. So when the Language Server ends one of this
    // session's visualization channels (here) or its data channel (`setupGatewayClient`),
    // `channelLost` gives the session up and closes its GUI sockets. The end of a JSON channel takes
    // the same path in two halves: `setupClient` unregisters the session, and the Node host's
    // `dropClients` closes the GUI sockets. The GUI reconnects to a fresh session with fresh channels, whose id makes it rebuild
    // its stores. It is this session's own, guarded `unregister`, so a late end of a session that
    // was already replaced never evicts its replacement.
    this.visualizationBridge.onLanguageServerEndClosed(() => this.channelLost())

    this.setupClient()
  }

  static sessions: Map<string, LanguageServerSession> = new Map<string, LanguageServerSession>()

  /** Get a {@link LanguageServerSession} by its URL. */
  static get(
    url: string,
    callbacks: YjsChannelServer,
    visControlServer: YjsChannelServer<string>,
    visDataServer: YjsChannelServer<JavaByteBuffer>,
    byteBufferClass: JavaByteBufferClass,
  ): LanguageServerSession {
    const session = map.setIfUndefined(LanguageServerSession.sessions, url, () => {
      const indexDoc = new WSSharedDoc()
      const transport = new YjsServerTransport(indexDoc.doc, url, callbacks)
      const ls = new LanguageServer(crypto.randomUUID(), transport)
      const created: LanguageServerSession = new LanguageServerSession(
        ls,
        indexDoc,
        // A session that was already replaced under this URL must not evict its replacement (#593).
        () => {
          if (LanguageServerSession.sessions.get(url) === created) {
            LanguageServerSession.sessions.delete(url)
          }
        },
        visControlServer,
        visDataServer,
        byteBufferClass,
      )
      return created
    })
    session.retain()
    return session
  }

  private restartClient() {
    // A retry that outlived the session: reconnecting would open its modules again on the
    // Language Server, beside the session that replaced it (#593).
    if (this.disposed) return Promise.resolve(Ok())
    this.ls.reconnect()
    return exponentialBackoff(() => this.readInitialState())
  }

  private setupClient() {
    this.ls.on('transport/closed', () => {
      // Once we lose connection to Language Server, we cannot identify ourself by its URL anymore,
      // because new Language Server of different project could start with same ports in the
      // meantime.
      this.unregister()
    })
    this.ls.on('file/event', async (event) => {
      debugLog('file/event %O', event)
      const result = await this.handleFileEvent(event)
      if (!result.ok) this.restartClient()
    })
    const fileModified = async (event: { path: Path }) => {
      const path = event.path.segments.join('/')
      const result = await exponentialBackoff(
        async () => this.tryGetExistingModuleModel(event.path)?.reload() ?? Ok(),
        printingCallbacks(`reloaded file '${path}'`, `reload file '${path}'`),
      )
      if (!result.ok) this.restartClient()
    }
    this.ls.on('text/fileModifiedOnDisk', fileModified)
    // The Language Server wrote a module: remember its time, so that a flush does not take the
    // write for an outside change.
    this.ls.on('text/autoSave', ({ path }) => {
      void this.tryGetExistingModuleModel(path)?.recordDiskTime()
    })
    this.ls.on('text/didChange', (event) => {
      for (const edit of event.edits) {
        fileModified(edit)
      }
    })
    exponentialBackoff(
      () => this.readInitialState(),
      printingCallbacks('read initial state', 'read initial state'),
    ).then((result) => {
      if (!result.ok) {
        result.error.log('Could not read initial state')
        exponentialBackoff(
          async () => this.restartClient(),
          printingCallbacks('restarted RPC client', 'restart RPC client'),
        )
      }
    })
  }

  private handleFileEvent(event: { path: Path; kind: FileEventKind }): Promise<Result<void>> {
    return withContext(
      () => 'Handling file/event',
      async () => {
        const path = event.path.segments.join('/')
        switch (event.kind) {
          case 'Added': {
            if (isSourceFile(event.path)) {
              const fileInfo = await this.ls.fileInfo(event.path)
              if (!fileInfo.ok) return fileInfo
              if (fileInfo.value.attributes.kind.type == 'File') {
                return await exponentialBackoff(
                  () => this.getModuleModel(event.path).open(),
                  printingCallbacks(`opened new file '${path}'`, `open new file '${path}'`),
                )
              }
            }
            break
          }
          case 'Modified': {
            return await exponentialBackoff(
              () => this.tryGetExistingModuleModel(event.path)?.reload() ?? Promise.resolve(Ok()),
              printingCallbacks(`reloaded file '${path}'`, `reload file '${path}'`),
            )
          }
        }
        return Ok()
      },
    )
  }

  private assertProjectRoot(): asserts this is { projectRootId: Uuid } {
    if (this.projectRootId == null) throw new Error('Missing project root')
  }

  private async readInitialState(): Promise<Result<void>> {
    if (this.disposed) return Ok()
    return await withContext(
      () => 'When reading initial state',
      async () => {
        const projectRoot = (await this.ls.contentRoots).find((root) => root.type === 'Project')
        if (!projectRoot) return Err('Missing project root')
        this.projectRootId = projectRoot.id
        const aquireResult = await this.ls.acquireReceivesTreeUpdates({
          rootId: this.projectRootId,
          segments: [],
        })
        if (!aquireResult.ok) return aquireResult
        const files = await this.scanSourceFiles()
        if (!files.ok) return files
        const moduleOpenPromises = this.indexDoc.doc.transact(
          () =>
            files.value.map((file) =>
              this.getModuleModel(pushPathSegment(file.path, file.name)).open(),
            ),
          this,
        )
        const results = await Promise.all(moduleOpenPromises)
        return results.find((res) => !res.ok) ?? Ok()
      },
    )
  }

  /** TODO: Add docs */
  async scanSourceFiles(): Promise<Result<FileSystemObject[], LsRpcError>> {
    this.assertProjectRoot()
    const sourceDir: Path = { rootId: this.projectRootId, segments: [SOURCE_DIR] }
    const srcModules = await this.ls.listFiles(sourceDir)
    if (!srcModules.ok) return srcModules
    return Ok(
      srcModules.value.paths.filter(
        (file) => file.type === 'File' && file.name.endsWith(EXTENSION),
      ),
    )
  }

  /** TODO: Add docs */
  tryGetExistingModuleModel(path: Path): ModulePersistence | undefined {
    const name = pathToModuleName(path)
    return this.authoritativeModules.get(name)
  }

  /** TODO: Add docs */
  getModuleModel(path: Path): ModulePersistence {
    const name = pathToModuleName(path)
    return map.setIfUndefined(this.authoritativeModules, name, () => {
      const wsDoc = new WSSharedDoc()
      this.docs.set(wsDoc.doc.guid, wsDoc)
      this.model.createUnloadedModule(name, wsDoc.doc)
      const mod = new ModulePersistence(this.ls, path, wsDoc.doc)
      mod.once('removed', () => {
        const index = this.model.findModuleByDocId(wsDoc.doc.guid)
        this.docs.delete(wsDoc.doc.guid)
        this.authoritativeModules.delete(name)
        if (index != null) this.model.deleteModule(index)
      })
      return mod
    })
  }

  private async handleControlMessage(raw: string) {
    const message = parseControlMessage(raw)
    if (message?.type !== 'flush') return
    let error: string | undefined
    try {
      const result = await this.flush(message.modules)
      if (!result.ok) error = result.error.message('')
    } catch (thrown) {
      // Answer anyway: without an answer the GUI would take the save for an auto-save.
      error = `The modules could not be saved: ${thrown instanceof Error ? thrown.message : thrown}`
    }
    this.control.send(
      encodeControlMessage(
        error == null ?
          { type: 'flushed', id: message.id, ok: true }
        : { type: 'flushed', id: message.id, ok: false, error },
      ),
    )
  }

  /**
   * Write every module `modules` names (by doc guid) to disk, once each contains the edits the
   * caller had made (its state vector and delete set), so that a version taken next includes them.
   * Modules this session does not know are skipped. All of it, the Language Server's requests
   * included, is bounded by one deadline, {@link ModulePersistence.FLUSH_DEADLINE_MS} from now.
   */
  async flush(modules: Readonly<Record<string, ModuleState>>): Promise<Result<void>> {
    const deadline = Date.now() + ModulePersistence.FLUSH_DEADLINE_MS
    const flushes = Object.entries(modules).flatMap(([guid, wanted]) => {
      const name = this.model.findModuleByDocId(guid)
      const module = name != null ? this.authoritativeModules.get(name) : undefined
      return module != null ? [module.flush(wanted, deadline)] : []
    })
    const results = await Promise.all(flushes)
    return results.find((result) => !result.ok) ?? Ok()
  }

  /**
   * The Language Server ended one of this session's channels: give the session up and close its GUI
   * sockets (Note [A Lost Channel Ends The Session]). Does nothing once the session is disposed,
   * since disposing closes the channels itself.
   */
  channelLost(): void {
    if (this.disposed) return
    this.unregister()
    for (const doc of this.docs.values()) {
      for (const conn of doc.conns.keys()) {
        if (typeof conn !== 'string') conn.ws.close()
      }
    }
  }

  /** TODO: Add docs */
  retain(): void {
    this.retainCount += 1
  }

  /** TODO: Add docs */
  async release(): Promise<void> {
    this.retainCount -= 1
    if (this.retainCount !== 0) return
    this.disposed = true
    this.unregister()
    this.visualizationBridge.close()
    this.control.close()
    const modules = this.authoritativeModules.values()
    const moduleDisposePromises = Array.from(modules, (mod) => mod.dispose())
    this.authoritativeModules.clear()
    this.model.doc.destroy()
    this.clientScope.dispose('LangueServerSession disposed.')

    await Promise.all(moduleDisposePromises)
  }

  /** Get a YDoc by its id. */
  getYDoc(guid: string): WSSharedDoc | undefined {
    return this.docs.get(guid)
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** `promise`'s value, or `undefined` if it has not settled by `deadline` (a `Date.now()` time). */
function beforeDeadline<T>(promise: Promise<T>, deadline: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()))
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function isSourceFile(path: Path): boolean {
  return (
    (path.segments[0] === SOURCE_DIR &&
      path.segments[path.segments.length - 1]?.endsWith(EXTENSION)) ??
    false
  )
}

function pathToModuleName(path: Path): string {
  if (path.segments[0] === SOURCE_DIR) return path.segments.slice(1).join('/')
  else return '//' + path.segments.join('/')
}

function pushPathSegment(path: Path, segment: string): Path {
  return { rootId: path.rootId, segments: [...path.segments, segment] }
}

enum LsSyncState {
  Closed,
  Opening,
  Synchronized,
  WritingFile,
  WriteError,
  CapabilityError,
  Reloading,
  Closing,
  Disposed,
}

enum LsAction {
  Open,
  Close,
  Reload,
}

/** The ydoc session's copy of one module, kept in sync with the Language Server. */
export class ModulePersistence extends ObservableV2<{ removed: () => void }> {
  ls: LanguageServer
  path: Path
  doc: ModuleDoc = new ModuleDoc(new Y.Doc())
  readonly state: LsSyncState = LsSyncState.Closed
  readonly lastAction: Promise<void> = Promise.resolve()
  updateToApply: Uint8Array | null = null
  syncedCode: string | null = null
  syncedIdMap: string | null = null
  syncedMetaJson: string | null = null
  syncedContent: string | null = null
  syncedVersion: Checksum | null = null
  syncedMeta: fileFormat.Metadata = fileFormat.tryParseMetadataOrFallback(null)
  queuedAction: LsAction | null = null
  /** The file's modification time, as of the last write or read this session knows of. */
  diskTime: string | null = null
  /**
   * How many edits the Language Server rejected. After a rejection the module reloads from disk
   * and ends up `Synchronized` again, so a flush compares this count instead of watching the state.
   */
  droppedEdits = 0
  /**
   * Whether edits are in this copy of the module that could not be turned into an edit of the file.
   * They are sent with the next one that can; until then, nothing may be reported as saved.
   */
  hasUnsentEdits = false
  cleanup = (): void => {}
  private readonly sharedDoc: Y.Doc

  /**
   * The whole time a flush may take, from the request: waiting for the GUI's edits to arrive and to
   * reach the Language Server, and the Language Server's requests.
   */
  static FLUSH_DEADLINE_MS = FLUSH_DEADLINE_MS
  /** How long a flush waits, before refusing, for a `text/autoSave` that may be on its way. */
  static DISK_RECHECK_MS = 500
  /** After a failed save, when it is tried again (the engine's own auto-save delay). */
  static SAVE_RETRY_MS = 6_000

  /** Keep the module at `path` in sync between `sharedDoc` (the GUI's) and the Language Server. */
  constructor(ls: LanguageServer, path: Path, sharedDoc: Y.Doc) {
    super()
    this.ls = ls
    this.path = path
    this.sharedDoc = sharedDoc

    const onRemoteUpdate = this.queueRemoteUpdate.bind(this)
    const onLocalUpdate = (update: Uint8Array, origin: unknown) => {
      // The file's changes, and the repair of a tree they were merged into (Note [One Owner For
      // Each Node] in `ydoc-shared/ast/ownership.ts`).
      if (origin === 'file' || origin === 'treeRepair') Y.applyUpdate(sharedDoc, update, this)
    }
    const onFileModified = this.handleFileModified.bind(this)
    const onFileRemoved = this.handleFileRemoved.bind(this)
    const onTransportClosed = () => this.setState(LsSyncState.Closed)
    this.doc.ydoc.on('update', onLocalUpdate)
    sharedDoc.on('update', onRemoteUpdate)
    this.ls.retain()
    this.ls.on('text/fileModifiedOnDisk', onFileModified)
    this.ls.on('file/rootRemoved', onFileRemoved)
    this.ls.on('transport/closed', onTransportClosed)
    this.cleanup = () => {
      this.doc.ydoc.off('update', onLocalUpdate)
      sharedDoc.off('update', onRemoteUpdate)
      this.ls.off('text/fileModifiedOnDisk', onFileModified)
      this.ls.off('file/rootRemoved', onFileRemoved)
      this.ls.off('transport/closed', onTransportClosed)
    }
  }

  private inState(...states: LsSyncState[]): boolean {
    return states.includes(this.state)
  }

  private setState(state: LsSyncState) {
    if (this.state !== LsSyncState.Disposed) {
      debugLog('State change: %o -> %o', LsSyncState[this.state], LsSyncState[state])
      // @ts-expect-error This is SAFE. `this.state` is only `readonly` to ensure that
      // this is the only place where it is mutated.
      this.state = state
      if (state === LsSyncState.Synchronized) this.trySyncRemoteUpdates()
    } else {
      throw new Error('LsSync disposed')
    }
  }

  private setLastAction<T>(lastAction: Promise<T>) {
    // @ts-expect-error This is SAFE. `this.lastAction` is only `readonly` to ensure that
    // this is the only place where it is mutated.
    this.lastAction = lastAction.then(
      () => {},
      () => {},
    )
    return lastAction
  }

  /**
   * Set the current state to the given state while the callback is running, and to
   * {@link LsSyncState.Synchronized} when it is done. When it fails, or throws, the state is again
   * what it was: nothing else would ever leave `state`, and every later try would wait for it.
   */
  private async withState(
    state: LsSyncState,
    callback: () => Promise<Result<void>>,
  ): Promise<Result<void>> {
    const previous = this.state
    this.setState(state)
    let result: Result<void>
    try {
      result = await callback()
    } catch (error) {
      console.error(error)
      result = Err(`Unexpected error: ${error}`)
    }
    if (result.ok) this.setState(LsSyncState.Synchronized)
    else if (this.state === state) this.setState(previous)
    return result
  }

  /** Open the file in the Language Server, taking its write capability, and read its contents. */
  async open(): Promise<Result<void>> {
    return await withContext(
      () => `When opening module ${this.path}`,
      async () => {
        this.queuedAction = LsAction.Open
        switch (this.state) {
          case LsSyncState.Disposed:
          case LsSyncState.WritingFile:
          case LsSyncState.Synchronized:
          case LsSyncState.WriteError:
          case LsSyncState.Reloading: {
            return Ok()
          }
          case LsSyncState.Closing: {
            await this.lastAction
            if (this.queuedAction === LsAction.Open) return await this.open()
            return Ok()
          }
          case LsSyncState.Opening: {
            await this.lastAction
            return Ok()
          }
          case LsSyncState.Closed: {
            return await this.withState(LsSyncState.Opening, async () => {
              const promise = this.ls.openTextFile(this.path)
              this.setLastAction(
                promise.then((res) => !res.ok && this.setState(LsSyncState.Closed)),
              )
              const result = await promise
              if (!result.ok) return result
              if (!result.value.writeCapability) {
                this.setState(LsSyncState.CapabilityError)
                return Err(
                  `Could not acquire write capability for module '${this.path.segments.join('/')}'`,
                )
              }
              this.syncFileContents(result.value.content, result.value.currentVersion)
              await this.recordDiskTime()
              return Ok()
            })
          }
          case LsSyncState.CapabilityError:
            return this.reload()
          default: {
            assertNever(this.state)
          }
        }
      },
    )
  }

  /** The file's content root was removed: close it. */
  handleFileRemoved(): void {
    if (this.inState(LsSyncState.Closed)) return
    this.close()
  }

  /** The file changed on disk. Nothing to do here: the session reloads it. */
  handleFileModified(): void {
    if (this.inState(LsSyncState.Closed)) return
  }

  /** Queue an update to the shared doc for the Language Server. */
  queueRemoteUpdate(update: Uint8Array, origin: unknown): void {
    if (origin === this) return
    if (this.updateToApply != null) {
      this.updateToApply = Y.mergeUpdates([this.updateToApply, update])
    } else {
      this.updateToApply = update
    }
    this.trySyncRemoteUpdates()
  }

  /** Send the queued updates to the Language Server, if it is in sync. */
  trySyncRemoteUpdates(): void {
    if (this.updateToApply == null) return
    // apply updates to the ls-representation doc if we are already in sync with the LS.
    if (!this.inState(LsSyncState.Synchronized)) return
    const update = this.updateToApply
    this.updateToApply = null
    let isApplied = false
    try {
      const moduleUpdate = new Ast.MutableModule(this.doc.ydoc).applyUpdate(update, 'remote')
      isApplied = true
      if (moduleUpdate || this.hasUnsentEdits) this.writeEdits(moduleUpdate)
    } catch (error) {
      // Not thrown on: this runs in an `update` event of the shared doc, and Yjs emits no event of
      // a doc again after a listener threw, so no later edit would be saved or passed on.
      this.hasUnsentEdits = true
      if (!isApplied)
        this.updateToApply =
          this.updateToApply ? Y.mergeUpdates([update, this.updateToApply]) : update
      console.error(`Could not save the last edits to ${this.path.segments.join('/')}:`, error)
    }
  }

  /** Try once more to send the edits that could not be written. Returns whether they are sent. */
  private retryUnsentEdits(): boolean {
    if (!this.hasUnsentEdits || !this.inState(LsSyncState.Synchronized)) return false
    try {
      this.writeEdits(undefined)
    } catch (error) {
      console.error(`Could not save the last edits to ${this.path.segments.join('/')}:`, error)
    }
    return !this.hasUnsentEdits
  }

  /** Send what `moduleUpdate` changed, and any edits not sent before, to the Language Server. */
  private writeEdits(moduleUpdate: Ast.ModuleUpdate | undefined) {
    if (!this.syncedContent) return
    const synced = splitFileContents(this.syncedContent)
    const { newCode, newIdMap, newPersistedIdMap, newMetadata } = applyDocumentUpdates(
      this.doc,
      synced,
      moduleUpdate,
      this.hasUnsentEdits,
    )
    this.sendLsUpdate(synced, newCode, newIdMap, newPersistedIdMap, newMetadata)
    this.hasUnsentEdits = false
  }

  private static encodeCodeSnapshot(code: string): string | undefined {
    try {
      return zlib.deflateSync(Buffer.from(code, 'utf8')).toString('base64')
    } catch (e) {
      console.warn('Failed to encode code snapshot.', e)
      return
    }
  }

  private static decodeCodeSnapshot(snapshot: string): string | undefined {
    try {
      return zlib.inflateSync(Buffer.from(snapshot, 'base64')).toString('utf8')
    } catch (e) {
      console.warn('Failed to decode code snapshot.', e)
      return
    }
  }

  private sendLsUpdate(
    synced: EnsoFileParts,
    newCode: string | undefined,
    newIdMap: IdMap | undefined,
    newPersistedIdMap: IdMap | undefined,
    newMetadata: fileFormat.IdeMetadata | undefined,
  ) {
    if (this.syncedContent == null || this.syncedVersion == null) return

    const newSnapshot = newCode && {
      snapshot: ModulePersistence.encodeCodeSnapshot(newCode),
    }
    if (newMetadata) newMetadata.snapshot = this.syncedMeta.ide.snapshot
    const newMetadataJson =
      newMetadata &&
      json.stringify({
        ...this.syncedMeta,
        ide: {
          ...newMetadata,
          ...newSnapshot,
        },
      })
    const newIdMapToPersistJson = newPersistedIdMap && serializeIdMap(newPersistedIdMap)
    const code = newCode ?? synced.code
    const newContent = combineFileParts({
      code,
      idMapJson: newIdMapToPersistJson ?? synced.idMapJson ?? '[]',
      metadataJson: newMetadataJson ?? synced.metadataJson ?? '{}',
    })

    const edits: TextEdit[] = []
    if (newCode) edits.push(...applyDiffAsTextEdits(0, synced.code, newCode))
    if (newIdMap || newMetadata || newSnapshot) {
      const oldMetaContent = this.syncedContent.slice(synced.code.length)
      const metaContent = newContent.slice(code.length)
      const metaStartLine = (code.match(/\n/g) ?? []).length
      edits.push(...applyDiffAsTextEdits(metaStartLine, oldMetaContent, metaContent))
    }

    const newVersion = computeTextChecksum(newContent)

    if (debugLog.enabled) {
      debugLog(' === changes === ')
      debugLog('number of edits: %d', edits.length)
      if (edits.length > 0) {
        debugLog('version: %s -> %s', this.syncedVersion, newVersion)
        debugLog('Content diff:\n%s', prettyPrintDiff(this.syncedContent, newContent))
      }
      debugLog(' =============== ')
    }

    this.setState(LsSyncState.WritingFile)

    const execute = newCode != null || newIdMap != null
    const edit: FileEdit = { path: this.path, edits, oldVersion: this.syncedVersion, newVersion }
    const apply = this.ls.applyEdit(edit, execute, newIdMap && idMapToArray(newIdMap))
    const handleError = (error: unknown) => {
      console.error('Could not apply edit:', error)
      // Try to recover by reloading the file.
      // Drop the attempted updates, since applying them have failed.
      this.droppedEdits += 1
      this.setState(LsSyncState.WriteError)
      this.syncedContent = null
      this.syncedVersion = null
      this.syncedCode = null
      this.syncedIdMap = null
      this.syncedMetaJson = null
      return this.reload()
    }
    const promise = apply.then((result) => {
      if (!result.ok) return handleError(result.error)
      this.syncedContent = newContent
      this.syncedVersion = newVersion
      if (newMetadata) this.syncedMeta.ide = newMetadata
      if (newSnapshot) this.syncedMeta.ide.snapshot = newSnapshot.snapshot
      if (newCode) this.syncedCode = newCode
      if (newIdMapToPersistJson) this.syncedIdMap = newIdMapToPersistJson
      if (newMetadataJson) this.syncedMetaJson = newMetadataJson
      this.setState(LsSyncState.Synchronized)
    }, handleError)
    this.setLastAction(promise)
    return promise
  }

  private syncFileContents(content: string, version: Checksum) {
    const contentsReceived = splitFileContents(content)
    let unsyncedIdMap: IdMap | undefined
    this.doc.ydoc.transact(() => {
      const { code, idMapJson, metadataJson } = contentsReceived
      const metadata = fileFormat.tryParseMetadataOrFallback(metadataJson)
      const nodeMeta = Object.entries(metadata.ide.node)
      const widgetMeta = Object.entries(metadata.ide.widget ?? {})

      let parsedSpans
      let parsedIdMap
      const syncModule = new Ast.MutableModule(this.doc.ydoc)
      if (code !== this.syncedCode) {
        const syncRoot = syncModule.root()
        if (syncRoot) {
          const edit = syncModule.edit()
          edit.getVersion(syncRoot).syncToCode(code)
          const editedRoot = edit.root()
          if (editedRoot instanceof Ast.BodyBlock) Ast.repair(editedRoot, edit)
          syncModule.applyEdit(edit)
        } else {
          const metadataSnapshot = metadata.ide.snapshot
          const snapshotCode =
            metadataSnapshot && ModulePersistence.decodeCodeSnapshot(metadataSnapshot)
          if (metadataSnapshot && idMapJson && snapshotCode && snapshotCode !== code) {
            // When the received code does not match the saved code snapshot, it means that
            // the code was externally edited. In this case we try to fix the spans by running
            // the `syncToCode` on the saved code snapshot.
            const { root, spans } = Ast.parseModuleWithSpans(snapshotCode, syncModule)
            syncModule.setRoot(root)
            parsedIdMap = deserializeIdMap(idMapJson)

            const edit = syncModule.edit()
            Ast.setExternalIds(edit, spans, parsedIdMap)
            edit.getVersion(root).syncToCode(code)
            syncModule.applyEdit(edit)
          } else {
            const { root, spans } = Ast.parseModuleWithSpans(code, syncModule)
            syncModule.setRoot(root)
            parsedSpans = spans
          }
        }
      }
      const astRoot = syncModule.root()
      if (!astRoot) return
      if ((code !== this.syncedCode || idMapJson !== this.syncedIdMap) && idMapJson) {
        const spans = parsedSpans ?? Ast.printWithSpans(astRoot).info
        if (idMapJson !== this.syncedIdMap && parsedIdMap === undefined) {
          const idMap = deserializeIdMap(idMapJson)
          const idsAssigned = Ast.setExternalIds(syncModule, spans, idMap)
          const numberOfAsts = astCount(astRoot)
          const idsNotSetByMap = numberOfAsts - idsAssigned
          if (idsNotSetByMap > 0) {
            if (code !== this.syncedCode) {
              unsyncedIdMap = Ast.spanMapToIdMap(spans)
            } else {
              console.warn(
                `The LS sent an IdMap-only edit that is missing ${idsNotSetByMap} of our expected ASTs.`,
              )
            }
          }
        } else {
          // If only code was externally changed, treat it as a text edit: the old idmap should
          // be replaced with updated AST.
          unsyncedIdMap = Ast.spanMapToIdMap(spans)
        }
      }
      if (
        (code !== this.syncedCode ||
          idMapJson !== this.syncedIdMap ||
          metadataJson !== this.syncedMetaJson) &&
        (nodeMeta.length !== 0 || widgetMeta.length !== 0)
      ) {
        const externalIdToAst = new Map<ExternalId, Ast.Ast>()
        Ast.visitRecursive(astRoot, (ast) => {
          const ancestorEntry = externalIdToAst.get(ast.externalId)
          if (!ancestorEntry || ancestorEntry instanceof Ast.ExpressionStatement)
            externalIdToAst.set(ast.externalId, ast)
        })
        const missing = new Set<string>()
        for (const [id, meta] of nodeMeta) {
          if (typeof id !== 'string') continue
          const ast = externalIdToAst.get(id as ExternalId)
          if (!ast) {
            missing.add(id)
            continue
          }
          const metadata = syncModule.getVersion(ast).mutableNodeMetadata()
          applyNodeMetadataFromFile(metadata, meta)
        }
        for (const [id, meta] of widgetMeta) {
          if (typeof id !== 'string') continue
          const ast = externalIdToAst.get(id as ExternalId)
          if (!ast) {
            missing.add(id)
            continue
          }
          const widgetsMetadata = syncModule.getVersion(ast).mutableWidgetsMetadata()
          for (const [widgetKey, widgetMeta] of Object.entries(meta)) {
            widgetsMetadata.set(widgetKey, widgetMeta)
          }
        }
      }

      this.syncedCode = code
      this.syncedIdMap = unsyncedIdMap ? null : idMapJson
      this.syncedContent = content
      this.syncedVersion = version
      this.syncedMeta = metadata
      this.syncedMetaJson = metadataJson
    }, 'file')
    if (unsyncedIdMap)
      this.sendLsUpdate(
        contentsReceived,
        this.syncedCode ?? undefined,
        unsyncedIdMap,
        this.syncedMeta && getIdMapToPersist(unsyncedIdMap, this.syncedMeta.ide),
        this.syncedMeta?.ide,
      )
  }

  /** Close the file in the Language Server. */
  async close(): Promise<void> {
    this.queuedAction = LsAction.Close
    switch (this.state) {
      case LsSyncState.Disposed:
      case LsSyncState.Closed: {
        return
      }
      case LsSyncState.Closing: {
        await this.lastAction
        return
      }
      case LsSyncState.Opening:
      case LsSyncState.WritingFile:
      case LsSyncState.Reloading: {
        await this.lastAction
        if (this.queuedAction === LsAction.Close) {
          await this.close()
        }
        return
      }
      case LsSyncState.CapabilityError:
      case LsSyncState.WriteError:
      case LsSyncState.Synchronized: {
        this.setState(LsSyncState.Closing)
        const promise = this.ls.closeTextFile(this.path)
        const state = this.state
        this.setLastAction(promise.catch(() => this.setState(state)))
        await promise
        this.setState(LsSyncState.Closed)
        return
      }
      default: {
        assertNever(this.state)
      }
    }
  }

  /** Read the file again from the Language Server. */
  async reload(): Promise<Result<void>> {
    return await withContext(
      () => `When reloading module ${this.path}`,
      async () => {
        this.queuedAction = LsAction.Reload
        switch (this.state) {
          case LsSyncState.Opening:
          case LsSyncState.Disposed:
          case LsSyncState.Closed:
          case LsSyncState.Closing: {
            return Ok()
          }
          case LsSyncState.Reloading: {
            await this.lastAction
            return Ok()
          }
          case LsSyncState.WritingFile: {
            await this.lastAction
            if (this.queuedAction === LsAction.Reload) return await this.reload()
            return Ok()
          }
          case LsSyncState.Synchronized: {
            return this.withState(LsSyncState.Reloading, async () => {
              const promise = this.ls.readFile(this.path)
              this.setLastAction(promise)
              const contents = await promise
              if (!contents.ok) return contents
              const checksum = computeTextChecksum(contents.value.contents)
              this.syncFileContents(contents.value.contents, checksum)
              await this.recordDiskTime()
              return Ok()
            })
          }
          case LsSyncState.CapabilityError:
          case LsSyncState.WriteError: {
            return this.withState(LsSyncState.Reloading, async () => {
              const path = this.path.segments.join('/')
              const reloading = this.ls.closeTextFile(this.path).then(async (closing) => {
                if (!closing.ok) closing.error.log('Could not close file after write error:')
                return exponentialBackoff(
                  async (): Promise<Result<response.OpenTextFile>> => {
                    const result = await this.ls.openTextFile(this.path)
                    if (!result.ok) return result
                    if (!result.value.writeCapability) {
                      return Err(
                        `Could not acquire write capability for module '${this.path.segments.join(
                          '/',
                        )}'`,
                      )
                    }
                    return result
                  },
                  printingCallbacks(
                    `opened file '${path}' for writing`,
                    `open file '${path}' for writing`,
                  ),
                )
              })

              this.setLastAction(reloading)
              const result = await reloading
              if (!result.ok) return result
              this.syncFileContents(result.value.content, result.value.currentVersion)
              await this.recordDiskTime()
              return Ok()
            })
          }
          default: {
            assertNever(this.state)
          }
        }
      },
    )
  }

  /**
   * Remember the file's modification time, as it is after a write or a read this session knows.
   * Never throws: a time it cannot read stays as it was (a later flush then refuses).
   */
  async recordDiskTime(): Promise<void> {
    try {
      const info = await this.ls.fileInfo(this.path)
      if (info.ok) this.diskTime = info.value.attributes.lastModifiedTime
    } catch (error) {
      console.warn(`Could not read the modification time of ${this.path.segments.join('/')}`, error)
    }
  }

  /**
   * Write the module to disk once the shared doc covers `wanted` (the GUI's state vector and delete
   * set) and the covered edits have reached the Language Server, all before `deadline` (a
   * `Date.now()` time), the Language Server's requests included.
   *
   * Refuses, writing nothing (so the Language Server's pending auto-save is untouched), when the
   * edits do not arrive in time, when the module is not in sync, when the Language Server rejected
   * an edit while the flush waited (the module then reloads from disk, dropping it), or when the
   * file changed on disk since this session last wrote or read it. A save that fails is reported
   * and tried once more after {@link SAVE_RETRY_MS}.
   */
  async flush(wanted: ModuleState, deadline: number): Promise<Result<void>> {
    const where = this.path.segments.join('/')
    const dropped = this.droppedEdits
    const droppedAnEdit = () =>
      this.droppedEdits !== dropped ?
        Err(`An edit to ${where} could not be applied by the Language Server, so it was not saved.`)
      : null
    if (!(await this.waitForCover(wanted, deadline)))
      return Err(`The last edits to ${where} did not arrive.`)
    let synced = await this.waitForSync(where, deadline)
    if (this.retryUnsentEdits()) synced = await this.waitForSync(where, deadline)
    if (!synced.ok) return synced
    const droppedBefore = droppedAnEdit()
    if (droppedBefore) return droppedBefore
    const unchanged = await this.diskUnchanged(where, deadline)
    if (!unchanged.ok) return unchanged
    // Edits made during the check reach the Language Server before the version is read, so that the
    // save names the buffer's current version.
    const resynced = await this.waitForSync(where, deadline)
    if (!resynced.ok) return resynced
    const droppedAfter = droppedAnEdit()
    if (droppedAfter) return droppedAfter
    const version = this.syncedVersion
    if (version == null) return Err(`${where} is not in sync with the Language Server.`)
    const saved = await beforeDeadline(this.ls.saveTextFile(this.path, version), deadline)
    // No retry: the save may still be carried out.
    if (saved == null) return Err(`The Language Server did not save ${where} in time.`)
    if (!saved.ok) {
      this.retrySave(version)
      // `LsRpcError.toString` names the request and the Language Server's own message.
      return Err(`Could not save ${where}: ${saved.error.payload}`)
    }
    // Bounded too; if it is late, it still lands, and a `text/autoSave` would record the time as well.
    await beforeDeadline(this.recordDiskTime(), deadline)
    return Ok()
  }

  /** Wait, until `deadline`, for the shared doc to contain everything `wanted` describes. */
  private waitForCover(wanted: ModuleState, deadline: number): Promise<boolean> {
    if (moduleStateCovers(this.sharedDoc, wanted)) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (covered: boolean) => {
        clearTimeout(timer)
        this.sharedDoc.off('update', onUpdate)
        resolve(covered)
      }
      // Registered after the constructor's own listener, so the update is already queued for the
      // Language Server (`updateToApply`) when this sees it.
      const onUpdate = () => {
        if (moduleStateCovers(this.sharedDoc, wanted)) done(true)
      }
      const timer = setTimeout(() => done(false), Math.max(0, deadline - Date.now()))
      this.sharedDoc.on('update', onUpdate)
    })
  }

  /** Wait, until `deadline`, for every queued edit to have reached the Language Server. */
  private async waitForSync(where: string, deadline: number): Promise<Result<void>> {
    while (this.updateToApply != null || !this.inState(LsSyncState.Synchronized)) {
      if (
        this.inState(
          LsSyncState.Closed,
          LsSyncState.Closing,
          LsSyncState.Disposed,
          LsSyncState.WriteError,
          LsSyncState.CapabilityError,
        )
      )
        return Err(`${where} is not in sync with the Language Server.`)
      const left = deadline - Date.now()
      if (left <= 0) return Err(`${where} did not reach the Language Server in time.`)
      this.trySyncRemoteUpdates()
      // Always a timer: the last action may be done while what was started after it is not, and an
      // update that could not be applied waits for no action. Without a pause, trying again would
      // leave nothing else a turn.
      await sleep(Math.min(25, left))
    }
    if (this.hasUnsentEdits) return Err(`The last edits to ${where} could not be written as text.`)
    return Ok()
  }

  /**
   * Whether the file's modification time is still the one this session last saw. A mismatch is
   * checked again after {@link DISK_RECHECK_MS} (or at the deadline, if sooner), so that a
   * `text/autoSave` already on its way does not count as an outside change.
   */
  private async diskUnchanged(where: string, deadline: number): Promise<Result<void>> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const info = await beforeDeadline(this.ls.fileInfo(this.path), deadline)
      if (info == null) return Err(`The Language Server did not describe ${where} in time.`)
      if (
        info.ok &&
        this.diskTime != null &&
        info.value.attributes.lastModifiedTime === this.diskTime
      )
        return Ok()
      if (attempt === 0) {
        const wait = Math.min(ModulePersistence.DISK_RECHECK_MS, deadline - Date.now())
        if (wait <= 0) break
        await sleep(wait)
      }
    }
    return Err(`${where} was changed on disk.`)
  }

  /** Try a failed save once more, unless the module has moved on (its own auto-save covers that). */
  private retrySave(version: Checksum) {
    setTimeout(() => {
      if (this.syncedVersion !== version || !this.inState(LsSyncState.Synchronized)) return
      void this.ls.saveTextFile(this.path, version).then((result) => {
        if (result.ok) void this.recordDiskTime()
        else result.error.log(`Could not save ${this.path.segments.join('/')} again`)
      })
    }, ModulePersistence.SAVE_RETRY_MS)
  }

  /**
   * Stop syncing, and close the file in the Language Server. Edits that are not sent by now are not
   * sent: an edit makes the Language Server save its text as the file is closed, and after a change
   * of the file on disk it writes over the newer file then. It takes the time of that change for that
   * of its own last save (`FileEvent` in `CollaborativeBuffer.scala`), so the check before the save
   * finds nothing changed.
   */
  async dispose(): Promise<void> {
    try {
      this.cleanup()
      const alreadyClosed = this.inState(LsSyncState.Closing, LsSyncState.Closed)
      this.setState(LsSyncState.Disposed)
      if (alreadyClosed) return Promise.resolve()
      const closing = await this.ls.closeTextFile(this.path)
      if (!closing.ok) {
        closing.error.log(`Closing text file ${this.path}`)
      }
    } finally {
      this.ls.release()
    }
  }
}

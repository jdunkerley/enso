import createDebug from 'debug'
import { Err, Ok, withContext, type Result } from 'enso-common/src/utilities/data/result'
import * as json from 'lib0/json'
import * as map from 'lib0/map'
import { ObservableV2 } from 'lib0/observable'
import * as zlib from 'node:zlib'
import { YjsChannel, type YjsChannelServer } from 'ydoc-channel'
import * as Ast from 'ydoc-shared/ast'
import { astCount } from 'ydoc-shared/ast'
import {
  applyNumberedChange,
  forgetAnswers,
  guiUpdateReader,
  nextChange,
  type GuiUpdate,
} from 'ydoc-shared/changesSeen'
import { combineFileParts, splitFileContents, type EnsoFileParts } from 'ydoc-shared/ensoFile'
import {
  ErrorCode,
  LanguageServer,
  LsRpcError,
  RemoteRpcError,
  computeTextChecksum,
} from 'ydoc-shared/languageServer'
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
import { GuiState, isOnlyAnswers, mergeOutsideChange } from './outsideChange'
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
      const mod = new ModulePersistence(this.ls, path, wsDoc)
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

/** Change `module`, which has a root, to have the text `code`. */
function syncToMergedCode(module: Ast.MutableModule, code: string) {
  const edit = module.edit()
  edit.getVersion(module.root()!).syncToCode(code)
  const root = edit.root()
  if (root instanceof Ast.BodyBlock) Ast.repair(root, edit)
  module.applyEdit(edit)
}

/** The code of an error that the Language Server answered a request with. */
function errorCode(error: unknown): number | undefined {
  const cause = error instanceof LsRpcError ? error.cause : undefined
  return cause instanceof RemoteRpcError ? cause.code : undefined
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
  /** The GUI's updates that this copy does not have yet, in their order. */
  private updatesToApply: GuiUpdate[] = []
  private isApplyingUpdates = false
  syncedCode: string | null = null
  syncedIdMap: string | null = null
  syncedMetaJson: string | null = null
  syncedContent: string | null = null
  syncedVersion: Checksum | null = null
  syncedMeta: fileFormat.Metadata = fileFormat.tryParseMetadataOrFallback(null)
  queuedAction: LsAction | null = null
  /** Whether the file may have changed since the last request for its contents. */
  private isOutdated = false
  /** How many edits in a row the Language Server rejected. */
  private rejectedInARow = 0
  /**
   * Whether the unsent edits wait for something to change before they are sent again: the Language
   * Server rejected them too often (Note [A Rejected Edit Is Sent Again]).
   */
  private isSendingPaused = false
  /**
   * Whether edits are in this copy of the module that the Language Server does not have: they could
   * not be turned into an edit of the file, or it rejected them. They are sent with the next edit, or
   * when the file is read again; until then, nothing may be reported as saved.
   */
  hasUnsentEdits = false
  /**
   * The last contents that this copy and the Language Server had in common: what the unsent edits
   * were made to.
   */
  private commonContent: string | null = null
  /**
   * The module as the GUI has it, while changes of the file are on their way to it (Note [Edits Made
   * Before The GUI Got A Change]).
   */
  private guiState: GuiState | undefined
  /** The clients that say which changes they have. */
  private readonly tellingClients = new Set<unknown>()
  /** When the GUI's next edits may be merged, while it is behind, and the timer that does it. */
  private nextMergeTime = 0
  private mergeTimer: ReturnType<typeof setTimeout> | undefined
  private guiStateTimer: ReturnType<typeof setTimeout> | undefined
  cleanup = (): void => {}
  /** Changes made here are not passed on to the GUIs any more. */
  private stopPassingOn = (): void => {}
  private readonly wsDoc: WSSharedDoc
  private readonly sharedDoc: Y.Doc
  private readonly readGuiUpdate: (update: Uint8Array) => GuiUpdate

  /**
   * The whole time a flush may take, from the request: waiting for the GUI's edits to arrive and to
   * reach the Language Server, and the Language Server's requests.
   */
  static FLUSH_DEADLINE_MS = FLUSH_DEADLINE_MS
  /** After a failed save, when it is tried again (the engine's own auto-save delay). */
  static SAVE_RETRY_MS = 6_000
  /** How long the end of a session waits for edits that are on their way to the Language Server. */
  static DISPOSE_DEADLINE_MS = 3_000
  /** After so many rejections in a row the edits wait until something changes. */
  static MAX_REJECTIONS = 3

  /** Keep the module at `path` in sync between `wsDoc` (the GUI's) and the Language Server. */
  constructor(ls: LanguageServer, path: Path, wsDoc: WSSharedDoc) {
    super()
    this.ls = ls
    this.path = path
    this.wsDoc = wsDoc
    const sharedDoc = (this.sharedDoc = wsDoc.doc)
    this.readGuiUpdate = guiUpdateReader(sharedDoc)

    const onRemoteUpdate = this.queueRemoteUpdate.bind(this)
    const onLocalUpdate = (update: Uint8Array, origin: unknown) => {
      // The file's changes, and the repair of a tree they were merged into (Note [One Owner For
      // Each Node] in `ydoc-shared/ast/ownership.ts`).
      if (origin !== 'file' && origin !== 'treeRepair') return
      this.askGuiState((guiState) => guiState.addChange(update, nextChange(sharedDoc)))
      this.dropGuiStateInTime()
      applyNumberedChange(sharedDoc, update, this)
    }
    const onFileModified = this.handleFileModified.bind(this)
    const onFileRemoved = this.handleFileRemoved.bind(this)
    const onTransportClosed = () => this.setState(LsSyncState.Closed)
    this.doc.ydoc.on('update', onLocalUpdate)
    sharedDoc.on('update', onRemoteUpdate)
    // Note [Edits Made Before The GUI Got A Change]
    sharedDoc.gcFilter = () => this.guiState == null
    this.ls.retain()
    this.ls.on('text/fileModifiedOnDisk', onFileModified)
    this.ls.on('file/rootRemoved', onFileRemoved)
    this.ls.on('transport/closed', onTransportClosed)
    this.stopPassingOn = () => {
      this.doc.ydoc.off('update', onLocalUpdate)
      clearTimeout(this.guiStateTimer)
    }
    this.cleanup = () => {
      clearTimeout(this.mergeTimer)
      sharedDoc.off('update', onRemoteUpdate)
      sharedDoc.gcFilter = () => true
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
   * A state that the callback set itself (it sent an edit) stays.
   */
  private withState(
    state: LsSyncState,
    callback: () => Promise<Result<void>>,
  ): Promise<Result<void>> {
    const previous = this.state
    this.setState(state)
    const run = async () => {
      let result: Result<void>
      try {
        result = await callback()
      } catch (error) {
        console.error(error)
        result = Err(`Unexpected error: ${error}`)
      }
      if (this.state === state) this.setState(result.ok ? LsSyncState.Synchronized : previous)
      return result
    }
    // The whole of it: who waits for the last action must not go on in the middle of this one.
    return this.setLastAction(run())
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
              this.isOutdated = false
              const result = await this.ls.openTextFile(this.path)
              if (!result.ok) return result
              if (!result.value.writeCapability) {
                this.setState(LsSyncState.CapabilityError)
                return Err(
                  `Could not acquire write capability for module '${this.path.segments.join('/')}'`,
                )
              }
              await this.syncFileContents(result.value.content, result.value.currentVersion)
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
    const guiUpdate = this.readGuiUpdate(update)
    const client = this.wsDoc.clientOf(origin)
    this.wsDoc.clients.add(client)
    if (guiUpdate.answers.length > 0) this.tellingClients.add(client)
    this.updatesToApply.push(guiUpdate)
    if (!isOnlyAnswers(guiUpdate)) this.isSendingPaused = false
    this.trySyncRemoteUpdates()
  }

  /**
   * Send the queued updates to the Language Server, if it is in sync. While merging them takes long,
   * some are left to be merged together, unless `isUrgent`.
   */
  trySyncRemoteUpdates(isUrgent = false): void {
    // A GUI without a connection between can answer a change before the edit that led to it is done
    // with: then `applyWaitingUpdates` comes to the answer by itself.
    if (this.updatesToApply.length === 0 || this.isApplyingUpdates) return
    // apply updates to the ls-representation doc if we are already in sync with the LS.
    if (!this.inState(LsSyncState.Synchronized)) return
    const wait = this.nextMergeTime - Date.now()
    if (this.guiState != null && wait > 0 && !isUrgent) {
      this.mergeTimer ??= setTimeout(() => {
        this.mergeTimer = undefined
        this.trySyncRemoteUpdates()
      }, wait)
      return
    }
    try {
      const moduleUpdate = this.applyWaitingUpdates()
      if (moduleUpdate || (this.hasUnsentEdits && !this.isSendingPaused))
        void this.writeEdits(moduleUpdate)
    } catch (error) {
      // Not thrown on: this runs in an `update` event of the shared doc, and Yjs emits no event of
      // a doc again after a listener threw, so no later edit would be saved or passed on.
      this.hasUnsentEdits = true
      console.error(`Could not save the last edits to ${this.path.segments.join('/')}:`, error)
    }
  }

  /**
   * Apply the GUI's updates to this copy. Those that cannot be, and the ones after them, stay.
   * Returns nothing if there is nothing to send: the GUI only said which changes it has.
   */
  private applyWaitingUpdates(): Ast.ModuleUpdate | undefined {
    let moduleUpdate: Ast.ModuleUpdate | undefined
    this.isApplyingUpdates = true
    try {
      while (this.updatesToApply.length > 0) {
        const waiting =
          this.askGuiState((guiState) => guiState.countMadeTogether(this.updatesToApply)) ??
          this.updatesToApply.length
        const updates = this.updatesToApply.slice(0, waiting)
        const applied = this.applyRemoteUpdates(updates)
        this.updatesToApply.splice(0, waiting)
        forgetAnswers(this.doc.ydoc)
        if (updates.every(isOnlyAnswers)) continue
        // `moduleUpdate` describes only the last.
        if (moduleUpdate) this.hasUnsentEdits = true
        moduleUpdate = applied
      }
    } finally {
      this.isApplyingUpdates = false
    }
    return moduleUpdate
  }

  /**
   * Send what `moduleUpdate` changed, and any edits not sent before, to the Language Server. The
   * promise settles when it has answered, and any rejection was dealt with.
   */
  private writeEdits(moduleUpdate: Ast.ModuleUpdate | undefined): Promise<unknown> | undefined {
    if (this.syncedContent == null) return
    const synced = splitFileContents(this.syncedContent)
    const { newCode, newIdMap, newPersistedIdMap, newMetadata } = applyDocumentUpdates(
      this.doc,
      synced,
      moduleUpdate,
      this.hasUnsentEdits,
    )
    const sent = this.sendLsUpdate(synced, newCode, newIdMap, newPersistedIdMap, newMetadata)
    this.hasUnsentEdits = false
    return sent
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

    // The code can be empty.
    const newSnapshot =
      newCode != null ? { snapshot: ModulePersistence.encodeCodeSnapshot(newCode) } : undefined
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
    if (newCode != null) edits.push(...applyDiffAsTextEdits(0, synced.code, newCode))
    if (newIdMap || newMetadata || newSnapshot) {
      const oldMetaContent = this.syncedContent.slice(synced.code.length)
      const metaContent = newContent.slice(code.length)
      // Where the code ends: that can be in the middle of a line.
      const metaStartLine = (code.match(/\n/g) ?? []).length
      const metaStartColumn = code.length - (code.lastIndexOf('\n') + 1)
      edits.push(
        ...applyDiffAsTextEdits(metaStartLine, oldMetaContent, metaContent, metaStartColumn),
      )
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
    const promise = apply.then(
      (result) => {
        if (!result.ok) return this.handleRejectedEdit(result.error.payload)
        this.rejectedInARow = 0
        this.syncedContent = newContent
        this.commonContent = newContent
        this.syncedVersion = newVersion
        if (newMetadata) this.syncedMeta.ide = newMetadata
        if (newSnapshot) this.syncedMeta.ide.snapshot = newSnapshot.snapshot
        if (newCode != null) this.syncedCode = newCode
        if (newIdMapToPersistJson) this.syncedIdMap = newIdMapToPersistJson
        if (newMetadataJson) this.syncedMetaJson = newMetadataJson
        this.setState(LsSyncState.Synchronized)
      },
      (error) => this.handleRejectedEdit(error),
    )
    this.setLastAction(promise)
    return promise
  }

  /* Note [A Rejected Edit Is Sent Again]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The Language Server rejects an edit made to another version of the file than it has. That is
   * what happens when it took in a change that another program made (`CollaborativeBuffer.scala`,
   * Note [Taking In An Outside Change]) while the edit was on its way.
   *
   * The rejected edit is in this copy of the module, and in the GUI. So the file is read again, and
   * its contents are merged with that copy (`syncFileContents`): both started from `commonContent`.
   * The result is sent as an edit of the new version. Without the merge, taking over the contents
   * of the file would take back what the user typed.
   *
   * The file's contents are read from the open file if only the version was wrong, and the file is
   * closed and opened again after any other error.
   *
   * If an edit is rejected over and over (`MAX_REJECTIONS`), the cause is not another version. It
   * stays in this copy and in the GUI, merged with the file like any other, but it is not sent again
   * before something changes: the next edit, a change of the file, a flush, the end of the session.
   * Each of these allows as many rejections again. Until the edit is in the file, a flush refuses.
   */
  private async handleRejectedEdit(error: unknown): Promise<Result<void>> {
    console.error('Could not apply edit:', error)
    if (this.inState(LsSyncState.Disposed, LsSyncState.Closed)) return Ok()
    this.hasUnsentEdits = true
    this.rejectedInARow += 1
    if (this.rejectedInARow >= ModulePersistence.MAX_REJECTIONS) {
      console.error(`The last edits to ${this.path.segments.join('/')} are not in the file.`)
      this.rejectedInARow = 0
      this.isSendingPaused = true
    }
    this.setState(LsSyncState.WriteError)
    this.syncedContent = null
    this.syncedVersion = null
    this.syncedCode = null
    this.syncedIdMap = null
    this.syncedMetaJson = null
    if (errorCode(error) === ErrorCode.INVALID_VERSION) {
      const reread = await this.withState(LsSyncState.Reloading, () => this.readAgain())
      if (reread.ok) return reread
    }
    return this.readFile()
  }

  /* Note [Edits Made Before The GUI Got A Change]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A change of the file takes a moment to get to the GUI. An edit that a person makes before that
   * is concurrent with the change, and of two concurrent edits of one block Yjs keeps only one: the
   * line just typed was gone from the block, or the lines of the file were (#1079).
   *
   * So `guiState` is the module as the GUI has it, from the change on. The GUI says which changes it
   * has (Note [The GUI Says Which Changes It Has] in `ydoc-shared/src/changesSeen.ts`), as long as
   * it is the only one that was ever connected (`isTold`). If one was
   * missing, what an edit did to the text of `guiState` is merged with the text here, as with every
   * other outside change, and the tree is corrected if merging it with Yjs gave another text. A
   * correction is a change that the GUI has to get, too, so a person who types on needs one after
   * another.
   *
   * What the edit that lost had written is deleted in the shared doc, which would forget it before
   * it even reports the update. While there is a `guiState`, it keeps what is deleted (`gcFilter`).
   *
   * A correction syncs the whole module to its new text, some 1 ms for each line. As long as one
   * took, the next edits wait (`nextMergeTime`), and are merged together.
   *
   * The GUI repairs a tree that a change broke, too, and sends the repair. Nobody typed that, and it
   * is told from an edit by its client id (`clientIds.ts`): it changes `guiState`, not the text here.
   *
   * What this cannot do:
   * - the edits of two GUIs are taken for those of one, and what they have is guessed;
   * - an edit that the GUI began before it got a change, and applied after it (one that waited for
   *   something), is taken for one made with the change;
   * - for a client that does not say which changes it has, that is guessed from what its edits build
   *   on. A line that is typed on just when a correction of it arrives can be garbled then.
   * `guiFuzz.test.ts` measures how often it goes wrong.
   */
  private applyRemoteUpdates(guiUpdates: readonly GuiUpdate[]): Ast.ModuleUpdate | undefined {
    const start = Date.now()
    const module = new Ast.MutableModule(this.doc.ydoc)
    if (this.guiState?.isUpToDate) this.dropGuiState()
    const edits = this.askGuiState((guiState) => guiState.applyEdits(guiUpdates))
    try {
      const before = edits?.length ? module.root()?.code() : undefined
      const updates = guiUpdates.map(({ update }) => update)
      const moduleUpdate = module.applyUpdate(Y.mergeUpdates(updates), 'remote')
      const root = module.root()
      if (edits == null || before == null || root == null) return moduleUpdate
      const merged = edits.reduce(
        (text, { base, edited }) => mergeOutsideChange(base, text, edited),
        before,
      )
      if (root.code() === merged) return moduleUpdate
      this.doc.ydoc.transact(() => syncToMergedCode(module, merged), 'file')
      this.hasUnsentEdits = true
      const end = Date.now()
      this.nextMergeTime = end + (end - start)
      return moduleUpdate
    } catch (error) {
      // The updates stay in the queue, and `guiState` has them already: another time, they would
      // look like edits that change nothing.
      this.dropGuiState()
      throw error
    }
  }

  /**
   * Whether all edits are by one client, which says which changes it has. `guiState` cannot follow
   * more than one: an answer of one says nothing of another's edits.
   */
  private isTold(): boolean {
    const [client, ...others] = this.wsDoc.clients
    return others.length === 0 && this.tellingClients.has(client)
  }

  /** What `ask` returns, or `undefined` if the GUI has every change, or cannot be followed. */
  private askGuiState<T>(ask: (guiState: GuiState) => T): T | undefined {
    if (this.guiState == null) return undefined
    try {
      return ask(this.guiState)
    } catch (error) {
      console.warn('Cannot tell what the GUI has of the module:', error)
      this.dropGuiState()
    }
  }

  private dropGuiState() {
    this.guiState = undefined
    clearTimeout(this.guiStateTimer)
  }

  /** `guiState` is a copy of the module, which nobody needs once the GUI has every change. */
  private dropGuiStateInTime() {
    clearTimeout(this.guiStateTimer)
    if (this.guiState == null || this.guiState.tells) return
    this.guiStateTimer = setTimeout(() => {
      // Edits that came in time are looked at first.
      if (this.updatesToApply.length === 0) this.askGuiState((guiState) => guiState.dropExpired())
      if (this.guiState?.isUpToDate) this.dropGuiState()
      else this.dropGuiStateInTime()
    }, this.guiState.msUntilUpToDate + 10)
  }

  /**
   * Put the edits that wait for the Language Server into this copy of the module, before the contents
   * of the file are: merged as text they are all kept, whereas of two concurrent edits of one block
   * of the tree only one would be.
   */
  private takeWaitingEdits() {
    if (this.updatesToApply.length === 0 || this.commonContent == null) return
    const isEdited = !this.updatesToApply.every(isOnlyAnswers)
    try {
      this.applyWaitingUpdates()
      if (isEdited) this.hasUnsentEdits = true
    } catch (error) {
      // It stays in the queue: `trySyncRemoteUpdates` tries again, and reports it.
      console.warn(`Could not apply the last edits to ${this.path.segments.join('/')} yet:`, error)
    }
  }

  /**
   * Take over the contents of the file, as the Language Server has them. Edits that it does not have
   * are kept, and sent to it (Note [A Rejected Edit Is Sent Again]).
   */
  private async syncFileContents(content: string, version: Checksum): Promise<void> {
    if (content === this.syncedContent) {
      if (this.hasUnsentEdits && !this.isSendingPaused) await this.trySendUnsentEdits()
      return
    }
    this.takeWaitingEdits()
    const contentsReceived = splitFileContents(content)
    const common =
      this.hasUnsentEdits && this.commonContent != null ?
        splitFileContents(this.commonContent)
      : undefined
    let isMerged = false
    if (
      this.commonContent != null &&
      splitFileContents(this.commonContent).code !== contentsReceived.code
    )
      this.guiState ??= new GuiState(this.doc.ydoc, () => this.isTold())
    let unsyncedIdMap: IdMap | undefined
    this.doc.ydoc.transact(() => {
      const { code, idMapJson, metadataJson } = contentsReceived
      const metadata = fileFormat.tryParseMetadataOrFallback(metadataJson)
      const nodeMeta = Object.entries(metadata.ide.node)
      const widgetMeta = Object.entries(metadata.ide.widget ?? {})

      let parsedSpans
      let parsedIdMap
      const syncModule = new Ast.MutableModule(this.doc.ydoc)
      const editedRoot = common && syncModule.root()
      let commonMeta: fileFormat.IdeMetadata | undefined
      if (common && editedRoot) {
        isMerged = true
        commonMeta = fileFormat.tryParseMetadataOrFallback(common.metadataJson).ide
        const ours = editedRoot.code()
        const merged = mergeOutsideChange(common.code, code, ours)
        if (merged !== ours) syncToMergedCode(syncModule, merged)
      } else if (code !== this.syncedCode) {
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
      // The id map belongs to the code of the file. After a merge the nodes keep the ids they have.
      if (!isMerged && (code !== this.syncedCode || idMapJson !== this.syncedIdMap) && idMapJson) {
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
        // After a merge, only what changed in the file: the rest may be older than our edits.
        const isNew = (meta: object, old: object | undefined) =>
          !isMerged || JSON.stringify(meta) !== JSON.stringify(old)
        for (const [id, meta] of nodeMeta) {
          if (typeof id !== 'string' || !isNew(meta, commonMeta?.node[id])) continue
          const ast = externalIdToAst.get(id as ExternalId)
          if (!ast) {
            missing.add(id)
            continue
          }
          const metadata = syncModule.getVersion(ast).mutableNodeMetadata()
          applyNodeMetadataFromFile(metadata, meta)
        }
        for (const [id, meta] of widgetMeta) {
          if (typeof id !== 'string' || !isNew(meta, commonMeta?.widget?.[id])) continue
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
      this.commonContent = content
      this.syncedVersion = version
      this.syncedMeta = metadata
      this.syncedMetaJson = metadataJson
    }, 'file')
    if (isMerged) {
      if (!this.isSendingPaused) await this.writeEdits(undefined)
    } else if (unsyncedIdMap)
      await this.sendLsUpdate(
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

  /** Read the file again from the Language Server, because it may have changed. */
  reload(): Promise<Result<void>> {
    this.isOutdated = true
    this.isSendingPaused = false
    return this.readFile()
  }

  private async readFile(): Promise<Result<void>> {
    return await withContext(
      () => `When reloading module ${this.path}`,
      async () => {
        this.queuedAction = LsAction.Reload
        switch (this.state) {
          case LsSyncState.Disposed:
          case LsSyncState.Closed:
          case LsSyncState.Closing: {
            return Ok()
          }
          case LsSyncState.Opening:
          case LsSyncState.Reloading: {
            await this.lastAction
            // What is being read may be from before the change that this call is about.
            return this.isOutdated ? await this.readFile() : Ok()
          }
          case LsSyncState.WritingFile: {
            await this.lastAction
            if (this.queuedAction === LsAction.Reload) return await this.readFile()
            return Ok()
          }
          case LsSyncState.Synchronized: {
            return this.withState(LsSyncState.Reloading, () => this.readAgain())
          }
          case LsSyncState.CapabilityError:
          case LsSyncState.WriteError: {
            return this.withState(LsSyncState.Reloading, async () => {
              this.isOutdated = false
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

              const result = await reloading
              if (!result.ok) return result
              await this.syncFileContents(result.value.content, result.value.currentVersion)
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

  /** Take over the contents that the Language Server has of the open file. */
  private async readAgain(): Promise<Result<void>> {
    this.isOutdated = false
    const contents = await this.ls.readFile(this.path)
    if (!contents.ok) return contents
    const checksum = computeTextChecksum(contents.value.contents)
    await this.syncFileContents(contents.value.contents, checksum)
    return Ok()
  }

  /**
   * Write the module to disk once the shared doc covers `wanted` (the GUI's state vector and delete
   * set) and the covered edits have reached the Language Server, all before `deadline` (a
   * `Date.now()` time), the Language Server's requests included.
   *
   * Refuses when the edits do not arrive in time, or when the module is not in sync or has edits that
   * the Language Server does not take. The Language Server writes nothing over a change that another
   * program made to the file: it merges the change, and the merged contents are saved, once. A save
   * that fails is reported and tried once more after {@link SAVE_RETRY_MS}.
   */
  async flush(wanted: ModuleState, deadline: number): Promise<Result<void>> {
    const where = this.path.segments.join('/')
    if (!(await this.waitForCover(wanted, deadline)))
      return Err(`The last edits to ${where} did not arrive.`)
    for (let isSecondTry = false; ; isSecondTry = true) {
      const sent = await this.sendAllEdits(where, deadline)
      if (!sent.ok) return sent
      const version = this.syncedVersion
      if (version == null) return Err(`${where} is not in sync with the Language Server.`)
      const saved = await beforeDeadline(this.ls.saveTextFile(this.path, version), deadline)
      // No retry: the save may still be carried out.
      if (saved == null) return Err(`The Language Server did not save ${where} in time.`)
      if (saved.ok) return Ok()
      const code = errorCode(saved.error.payload)
      const isOutdated =
        code === ErrorCode.FILE_MODIFIED_ON_DISK || code === ErrorCode.INVALID_VERSION
      if (isOutdated && !isSecondTry) {
        // Answered with the merged contents, once the Language Server has them.
        await beforeDeadline(this.reload(), deadline)
        continue
      }
      this.retrySave(version)
      // `LsRpcError.toString` names the request and the Language Server's own message.
      return Err(`Could not save ${where}: ${saved.error.payload}`)
    }
  }

  /**
   * Wait, until `deadline`, for every edit to have reached the Language Server. Those that it has not
   * taken before are sent once more.
   */
  private async sendAllEdits(where: string, deadline: number): Promise<Result<void>> {
    let synced = await this.waitForSync(where, deadline)
    if (synced.ok && this.hasUnsentEdits) {
      this.isSendingPaused = false
      void this.trySendUnsentEdits()
      synced = await this.waitForSync(where, deadline)
    }
    if (synced.ok && this.hasUnsentEdits)
      return Err(`The last edits to ${where} could not be written.`)
    return synced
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
      // Language Server (`updatesToApply`) when this sees it.
      const onUpdate = () => {
        if (moduleStateCovers(this.sharedDoc, wanted)) done(true)
      }
      const timer = setTimeout(() => done(false), Math.max(0, deadline - Date.now()))
      this.sharedDoc.on('update', onUpdate)
    })
  }

  /** Wait, until `deadline`, for the module to be in sync, with no edit waiting to be sent. */
  private async waitForSync(where: string, deadline: number): Promise<Result<void>> {
    while (this.updatesToApply.length > 0 || !this.inState(LsSyncState.Synchronized)) {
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
      this.trySyncRemoteUpdates(true)
      // Always a timer: the last action may be done while what was started after it is not, and an
      // update that could not be applied waits for no action. Without a pause, trying again would
      // leave nothing else a turn.
      await sleep(Math.min(25, left))
    }
    return Ok()
  }

  /** Try a failed save once more, unless the module has moved on (its own auto-save covers that). */
  private retrySave(version: Checksum) {
    setTimeout(() => {
      if (this.syncedVersion !== version || !this.inState(LsSyncState.Synchronized)) return
      void this.ls.saveTextFile(this.path, version).then((result) => {
        if (!result.ok) result.error.log(`Could not save ${this.path.segments.join('/')} again`)
      })
    }, ModulePersistence.SAVE_RETRY_MS)
  }

  /**
   * Stop syncing, and close the file in the Language Server, which saves it. Edits that are on their
   * way are waited for, up to {@link DISPOSE_DEADLINE_MS}: one that the Language Server rejects
   * meanwhile, for a change of the file, would be lost with this session.
   */
  async dispose(): Promise<void> {
    try {
      this.cleanup()
      this.isSendingPaused = false
      const deadline = Date.now() + ModulePersistence.DISPOSE_DEADLINE_MS
      while (this.isSending() && Date.now() < deadline) await sleep(10)
      // Not before: edits that waited until now may still have to be merged with a change.
      this.stopPassingOn()
      const alreadyClosed = this.inState(LsSyncState.Closing, LsSyncState.Closed)
      this.setState(LsSyncState.Disposed)
      if (alreadyClosed) return
      const closing = await this.ls.closeTextFile(this.path)
      if (!closing.ok) {
        closing.error.log(`Closing text file ${this.path}`)
      }
    } finally {
      this.ls.release()
    }
  }

  /** Whether edits are on their way to the Language Server, after starting any that can go. */
  private isSending(): boolean {
    if (this.inState(LsSyncState.Synchronized)) {
      if (this.updatesToApply.length > 0) this.trySyncRemoteUpdates(true)
      else if (this.hasUnsentEdits && !this.isSendingPaused) void this.trySendUnsentEdits()
    }
    return this.inState(LsSyncState.WritingFile, LsSyncState.Reloading)
  }

  /** Never throws. The promise is that of {@link writeEdits}. */
  private trySendUnsentEdits(): Promise<unknown> | undefined {
    try {
      return this.writeEdits(undefined)
    } catch (error) {
      console.error(`Could not save the last edits to ${this.path.segments.join('/')}:`, error)
    }
  }
}

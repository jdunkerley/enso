import {
  combineInfo,
  type ExpressionInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import type { ProjectNameStore } from '$/providers/openedProjects/projectNames'
import { assert } from '@/util/assert'
import { findDifferenceIndex } from '@/util/data/array'
import type { Opt } from '@/util/data/opt'
import {
  methodPointerEquals,
  stackItemsEqual,
  type ExplicitCall,
  type MethodPointer,
  type StackItem,
} from '@/util/methodPointer'
import { AsyncQueue, type AbortScope } from '@/util/net'
import { Err, Ok, ResultError, type Result } from 'enso-common/src/utilities/data/result'
import * as array from 'lib0/array'
import { ObservableV2 } from 'lib0/observable'
import { computed, reactive, ref, toValue, type ComputedRef, type WatchSource } from 'vue'
import {
  ErrorCode,
  LsRpcError,
  RemoteRpcError,
  type LanguageServer,
} from 'ydoc-shared/languageServer'
import type {
  CallSampleEntry,
  ContextId,
  Diagnostic,
  ExecutionEnvironment,
  ExpressionId,
  ExpressionUpdate,
  LSMethodPointer,
  StackItem as LSStackItem,
  VisualizationConfiguration as LSVisualizationConfiguration,
  UnavailableReason,
  Uuid,
} from 'ydoc-shared/languageServerTypes'
import { exponentialBackoff } from 'ydoc-shared/util/net'
import {
  Visualizations,
  newVisRequestId,
  type VisRequestId,
  type VisRequestPreprocessor,
  type VisualizationId,
  type VisualizationSlotSpec,
} from 'ydoc-shared/visualizations'
import type { DistributedProject, ExternalId } from 'ydoc-shared/yjsModel'

// This constant should be synchronized with EXECUTION_ENVIRONMENT constant in
// engine/runtime/src/main/java/org/enso/interpreter/EnsoLanguage.java
const DEFAULT_ENVIRONMENT: ExecutionEnvironment = 'Design'

export type VisualizationConfiguration = Omit<LSVisualizationConfiguration, 'expression'> & {
  /** An expression that creates a visualization. */
  expression: string | MethodPointer
}

export type NodeVisualizationConfiguration = Omit<
  VisualizationConfiguration,
  'executionContextId'
> & {
  expressionId: ExternalId
  /**
   * Which call's data a visualization of an expression in a function frame's body is for: the
   * frame's lambda and the revision at which its call was selected (see
   * `GraphDb.frameSampleKey`). Not sent anywhere; a new key gives a new slot, so the slot's
   * data is the data of the call shown, by construction.
   */
  sampleKey?: string
}

function visualizationConfigEqual(
  a: NodeVisualizationConfiguration,
  b: NodeVisualizationConfiguration,
): boolean {
  return (
    visualizationConfigPreprocessorEqual(a, b) &&
    (a.positionalArgumentsExpressions === b.positionalArgumentsExpressions ||
      (Array.isArray(a.positionalArgumentsExpressions) &&
        Array.isArray(b.positionalArgumentsExpressions) &&
        array.equalFlat(a.positionalArgumentsExpressions, b.positionalArgumentsExpressions)))
  )
}

/**
 * Same as {@link visualizationConfigEqual}, but ignores differences in
 * {@link NodeVisualizationConfiguration.positionalArgumentsExpressions}. A visualization of another
 * call (another {@link NodeVisualizationConfiguration.sampleKey}) is another visualization.
 */
export function visualizationConfigPreprocessorEqual(
  a: NodeVisualizationConfiguration,
  b: Opt<NodeVisualizationConfiguration>,
): boolean {
  return (
    b != null &&
    (a == b ||
      (a.visualizationModule === b.visualizationModule &&
        a.sampleKey === b.sampleKey &&
        (a.expression === b.expression ||
          (typeof a.expression === 'object' &&
            typeof b.expression === 'object' &&
            methodPointerEquals(a.expression, b.expression)))))
  )
}

/**
 * The configuration of a visualization of an expression in a function frame's body, given the
 * sample key of its node (`GraphDb.frameSampleKey`): the configuration itself when the node is not
 * in a frame's body (`undefined`), none while its frame has no sample to read (`null`: asking for
 * a slot would give the data of no call, or another call's), the configuration for the call the key
 * names otherwise. A slot is created per key, so the data in it is the data of the call shown.
 */
export function withSampleKey(
  config: NodeVisualizationConfiguration,
  sampleKey: string | null | undefined,
): NodeVisualizationConfiguration | undefined {
  if (sampleKey === undefined) return config
  return sampleKey === null ? undefined : { ...config, sampleKey }
}

/**
 * A visualization configuration, given the sample key of its expression (see {@link withSampleKey};
 * `keyOf` is read reactively). A configuration that is none stays none.
 */
export function keyedConfiguration(
  configuration: WatchSource<Opt<NodeVisualizationConfiguration>>,
  keyOf: () => (id: ExternalId) => string | null | undefined,
): ComputedRef<Opt<NodeVisualizationConfiguration>> {
  return computed(() => {
    const config = toValue(configuration)
    return config ? withSampleKey(config, keyOf()(config.expressionId)) : config
  })
}

type ExecutionContextState =
  | { status: 'not-created' }
  | {
      status: 'created'
      /**
       * Which request id (slot) is currently the authoritative in-flight one
       * for each visualization id. Set when a slot is written; cleared when
       * it is detached or superseded.
       */
      visualizationSlotByVisId: Map<Uuid, VisRequestId>
      /**
       * The config we currently believe the bridge/runtime is computing for
       * each visualization id. Used to decide whether a config change is a
       * no-op, a modify, or a detach+attach.
       */
      visualizations: Map<Uuid, NodeVisualizationConfiguration>
      /**
       * The revision of the call selections the language server last acknowledged for this context;
       * null while it has none.
       */
      callSampleRevision: number | null
      /**
       * The selections of the request the engine last acknowledged: what it holds. A new context
       * holds none (an empty map); `null` when the outcome of a request is not known (a timeout),
       * so that the next request is followed by a `recompute` that tells.
       */
      heldSelections: ReadonlyMap<ExternalId, number> | null
      /** The set the engine refused for good, normalised: it is not sent again unchanged. */
      refusedSelections: string | null
      stack: StackItem[]
      environment: ExecutionEnvironment
    }

type EntryPoint = Omit<ExplicitCall, 'type'>

type ExecutionContextNotification = {
  expressionUpdates(updates: ExpressionUpdate[]): void
  executionFailed(message: string): void
  executionComplete(): void
  /** A run began, and may write or not; said again when it comes to write. One end follows. */
  executionStarted(writes?: boolean): void
  /** The run has really ended, its updates sent. `wasStopped` also answers a Stop of nothing. */
  executionEnded(wasStopped: boolean): void
  executionStatus(diagnostics: Diagnostic[]): void
  newVisualizationConfiguration(configs: Set<Uuid>): void
  visualizationsConfigured(configs: Set<Uuid>): void
}

enum SyncStatus {
  NOT_SYNCED,
  QUEUED,
  CREATING,
  SYNCING,
  SYNCED,
}

/**
 * Execution Context
 *
 * This class represent an execution context created in the Language Server. It creates
 * it and pushes the initial frame upon construction.
 *
 * It hides the asynchronous nature of the language server. Each call is scheduled and
 * run only when the previous call is done.
 */
export class ExecutionContext extends ObservableV2<ExecutionContextNotification> {
  readonly id: ContextId = crypto.randomUUID() as ContextId
  private queue: AsyncQueue<ExecutionContextState>
  private syncStatus = SyncStatus.NOT_SYNCED
  /** See {@link isStackSynced}, and {@link hasRunStack}. */
  private hasStack = false
  private hasRun = false
  private clearScheduled = false
  private _desiredStack: StackItem[] = reactive([])
  private visualizationConfigs: Map<Uuid, NodeVisualizationConfiguration> = new Map()
  private _executionEnvironment: ExecutionEnvironment = 'Design'
  /** The call selected for each lambda: what the client wants sampled, a set sent as a whole. */
  private readonly desiredCallSamples = new Map<ExternalId, number>()
  /** The revision of {@link desiredCallSamples}: it changes with every change of the set. */
  private callSampleRevision = 0
  /** What is known of the lambdas in {@link desiredCallSamples}. */
  private readonly _frameSamples = reactive(new Map<ExternalId, FrameSample>())
  private callSampleFailureReported = false
  /** The set the engine refused, or that was given up on; and the same of the `recompute`. */
  private readonly _callSamplesNotReported = reactive<
    Partial<Record<CallSampleRequest, CallSamplesNotReported>>
  >({})
  /** The reason the set in `refusedSelections` was refused with, shown again when it is asked again. */
  private refusedReason = ''
  /**
   * The revision of the latest set, or `recompute`, that started a run which has not ended yet, as
   * far as is known: the run answers every selection made up to it. The engine runs only when a
   * selection is added or its call changes, not for a removal nor for selections it already held; a
   * selection that waits and was made later than this is answered by one `recompute`, which replays
   * the engine's stored entries under the new revision (a failed one is retried with the backoff of
   * the requests). `null` while no such run is known.
   */
  private callSampleRanAt: number | null = null
  /** The revision of the latest answer since a run last ended: that of the run ending next. */
  private callSampleAnsweredBy: number | null = null
  /**
   * Set when the engine does not sample calls (it lists no `callSamples` feature or answered
   * `setCallSamples` with "method not found"); reset with the context.
   */
  private readonly _callSamplingUnsupported = ref(false)
  /** The synchronisation scheduled to retry a call sample request that failed, if any. */
  private callSampleRetryTimer: ReturnType<typeof setTimeout> | undefined
  /** The failures of the set and of the `recompute`: one does not count, or give up, the other. */
  private callSampleRetries: Record<CallSampleRequest, CallSampleRetry> = noRetries()

  /**
   * Handle to the vis subdoc wrapper once it has been created on the server
   * side and synced to us. Writes to slots go through this.
   */
  private visualizations: Visualizations | null = null
  private unobserveVisDoc: (() => void) | null = null

  /** TODO: Add docs */
  constructor(
    private lsRpc: LanguageServer,
    entryPoint: EntryPoint,
    private abort: AbortScope,
    private readonly projectNames: ProjectNameStore,
    projectModel: DistributedProject,
  ) {
    super()
    this.abort.handleDispose(this)
    this.lsRpc.retain()
    this.queue = new AsyncQueue<ExecutionContextState>(Promise.resolve({ status: 'not-created' }))
    this.registerHandlers()
    this.subscribeToVisualizationsDoc(projectModel)
    this.abort.onAbort(() => clearTimeout(this.callSampleRetryTimer))
    this.pushItem({ type: 'ExplicitCall', ...entryPoint })
  }

  private subscribeToVisualizationsDoc(projectModel: DistributedProject) {
    this.unobserveVisDoc = projectModel.observeVisualizationsDoc((doc) => {
      if (!doc) {
        this.visualizations = null
        return
      }
      // Load the subdoc so its contents actually sync. Without this, Yjs only
      // transports the subdoc *reference* in the parent; the slot contents
      // never arrive and writes here are invisible to the ydoc-server. The
      // `.load()` call fires the parent doc's `subdocs` `loaded` event, which
      // in turn drives `attachProvider` in `project-view/util/crdt.ts` to
      // open a dedicated WebSocket for the subdoc.
      doc.load()
      this.visualizations = new Visualizations(doc)
      this.sync()
    })
  }

  private registerHandlers() {
    this.abort.handleObserve(this.lsRpc, 'executionContext/expressionUpdates', (event) => {
      if (event.contextId == this.id) this.emit('expressionUpdates', [event.updates])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionFailed', (event) => {
      if (event.contextId != this.id) return
      this.callSampleRunEnded()
      if (this.hasStack) this.hasRun = true
      this.emit('executionFailed', [event.message])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionComplete', (event) => {
      if (event.contextId != this.id) return
      this.callSampleRunEnded()
      if (this.hasStack) this.hasRun = true
      this.emit('executionComplete', [])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionStarted', (event) => {
      if (event.contextId == this.id) this.emit('executionStarted', [event.writes])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionEnded', (event) => {
      if (event.contextId == this.id) this.emit('executionEnded', [event.wasStopped])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionStatus', (event) => {
      if (event.contextId == this.id) this.emit('executionStatus', [event.diagnostics])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/callSamples', (event) => {
      if (event.contextId != this.id) return
      this.callSampleAnsweredBy = event.revision
      for (const entry of event.samples) this.acceptCallSample(event.revision, entry)
    })
    this.lsRpc.on('transport/closed', () => {
      // Connection closed: the created execution context is no longer available
      // There is no point in any scheduled action until resynchronization
      this.queue.clear()
      // A synchronisation that was waiting its turn is gone with the rest: left as `QUEUED`, it would
      // keep every later one from being queued, the one that recreates the context included.
      if (this.syncStatus === SyncStatus.QUEUED) this.syncStatus = SyncStatus.NOT_SYNCED
      // If syncing is at the first step (creating missing execution context), it is
      // effectively waiting for reconnection to recreate the execution context.
      // We should not clear it's outcome, as it's likely the context will be created after
      // reconnection (so it's valid).
      if (this.syncStatus !== SyncStatus.CREATING) {
        // In other cases, any created context is destroyed after losing connection.
        // The status should be cleared to 'not-created'.
        this.queue.pushTask(() => {
          this.clearScheduled = false
          this.sync()
          return Promise.resolve({ status: 'not-created' })
        })
        this.clearScheduled = true
      }
    })
  }

  private pushItem(item: StackItem) {
    this._desiredStack.push(item)
    this.forgetStack()
    this.sync()
  }

  /**
   * The stack of execution frames that we want to currently inspect. The actual stack
   * state in the language server can differ, since it is updated asynchronously.
   */
  get desiredStack() {
    return this._desiredStack
  }

  /**
   * Set the currently desired stack of excution frames. This will cause appropriate
   * stack push/pop operations to be sent to the language server.
   */
  set desiredStack(stack: StackItem[]) {
    this._desiredStack.length = 0
    this._desiredStack.push(...stack)
    this.forgetStack()
    this.sync()
  }

  /** Whether the engine has {@link desiredStack}, so that a run that ends now is of it. */
  isStackSynced(): boolean {
    return this.hasStack
  }

  /** Whether a run of {@link desiredStack} has ended. */
  hasRunStack(): boolean {
    return this.hasRun
  }

  private forgetStack() {
    this.hasStack = false
    this.hasRun = false
  }

  /** TODO: Add docs */
  push(expressionId: ExpressionId) {
    this.pushItem({ type: 'LocalCall', expressionId })
  }

  /** TODO: Add docs */
  pop() {
    if (this._desiredStack.length === 1) {
      console.info('Cannot pop last item from execution context stack')
      return
    }
    this._desiredStack.pop()
    this.forgetStack()
    this.sync()
  }

  /** TODO: Add docs */
  setVisualization(id: Uuid, configuration: Opt<NodeVisualizationConfiguration>) {
    if (configuration == null) {
      this.visualizationConfigs.delete(id)
    } else {
      this.visualizationConfigs.set(id, configuration)
    }
    this.sync()
  }

  /**
   * Select the sampled call of a lambda (1-based); null clears it. The whole set of selections is
   * sent to the engine, with a new revision: nothing is sent for an unchanged selection. Sent again
   * when the context is recreated.
   */
  setCallSample(lambdaId: ExternalId, call: number | null) {
    if (this.desiredCallSamples.get(lambdaId) === (call ?? undefined)) return
    this.callSampleRevision++
    this.forgetCallSampleFailures()
    if (call == null) {
      this.desiredCallSamples.delete(lambdaId)
      this._frameSamples.delete(lambdaId)
    } else {
      this.desiredCallSamples.set(lambdaId, call)
      const known = this._frameSamples.get(lambdaId)
      // The answer to the previous call is not the answer to this one: the frame waits for it, its
      // last counts and values staying meanwhile.
      this._frameSamples.set(lambdaId, {
        state: this._callSamplingUnsupported.value ? 'unsupported' : 'pending',
        call,
        selectedAt: this.callSampleRevision,
        last: known?.entry ?? known?.last,
        infos: known?.infos ?? NO_INFOS,
        unavailable: known?.unavailable ?? NO_UNAVAILABLE,
      })
    }
    this.sync()
  }

  /**
   * What the engine said of each selected lambda, by lambda. A lambda that is selected has an entry
   * at once (`pending`); one that is not has none.
   */
  get frameSamples(): ReadonlyMap<ExternalId, FrameSample> {
    return this._frameSamples
  }

  /**
   * Whether the engine does not sample calls: no sample will come, and the values it sends for a
   * lambda's body are whatever it reports by itself. Asked again when the context is recreated.
   */
  get callSamplingUnsupported(): boolean {
    return this._callSamplingUnsupported.value
  }

  /**
   * Why the engine does not report the calls of a lambda, when it was asked and cannot: it refused
   * the set (an invalid selection, no right to modify the context), or the request kept failing
   * until it was given up on. Undefined otherwise, so also for a lambda whose call is answered, or
   * is still to be answered by a set the engine took before: only what waits for the failed request
   * is not reported. Cleared when the set changes, and when the context is recreated.
   */
  callsNotReported(lambdaId: ExternalId): string | undefined {
    const sample = this._frameSamples.get(lambdaId)
    if (sample?.state !== 'pending') return undefined
    return Object.values(this._callSamplesNotReported).find(
      ({ after, upTo }) => sample.selectedAt > after && sample.selectedAt <= upTo,
    )?.reason
  }

  /** The set of selections is another, or was taken: what failed before is tried afresh. */
  private forgetCallSampleFailures() {
    delete this._callSamplesNotReported.set
    delete this._callSamplesNotReported.recompute
    this.callSampleRetries = noRetries()
  }

  /**
   * A run ended. It has sent its answers before (engine: Note [A Run Answers The Selections It
   * Started With]), so that a selection still waiting is not answered by it: an interrupted run
   * sends none. A run that answered an earlier set says nothing of the one started since.
   */
  private callSampleRunEnded() {
    const answered = this.callSampleAnsweredBy
    this.callSampleAnsweredBy = null
    if (answered != null && this.callSampleRanAt != null && answered < this.callSampleRanAt) return
    this.callSampleRanAt = null
  }

  private markCallSamplingUnsupported() {
    if (this._callSamplingUnsupported.value) return
    this._callSamplingUnsupported.value = true
    for (const [id, sample] of this._frameSamples)
      this._frameSamples.set(id, { ...sample, state: 'unsupported' })
  }

  /**
   * A new context has sampled nothing: every selection waits for an answer again (its last counts
   * staying), under a new revision, so that nothing from the context before can answer it. It may be
   * another engine (restarted, updated), which is asked again.
   */
  private resetCallSamples() {
    this._callSamplingUnsupported.value = false
    // What went wrong with the context before is not known of this one.
    clearTimeout(this.callSampleRetryTimer)
    this.callSampleRetryTimer = undefined
    this.forgetCallSampleFailures()
    this.callSampleFailureReported = false
    this.callSampleRanAt = null
    this.callSampleAnsweredBy = null
    if (this.desiredCallSamples.size === 0) return
    this.callSampleRevision++
    for (const [id, sample] of this._frameSamples) {
      this._frameSamples.set(id, {
        ...sample,
        state: 'pending',
        entry: undefined,
        last: sample.entry ?? sample.last,
        selectedAt: this.callSampleRevision,
      })
    }
  }

  /**
   * Take an entry of `executionContext/callSamples`. It answers the lambda's selection when it comes
   * from a run that started at or after the revision the selection was made at, and is for the call
   * selected; any other answers an earlier selection and only refreshes the counts last known.
   */
  private acceptCallSample(revision: number, entry: CallSampleEntry) {
    const id = entry.expressionId
    const known = this._frameSamples.get(id)
    if (known == null || known.state === 'unsupported') return
    if (revision < known.selectedAt || entry.requestedCall !== known.call) {
      this._frameSamples.set(id, { ...known, last: entry })
      return
    }
    // An entry sent again for a run that took the host from the cache carries what is held.
    const same = known.entry?.snapshot === entry.snapshot && known.entry.status === entry.status
    // A stopped run sends what the call had computed by then, as a sampled one does.
    const sampled = entry.status === 'sampled' || entry.status === 'stopped'
    this._frameSamples.set(id, {
      ...known,
      state: entry.status,
      entry,
      last: entry,
      infos: sampled && !same ? this.infosOf(entry) : known.infos,
      unavailable:
        sampled && !same ?
          new Map((entry.unavailable ?? []).map((item) => [item.expressionId, item.reason]))
        : known.unavailable,
    })
  }

  private infosOf(entry: CallSampleEntry): ReadonlyMap<ExternalId, ExpressionInfo> {
    return new Map(
      (entry.values ?? []).map((update) => [
        update.expressionId,
        combineInfo(undefined, update, this.projectNames),
      ]),
    )
  }

  /** See {@link LanguageServer.recomputeExecutionContext}. */
  recompute(
    invalidatedIds?: 'all' | ExternalId[],
    executionEnvironment?: ExecutionEnvironment,
    expressionConfigs?: {
      expressionId: ExpressionId
      executionEnvironment?: ExecutionEnvironment
    }[],
  ) {
    this.queue.pushTask(async (state) => {
      if (state.status !== 'created') {
        this.sync()
      }
      await this.lsRpc.recomputeExecutionContext(
        this.id,
        invalidatedIds,
        executionEnvironment,
        expressionConfigs,
      )
      return state
    })
  }

  /** TODO: Add docs */
  getStackBottom(): StackItem {
    return this._desiredStack[0]!
  }

  /** TODO: Add docs */
  getStackTop(): StackItem {
    return this._desiredStack[this._desiredStack.length - 1]!
  }

  /** TODO: Add docs */
  get executionEnvironment() {
    return this._executionEnvironment
  }

  /** TODO: Add docs */
  set executionEnvironment(env: ExecutionEnvironment) {
    this._executionEnvironment = env
    this.sync()
  }

  /** TODO: Add docs */
  dispose() {
    this.unobserveVisDoc?.()
    this.unobserveVisDoc = null
    this.queue.pushTask(async (state) => {
      // Detach any still-live visualization slots this context owned. The
      // server would otherwise hold the runtime attachments until it notices
      // the context is gone.
      if (state.status === 'created' && this.visualizations) {
        for (const requestId of state.visualizationSlotByVisId.values()) {
          this.visualizations.removeSlot(requestId)
        }
      }
      if (state.status === 'created') {
        const result = await this.withBackoff(
          () => this.lsRpc.destroyExecutionContext(this.id),
          'Destroying execution context',
        )
        if (!result.ok && !this.lsRpc.isDisposed) {
          result.error.log('Failed to destroy execution context')
        }
      }
      if (!this.lsRpc.isDisposed) {
        this.lsRpc.release()
      }
      return { status: 'not-created' }
    })
  }

  private sync() {
    if (
      this.syncStatus === SyncStatus.QUEUED ||
      this.syncStatus === SyncStatus.CREATING ||
      this.abort.signal.aborted
    )
      return
    this.syncStatus = SyncStatus.QUEUED
    this.queue.pushTask(this.syncTask())
  }

  /**
   * Synchronise again later, after `request` failed for a reason that may pass; the selections made
   * after the revision `after`, up to `upTo`, wait for it. The delay doubles with each time in a row
   * it failed, up to a bound; a synchronisation in between (for any reason) retries too, until the
   * request is given up on.
   */
  private scheduleCallSampleRetry(request: CallSampleRequest, after: number, upTo: number) {
    const retry = this.callSampleRetries[request]
    if (retry.scheduled || this.abort.signal.aborted) return
    if (retry.failures >= CALL_SAMPLE_RETRY_LIMIT) {
      // Given up on, not retried every 30 s for ever: the frames say so, and a changed set is sent.
      console.warn('Giving up on the call sample request: it keeps failing.')
      const reason = 'The engine did not answer the request for the calls.'
      this._callSamplesNotReported[request] = { reason, after, upTo }
      retry.givenUp = true
      return
    }
    const delay = Math.min(
      CALL_SAMPLE_RETRY_FIRST_MS * 2 ** retry.failures,
      CALL_SAMPLE_RETRY_MAX_MS,
    )
    retry.failures++
    retry.scheduled = true
    // One timer for both: the synchronisation it starts tries whatever is still to be done.
    this.callSampleRetryTimer ??= setTimeout(() => {
      this.callSampleRetryTimer = undefined
      for (const each of Object.values(this.callSampleRetries)) each.scheduled = false
      this.sync()
    }, delay)
  }

  private withBackoff<T>(f: () => Promise<Result<T>>, message: string): Promise<Result<T>> {
    return exponentialBackoff(f, {
      onBeforeRetry: (error, _, delay) => {
        if (this.abort.signal.aborted || this.clearScheduled) return false
        console.warn(`${error.message(message)}. Retrying after ${delay}ms...\n`)
      },
      onFailure(error) {
        error.log(message)
      },
    })
  }

  private syncTask() {
    return async (state: ExecutionContextState) => {
      let newState = { ...state }

      const ensureCreated = () => {
        if (newState.status === 'created') return Ok()
        return this.withBackoff(async () => {
          const result = await this.lsRpc.createExecutionContext(this.id)
          if (!result.ok) return result
          if (result.value.contextId !== this.id) {
            return Err('Unexpected Context ID returned by the language server.')
          }
          this.resetCallSamples()
          newState = {
            status: 'created',
            visualizationSlotByVisId: new Map(),
            visualizations: new Map(),
            callSampleRevision: null,
            heldSelections: new Map(),
            refusedSelections: null,
            stack: [],
            environment: DEFAULT_ENVIRONMENT,
          }
          return Ok()
        }, 'Failed to create execution context')
      }

      const syncEnvironment = async () => {
        const state = newState
        if (state.status !== 'created')
          return Err('Cannot sync execution environment when context is not created')
        if (state.environment === this._executionEnvironment) return Ok()
        // What was sent is what the engine has, whatever is desired by the time it answers: a mode
        // changed back meanwhile is sent by the next synchronisation.
        const sent = this._executionEnvironment
        const result = await this.lsRpc.setExecutionEnvironment(this.id, sent)
        if (!result.ok) return result
        state.environment = sent
        return Ok()
      }

      const syncStack = async () => {
        const state = newState
        if (state.status !== 'created')
          return Err('Cannot sync stack when execution context is not created')
        while (true) {
          // Since this is an async function, the desired state can change inbetween individual API calls.
          // We need to compare the desired stack state against current state on every loop iteration.

          const firstDifferent = findDifferenceIndex(
            this._desiredStack,
            state.stack,
            stackItemsEqual,
          )

          if (state.stack.length > firstDifferent) {
            // Found a difference within currently set stack context. We need to pop our way up to it.
            const popResult = await this.withBackoff(
              () => this.lsRpc.popExecutionContextItem(this.id),
              'Failed to pop execution stack frame',
            )
            if (popResult.ok) state.stack.pop()
            else return popResult
          } else if (state.stack.length < this._desiredStack.length) {
            // Desired stack is matching current state, but it is longer. We need to push the next item.
            const newItem = this._desiredStack[state.stack.length]!
            const pushResult = await this.withBackoff(
              () =>
                this.lsRpc.pushExecutionContextItem(
                  this.id,
                  serializeStackItem(newItem, this.projectNames),
                ),
              'Failed to push execution stack frame',
            )
            if (pushResult.ok) state.stack.push(newItem)
            else return pushResult
          } else break
        }

        return Ok()
      }

      const syncCallSamples = async () => {
        const state = newState
        if (state.status !== 'created')
          return Err('Cannot sync call samples when execution context is not created')
        // The desired set can change while a request is in flight: compare afresh each time.
        // Nothing to send: the revision the engine acknowledged is the desired one, or the set is
        // empty on a context that has none.
        const nothingToSend = () =>
          state.callSampleRevision === this.callSampleRevision ||
          // `[]` is skipped only where the engine is known to hold nothing: after a request whose
          // outcome is unknown (`heldSelections` null) the current set is always sent, even empty.
          (state.callSampleRevision == null &&
            state.heldSelections != null &&
            state.heldSelections.size === 0 &&
            this.desiredCallSamples.size === 0)
        const sentSelections = () => {
          const selections = Array.from(this.desiredCallSamples, ([expressionId, call]) => ({
            expressionId,
            call,
          }))
          return selections.sort((a, b) => a.expressionId.localeCompare(b.expressionId))
        }
        // The selections that wait for a set the engine does not take: those it took before have
        // their answer coming, or their `recompute` (below).
        const refused = () => {
          const after = state.callSampleRevision ?? 0
          this._callSamplesNotReported.set = { reason: this.refusedReason, after, upTo: Infinity }
        }
        while (!this._callSamplingUnsupported.value) {
          // Given up on: not tried again by every synchronisation (each would wait for its
          // time-out), only once the set changes.
          if (this.callSampleRetries.set.givenUp || nothingToSend()) break
          if (!(await this.lsRpc.features).includes(CALL_SAMPLES_FEATURE)) {
            this.markCallSamplingUnsupported()
            break
          }
          // The set can change while the features are awaited (a frame opens): the revision and the
          // selections are taken together, after, so the engine answers the set under the revision it
          // was made at.
          if (nothingToSend()) break
          const revision = this.callSampleRevision
          const selections = sentSelections()
          const selectionsKey = JSON.stringify(selections)
          // Refused for good: not sent again unchanged (an unrelated synchronisation, say).
          if (state.refusedSelections === selectionsKey) {
            // The same set again (a frame closed and opened within one synchronisation): still refused.
            refused()
            break
          }
          const before = state.heldSelections
          // A request that starts a run is not sent while the environment the engine has is not the
          // one desired (a switch to Design is queued): the run would execute in the old one. The
          // queued synchronisation sends the environment first, and then comes back here.
          const wouldRun =
            before == null ||
            engineRuns(before, new Map(selections.map((s) => [s.expressionId, s.call])))
          if (wouldRun && state.environment !== this._executionEnvironment) return Ok()
          // One attempt, no backoff: an engine without the request answers 'method not found' every
          // time, and the visualizations that follow must not wait for retries.
          const result = await this.lsRpc.setCallSamples(this.id, revision, selections)
          if (result.ok) {
            // What was sent is what the engine holds, whatever was desired meanwhile.
            const held = new Map(selections.map(({ expressionId, call }) => [expressionId, call]))
            state.callSampleRevision = revision
            state.heldSelections = held
            state.refusedSelections = null
            this.forgetCallSampleFailures()
            // The engine runs when a selection is added or its call changes; a removal runs
            // nothing, nor does a set whose selections it already held, and neither stops a run
            // under way. Where it is not known what the engine held, no run is known either.
            if (before == null) this.callSampleRanAt = null
            else if (engineRuns(before, held)) this.callSampleRanAt = revision
            continue
          }
          // A lost context is for the caller to recreate. Any other failure leaves the selections
          // pending (no sample, so the frame shows its no-values state) and blocks nothing.
          if (isContextNotFound(result.error)) return result
          if (isMethodNotFound(result.error)) {
            this.markCallSamplingUnsupported()
            break
          }
          if (!this.callSampleFailureReported) {
            this.callSampleFailureReported = true
            result.error.log('Failed to select the sampled calls')
          }
          // Not known whether the engine has the set (a timeout, a lost connection): what it holds is
          // not known either.
          if (!(
            result.error.payload instanceof LsRpcError &&
            result.error.payload.cause instanceof RemoteRpcError
          ))
            state.heldSelections = null
          // The request is the whole set and idempotent: it is sent again later (see
          // `scheduleCallSampleRetry`), or by the next synchronisation. Not when it cannot succeed
          // (an invalid selection, no right to modify the context): the next change of the set sends
          // it again.
          if (isRefusedForGood(result.error)) {
            state.refusedSelections = selectionsKey
            this.refusedReason = `The engine refused the selected calls: ${result.error.message()}`
            refused()
          } else this.scheduleCallSampleRetry('set', state.callSampleRevision ?? 0, Infinity)
          break
        }
        // The selections the engine took that no run is on its way to answer ask for the run that
        // replays its answers. Also while a newer set fails: its failure is not theirs.
        const taken = state.callSampleRevision ?? 0
        const ranAt = this.callSampleRanAt ?? 0
        const awaitsRecompute = (sample: FrameSample) =>
          sample.state === 'pending' && sample.selectedAt > ranAt && sample.selectedAt <= taken
        if (
          !this.callSampleRetries.recompute.givenUp &&
          [...this._frameSamples.values()].some(awaitsRecompute)
        ) {
          // A recompute starts a run as well: see the note at the request above.
          if (state.environment !== this._executionEnvironment) return Ok()
          const result = await this.lsRpc.recomputeExecutionContext(this.id)
          if (!result.ok) {
            if (isContextNotFound(result.error)) return result
            // Retried with the backoff of the requests, never dropped.
            this.scheduleCallSampleRetry('recompute', ranAt, taken)
            return Ok()
          }
          this.callSampleRanAt = taken
          this.callSampleRetries.recompute = noRetries().recompute
        }
        return Ok()
      }

      /**
       * Write the slots of the visualizations that `scope` takes. Ordinary ones first, before the
       * call samples (they do not wait for a request that can take as long as its timeout); the
       * ones of a body expression after (the engine evaluates them from the sample it holds).
       */
      const syncVisualizations = async (
        scope: (config: NodeVisualizationConfiguration) => boolean,
      ) => {
        const state = newState
        if (state.status !== 'created')
          return Err('Cannot sync visualizations when execution context is not created')

        const vis = this.visualizations
        if (!vis) {
          // Vis subdoc hasn't arrived yet; the observer will re-trigger sync
          // when it does. Treat as a no-op for this cycle.
          return Ok()
        }

        reconcileVisualizationSlots(
          vis,
          state,
          this.visualizationConfigs,
          (visId, config) => ({
            visualizationId: visId as VisualizationId,
            contextId: this.id,
            nodeExternalId: config.expressionId,
            request: serializeRequest(config, this.projectNames),
          }),
          scope,
        )
        return Ok()
      }

      const handleError = (error: ResultError): ExecutionContextState => {
        // If error tells us that the execution context is missing, we schedule
        // another sync to re-create it, and set proper state.
        if (isContextNotFound(error)) {
          this.forgetStack()
          this.sync()
          return { status: 'not-created' }
        } else {
          return newState
        }
      }

      this.syncStatus = SyncStatus.CREATING
      if (state.status !== 'created') this.forgetStack()
      try {
        if (this.abort.signal.aborted) return newState
        const createResult = await ensureCreated()
        if (!createResult.ok) return newState

        DEV: assert(this.syncStatus === SyncStatus.CREATING)
        this.syncStatus = SyncStatus.SYNCING

        const syncStackResult = await syncStack()
        if (!syncStackResult.ok) return handleError(syncStackResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        this.hasStack = true

        const syncEnvResult = await syncEnvironment()
        if (!syncEnvResult.ok) return handleError(syncEnvResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        this.emit('newVisualizationConfiguration', [new Set(this.visualizationConfigs.keys())])
        const syncOrdinaryVisResult = await syncVisualizations(isOrdinary)
        if (!syncOrdinaryVisResult.ok) return handleError(syncOrdinaryVisResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        const syncCallSamplesResult = await syncCallSamples()
        if (!syncCallSamplesResult.ok) return handleError(syncCallSamplesResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        const syncVisResult = await syncVisualizations((config) => !isOrdinary(config))
        this.emit('visualizationsConfigured', [
          new Set(state.status === 'created' ? state.visualizations.keys() : []),
        ])
        if (!syncVisResult.ok) return handleError(syncVisResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        this.syncStatus = SyncStatus.SYNCED
        return newState
      } finally {
        // On any exception or early return we assme we're not fully synced.
        if (this.syncStatus === SyncStatus.SYNCING || this.syncStatus === SyncStatus.CREATING) {
          this.syncStatus = SyncStatus.NOT_SYNCED
        }
      }
    }
  }
}

/** A visualization that is not of a body expression: it keys no sampled call. */
const isOrdinary = (config: NodeVisualizationConfiguration) => config.sampleKey == null

/** The name of the language server's feature for sampling the calls of a lambda. */
const CALL_SAMPLES_FEATURE = 'callSamples'
const NO_INFOS: ReadonlyMap<ExternalId, ExpressionInfo> = new Map()
const NO_UNAVAILABLE: ReadonlyMap<ExternalId, UnavailableReason> = new Map()

/** The two requests a selection can wait for: the set it is in, and the run that replays its answer. */
type CallSampleRequest = 'set' | 'recompute'

/** The failures in a row of a request. */
interface CallSampleRetry {
  failures: number
  /** The next attempt has its time already: other failures until then do not count. */
  scheduled: boolean
  givenUp: boolean
}

function noRetries(): Record<CallSampleRequest, CallSampleRetry> {
  const none = () => ({ failures: 0, scheduled: false, givenUp: false })
  return { set: none(), recompute: none() }
}

/** A request the engine refused or kept failing to take. */
interface CallSamplesNotReported {
  reason: string
  /** The selections that wait for it: those made after one revision, up to another. */
  after: number
  upTo: number
}

/** What a function frame knows of its lambda's sampled call. */
export type FrameSampleState =
  /** The engine has not answered the frame's call yet (a new call was chosen, or the context is new). */
  | 'pending'
  /** The call ran: `infos` and `unavailable` are its values. */
  | 'sampled'
  /** The lambda ran fewer times than the call chosen. */
  | 'notReached'
  /** The run did not evaluate the lambda expression. */
  | 'notEvaluated'
  /** The function the context runs has no lambda with this id. */
  | 'notFound'
  /** The execution was stopped before the lambda's host had its value. */
  | 'stopped'
  /** The engine does not sample calls. */
  | 'unsupported'

export interface FrameSample {
  state: FrameSampleState
  /** The call chosen (1-based). */
  call: number
  /** The revision of the selection set at which this call was chosen. */
  selectedAt: number
  /** The engine's answer to the call chosen; absent until it comes. */
  entry?: CallSampleEntry | undefined
  /** The latest entry of any selection of this lambda, for the counts to show while waiting. */
  last?: CallSampleEntry | undefined
  /** The values of the latest sampled call, by expression; kept while a new answer is awaited. */
  infos: ReadonlyMap<ExternalId, ExpressionInfo>
  /** The expressions of the latest sampled call that have no value, with the reason. */
  unavailable: ReadonlyMap<ExternalId, UnavailableReason>
}

/** The delay before the first retry of a call sample request that failed. */
const CALL_SAMPLE_RETRY_FIRST_MS = 500
/** How many times in a row a failing request is retried before it is given up on. */
const CALL_SAMPLE_RETRY_LIMIT = 8
/** The longest delay between retries of a call sample request that keeps failing. */
const CALL_SAMPLE_RETRY_MAX_MS = 30_000

/** The JSON-RPC code of an answer that the server has no such method. */
const METHOD_NOT_FOUND = -32601

function isMethodNotFound(error: ResultError): boolean {
  return (
    error.payload instanceof LsRpcError &&
    error.payload.cause instanceof Error &&
    (error.payload.cause as { code?: unknown }).code === METHOD_NOT_FOUND
  )
}

/** Whether the engine runs for a set, given the one it held: it does when a selection is new or its call changed. */
function engineRuns(
  before: ReadonlyMap<ExternalId, number>,
  after: ReadonlyMap<ExternalId, number>,
): boolean {
  for (const [id, call] of after) if (before.get(id) !== call) return true
  return false
}

/** The engine refused the request for a reason that a repeat does not change. */
function isRefusedForGood(error: ResultError): boolean {
  return (
    error.payload instanceof LsRpcError &&
    error.payload.cause instanceof RemoteRpcError &&
    (error.payload.cause.code === ErrorCode.INVALID_CALL_SAMPLE ||
      error.payload.cause.code === ErrorCode.ACCESS_DENIED)
  )
}

function isContextNotFound(error: ResultError): boolean {
  return (
    error.payload instanceof LsRpcError &&
    error.payload.cause instanceof RemoteRpcError &&
    error.payload.cause.code === ErrorCode.CONTEXT_NOT_FOUND
  )
}

function serializeStackItem(stackItem: StackItem, projectNames: ProjectNameStore): LSStackItem {
  return stackItem.type === 'ExplicitCall' ?
      {
        ...stackItem,
        methodPointer: serializeMethodPointer(stackItem.methodPointer, projectNames),
      }
    : stackItem
}

function serializeMethodPointer(
  methodPointer: MethodPointer,
  projectNames: ProjectNameStore,
): LSMethodPointer {
  return {
    module: projectNames.serializeProjectPathForBackend(methodPointer.module),
    definedOnType: projectNames.serializeProjectPathForBackend(methodPointer.definedOnType),
    name: methodPointer.name,
  }
}

/**
 * Turn a client-side node configuration into the preprocessor payload that
 * lives inside a vis slot. The result is plain JSON intended to be stored
 * immutably in the Y.Map. The shape must stay in sync with
 * `VisRequestPreprocessor` in `ydoc-shared/visualizations.ts` and the
 * decoder in `VisualizationBridgeServer.scala`.
 */
/**
 * The visualization slots an execution context has written: for each visualization id, its
 * current slot's request id and the configuration that slot asks for.
 */
export interface VisualizationSlotState {
  visualizationSlotByVisId: Map<Uuid, VisRequestId>
  visualizations: Map<Uuid, NodeVisualizationConfiguration>
}

/**
 * Bring the slots in `vis` in line with `wanted`, the configuration each visualization should
 * have: a new visualization gets a slot, a removed one loses its slot, and a changed one gets a
 * new slot (new request id, same visualization id) in place of its old one, so that a response
 * is unambiguously paired with its preprocessor. `state` records what was written.
 *
 * All the changes are one Yjs transaction (Note [A Modify Is One Transaction]).
 */
export function reconcileVisualizationSlots(
  vis: Visualizations,
  state: VisualizationSlotState,
  wanted: ReadonlyMap<Uuid, NodeVisualizationConfiguration>,
  slotSpec: (visId: Uuid, config: NodeVisualizationConfiguration) => VisualizationSlotSpec,
  /** Only the visualizations whose configuration it takes are written or removed; default all. */
  scope: (config: NodeVisualizationConfiguration) => boolean = () => true,
): void {
  const attach = (visId: Uuid, config: NodeVisualizationConfiguration) => {
    const requestId = newVisRequestId()
    vis.createSlot(slotSpec(visId, config), requestId)
    state.visualizationSlotByVisId.set(visId, requestId)
    state.visualizations.set(visId, config)
  }

  const detach = (visId: Uuid) => {
    const requestId = state.visualizationSlotByVisId.get(visId)
    if (requestId != null) vis.removeSlot(requestId)
    state.visualizationSlotByVisId.delete(visId)
    state.visualizations.delete(visId)
  }

  vis.doc.transact(() => {
    for (const [id, config] of wanted) {
      if (!scope(config)) continue
      const previousConfig = state.visualizations.get(id)
      if (previousConfig == null) {
        attach(id, config)
      } else if (!visualizationConfigEqual(previousConfig, config)) {
        detach(id)
        attach(id, config)
      }
    }
    for (const [id, previous] of Array.from(state.visualizations)) {
      if (!scope(previous)) continue
      const config = wanted.get(id)
      if (!config || !scope(config)) detach(id)
    }
  })
}

/* Note [A Modify Is One Transaction]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * A changed visualization keeps its id and gets a new slot: the old slot is removed and the new
 * one created. The ydoc server's bridge (`VisualizationBridge.scan`) reconciles the slots once per
 * transaction, sending the attaches of the new slots before the detaches of the removed ones; the
 * Language Server's bridge (`VisualizationBridgeServer`) then sees a detach of a visualization
 * that still has a newer attach and does not forward it, since the runtime's attach is an upsert.
 *
 * As two transactions, the removal reached the bridge first, so the runtime got a real
 * `DetachVisualization` and an `AttachVisualization` of the same id. They run as concurrent jobs:
 * the upsert at high priority, deferring itself while an execution holds the context lock, the
 * detach after that execution, where it removed the visualization the upsert had just set. The
 * node's widget configuration (the widget query, re-attached whenever an argument changes) then
 * never came, and its dropdowns stayed missing or showed raw tags (#634).
 */

function serializeRequest(
  config: NodeVisualizationConfiguration,
  projectNames: ProjectNameStore,
): VisRequestPreprocessor {
  return {
    visualizationModule: config.visualizationModule,
    expression:
      typeof config.expression === 'string' ?
        config.expression
      : serializeMethodPointer(config.expression, projectNames),
    ...(config.positionalArgumentsExpressions ?
      { positionalArgumentsExpressions: config.positionalArgumentsExpressions }
    : {}),
  }
}

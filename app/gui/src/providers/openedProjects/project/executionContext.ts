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
import { reactive, ref } from 'vue'
import {
  ErrorCode,
  LsRpcError,
  RemoteRpcError,
  type LanguageServer,
} from 'ydoc-shared/languageServer'
import type {
  CallSample,
  ContextId,
  Diagnostic,
  ExecutionEnvironment,
  ExpressionId,
  ExpressionUpdate,
  LSMethodPointer,
  StackItem as LSStackItem,
  VisualizationConfiguration as LSVisualizationConfiguration,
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

/** Same as {@link visualizationConfigEqual}, but ignores differences in {@link NodeVisualizationConfiguration.positionalArgumentsExpressions}. */
export function visualizationConfigPreprocessorEqual(
  a: NodeVisualizationConfiguration,
  b: Opt<NodeVisualizationConfiguration>,
): boolean {
  return (
    b != null &&
    (a == b ||
      (a.visualizationModule === b.visualizationModule &&
        (a.expression === b.expression ||
          (typeof a.expression === 'object' &&
            typeof b.expression === 'object' &&
            methodPointerEquals(a.expression, b.expression)))))
  )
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
       * The sampled call of each lambda as the language server has applied it;
       * {@link UNKNOWN_SELECTION} after a request that failed (the server may or may not have
       * applied it). A lambda without an entry has no selection.
       */
      callSampleSelections: Map<ExternalId, number | typeof UNKNOWN_SELECTION>
      stack: StackItem[]
      environment: ExecutionEnvironment
    }

type EntryPoint = Omit<ExplicitCall, 'type'>

type ExecutionContextNotification = {
  expressionUpdates(updates: ExpressionUpdate[]): void
  executionFailed(message: string): void
  executionComplete(): void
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
  private clearScheduled = false
  private _desiredStack: StackItem[] = reactive([])
  private visualizationConfigs: Map<Uuid, NodeVisualizationConfiguration> = new Map()
  private _executionEnvironment: ExecutionEnvironment = 'Design'
  private desiredCallSamples = new Map<ExternalId, number>()
  private readonly _callSamples = reactive(new Map<ExternalId, CallSample>())
  /** The number of calls the engine last counted for each lambda it has run, kept while pending. */
  private readonly lastTotalCalls = reactive(new Map<ExternalId, number>())
  /** The number of failed calls the engine last counted for each lambda, kept while pending. */
  private readonly lastFailedCalls = reactive(new Map<ExternalId, number>())
  private callSampleFailureReported = false
  /** Set when the engine answered `setCallSample` with "method not found"; reset with the context. */
  private readonly _callSamplingUnsupported = ref(false)
  /** The synchronisation scheduled to retry call sample requests that failed, if any. */
  private callSampleRetryTimer: ReturnType<typeof setTimeout> | undefined
  /** How many synchronisations in a row had a call sample request fail. */
  private callSampleFailedSyncs = 0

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
      if (event.contextId == this.id) this.emit('executionFailed', [event.message])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionComplete', (event) => {
      if (event.contextId == this.id) this.emit('executionComplete', [])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/executionStatus', (event) => {
      if (event.contextId == this.id) this.emit('executionStatus', [event.diagnostics])
    })
    this.abort.handleObserve(this.lsRpc, 'executionContext/callSampleUpdate', (event) => {
      if (event.contextId != this.id) return
      for (const sample of event.samples) {
        const id = sample.expressionId
        // Only the answer to the current selection counts: any other answers an earlier selection
        // (or one since cleared), and its counts and values are for another call.
        if (sample.requestedCall !== this.desiredCallSamples.get(id)) continue
        this._callSamples.set(id, sample)
        if (sample.totalCalls > 0) this.lastTotalCalls.set(id, sample.totalCalls)
        else this.lastTotalCalls.delete(id)
        if (sample.totalCalls > 0 && sample.failedCalls > 0)
          this.lastFailedCalls.set(id, sample.failedCalls)
        else this.lastFailedCalls.delete(id)
      }
    })
    this.lsRpc.on('transport/closed', () => {
      // Connection closed: the created execution context is no longer available
      // There is no point in any scheduled action until resynchronization
      this.queue.clear()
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
    this.sync()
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
   * Select the sampled call of a lambda (1-based); null clears it. Re-sent when the context is
   * recreated.
   */
  setCallSample(lambdaId: ExternalId, call: number | null) {
    const previous = this.desiredCallSamples.get(lambdaId)
    if (call == null) {
      this.desiredCallSamples.delete(lambdaId)
      this.lastTotalCalls.delete(lambdaId)
      this.lastFailedCalls.delete(lambdaId)
    } else this.desiredCallSamples.set(lambdaId, call)
    // The sample is for another call than the new selection, unless the engine sampled exactly
    // that call (the frame following a clamp). The answer to the new selection fills it again.
    if (
      call == null ||
      (call !== previous && this._callSamples.get(lambdaId)?.sampledCall !== call)
    )
      this._callSamples.delete(lambdaId)
    this.sync()
  }

  /**
   * How many times the engine last counted the lambda called, kept while the answer to a new
   * selection is awaited (the sample itself is dropped then); undefined when there was no answer
   * yet, the lambda never ran, or the selection was cleared.
   */
  knownTotalCalls(lambdaId: ExternalId): number | undefined {
    return this.lastTotalCalls.get(lambdaId)
  }

  /**
   * How many calls of the lambda the engine last counted failed, kept while the answer to a new
   * selection is awaited, like {@link knownTotalCalls}; 0 when none did or there was no answer.
   */
  knownFailedCalls(lambdaId: ExternalId): number {
    return this.lastFailedCalls.get(lambdaId) ?? 0
  }

  /**
   * Whether the engine does not sample calls (it does not know `setCallSample`): no sample will
   * come, and the values it sends for a lambda's body are whatever it reports by itself. Asked again
   * when the context is recreated.
   */
  get callSamplingUnsupported(): boolean {
    return this._callSamplingUnsupported.value
  }

  /** Latest counts per lambda, from `executionContext/callSampleUpdate`. */
  get callSamples(): ReadonlyMap<ExternalId, CallSample> {
    return this._callSamples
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
   * Synchronise again later, after a call sample request failed for a reason that may pass. The
   * delay doubles with each synchronisation in a row that had a failure, up to a bound; a
   * synchronisation in between (for any reason) retries too.
   */
  private scheduleCallSampleRetry() {
    if (this.callSampleRetryTimer != null || this.abort.signal.aborted) return
    const delay = Math.min(
      CALL_SAMPLE_RETRY_FIRST_MS * 2 ** this.callSampleFailedSyncs,
      CALL_SAMPLE_RETRY_MAX_MS,
    )
    this.callSampleFailedSyncs++
    this.callSampleRetryTimer = setTimeout(() => {
      this.callSampleRetryTimer = undefined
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
          // A new context has sampled nothing: what is known about the live selections is gone.
          for (const lambdaId of this.desiredCallSamples.keys()) this._callSamples.delete(lambdaId)
          // It may be another engine (restarted, updated): ask it again.
          this._callSamplingUnsupported.value = false
          newState = {
            status: 'created',
            visualizationSlotByVisId: new Map(),
            visualizations: new Map(),
            callSampleSelections: new Map(),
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
        const result = await this.lsRpc.setExecutionEnvironment(this.id, this._executionEnvironment)
        if (!result.ok) return result
        state.environment = this._executionEnvironment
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
        // The selections that failed in this synchronisation, by the call they were sent with.
        const failed = new Map<ExternalId, number | null>()
        const send = async (lambdaId: ExternalId, call: number | null) => {
          // One attempt, no backoff: an engine without the request answers 'method not found' every
          // time, and the visualizations that follow must not wait for retries.
          const result = await this.lsRpc.setCallSample(this.id, lambdaId, call)
          if (!result.ok) {
            // A lost context is for the caller to recreate. Any other failure is this lambda's alone:
            // it has no sample (the frame shows its no-values state), and never blocks the rest.
            if (isContextNotFound(result.error)) return result
            if (!this.callSampleFailureReported) {
              this.callSampleFailureReported = true
              result.error.log('Failed to select the sampled call')
            }
            this._callSamples.delete(lambdaId)
            // An engine without the request would fail every retry: that selection counts as sent,
            // and nothing more is sent to it. Any other failure (a timeout, say) may or may not
            // have been applied: the state is unknown, so the next synchronisation sends what is
            // wanted then, whatever it is. It is skipped for the rest of this one, and retried
            // later (see `scheduleCallSampleRetry`).
            if (!isMethodNotFound(result.error)) {
              failed.set(lambdaId, call)
              state.callSampleSelections.set(lambdaId, UNKNOWN_SELECTION)
              return Ok()
            }
            this._callSamplingUnsupported.value = true
          }
          if (call == null) state.callSampleSelections.delete(lambdaId)
          else state.callSampleSelections.set(lambdaId, call)
          return Ok()
        }
        // The desired selections can change while a request is in flight: compare afresh each time.
        while (true) {
          if (this._callSamplingUnsupported.value) {
            state.callSampleSelections = new Map(this.desiredCallSamples)
            return Ok()
          }
          const changed = Array.from(this.desiredCallSamples).find(
            ([id, call]) => state.callSampleSelections.get(id) !== call && failed.get(id) !== call,
          )
          const cleared =
            changed ? undefined : (
              Array.from(state.callSampleSelections.keys()).find(
                (id) => !this.desiredCallSamples.has(id) && failed.get(id) !== null,
              )
            )
          if (changed == null && cleared == null) break
          const result = changed ? await send(...changed) : await send(cleared!, null)
          if (!result.ok) return result
        }
        if (failed.size > 0) this.scheduleCallSampleRetry()
        else this.callSampleFailedSyncs = 0
        return Ok()
      }

      const syncVisualizations = async () => {
        const state = newState
        if (state.status !== 'created')
          return Err('Cannot sync visualizations when execution context is not created')

        const vis = this.visualizations
        if (!vis) {
          // Vis subdoc hasn't arrived yet; the observer will re-trigger sync
          // when it does. Treat as a no-op for this cycle.
          return Ok()
        }

        reconcileVisualizationSlots(vis, state, this.visualizationConfigs, (visId, config) => ({
          visualizationId: visId as VisualizationId,
          contextId: this.id,
          nodeExternalId: config.expressionId,
          request: serializeRequest(config, this.projectNames),
        }))
        return Ok()
      }

      const handleError = (error: ResultError): ExecutionContextState => {
        // If error tells us that the execution context is missing, we schedule
        // another sync to re-create it, and set proper state.
        if (isContextNotFound(error)) {
          this.sync()
          return { status: 'not-created' }
        } else {
          return newState
        }
      }

      this.syncStatus = SyncStatus.CREATING
      try {
        if (this.abort.signal.aborted) return newState
        const createResult = await ensureCreated()
        if (!createResult.ok) return newState

        DEV: assert(this.syncStatus === SyncStatus.CREATING)
        this.syncStatus = SyncStatus.SYNCING

        const syncStackResult = await syncStack()
        if (!syncStackResult.ok) return handleError(syncStackResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        const syncEnvResult = await syncEnvironment()
        if (!syncEnvResult.ok) return handleError(syncEnvResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        const syncCallSamplesResult = await syncCallSamples()
        if (!syncCallSamplesResult.ok) return handleError(syncCallSamplesResult.error)
        if (this.syncStatus !== SyncStatus.SYNCING || this.clearScheduled) return newState

        this.emit('newVisualizationConfiguration', [new Set(this.visualizationConfigs.keys())])
        const syncVisResult = await syncVisualizations()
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

/** The state of a lambda's selection on the server is not known: a request for it failed. */
const UNKNOWN_SELECTION = Symbol('unknown selection')
/** The delay before the first retry of a call sample request that failed. */
const CALL_SAMPLE_RETRY_FIRST_MS = 500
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
      const previousConfig = state.visualizations.get(id)
      if (previousConfig == null) {
        attach(id, config)
      } else if (!visualizationConfigEqual(previousConfig, config)) {
        detach(id)
        attach(id, config)
      }
    }
    for (const id of Array.from(state.visualizations.keys())) {
      if (!wanted.get(id)) detach(id)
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

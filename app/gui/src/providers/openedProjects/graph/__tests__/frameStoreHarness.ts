import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { createGraphStore } from '$/providers/openedProjects/graph/graph'
import { asNodeId, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { holdUndoStep } from '$/providers/openedProjects/module/undoHold'
import {
  ComputedValueRegistry,
  type ExpressionInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import type { FrameSample } from '$/providers/openedProjects/project/executionContext'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { reactiveModule } from '@/util/ast/reactive'
import { ReactiveDb } from '@/util/database/reactiveDb'
import type { MethodPointer } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { ObservableV2 } from 'lib0/observable'
import { vi } from 'vitest'
import { effectScope, onScopeDispose, reactive, shallowReactive, type EffectScope } from 'vue'
import { SourceDocument } from 'ydoc-shared/ast/sourceDocument'
import type { CallSampleEntry, UnavailableReason } from 'ydoc-shared/languageServerTypes'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import type { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins, type ExternalId, type Origin } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const pointer: MethodPointer = {
  module: stdPath('Standard.Base.Main'),
  definedOnType: stdPath('Standard.Base.Main'),
  name: 'main' as Identifier,
}

/**
 * Today's file, yesterday's layout: pushes are saved, as they were before a saved position was a
 * node's home. The app does not use it any more; it goes with step 10 of
 * `docs/superpowers/plans/2026-12-30-pushed-nodes-are-derived.md`. Its tests have twins in
 * `homes*.test.ts`.
 */
export const SAVED_PUSHES = { savesHomes: false }

/** The saved position without its mark as a home (`home: true`), to compare the place. */
export function withoutMark<T extends { home?: unknown }>(position: T | undefined) {
  if (!position) return undefined
  const { home: _, ...place } = position
  return place
}

/**
 * A real graph store over `code`, with the project and module stores faked: the edits run directly
 * on the parsed module. A test helper for store functions that need an open function frame.
 */
export function setupFrameStore<T extends Record<string, SourceRange>>(
  code: string,
  spans: T,
  hostSpan: keyof T & string,
  frame: { open: boolean; call: number } | undefined,
  /** Runs on the parsed module before the store reads it: put metadata on the nodes. */
  prepare?: (mod: Ast.MutableModule, id: (name: keyof T & string) => Ast.AstId) => void,
  /**
   * Run the module as the app does: a reactive module over its own Y.Doc (`reactiveModule`), a
   * {@link SourceDocument} kept up to date by the module's updates, and edits made on a fork of the
   * module and applied to it as one Yjs update (`ModuleStore.edit`). Without it the edits run
   * directly on the parsed module and the store is not told of module updates.
   */
  live = false,
  options?: Parameters<typeof createGraphStore>[4],
  /** With `live`, the document of another client: this one starts from what it holds. */
  from?: Y.Doc,
  /** With `live`: undo as an older version does, which loses a position that two clients wrote. */
  losesPositions = false,
  /** The engine has run the method before the store is made. */
  hasRun = false,
) {
  const { ast: parsedAst, id, eid, getSpan } = parseWithSpans(code, spans)
  const host = parsedAst.module.get(id(hostSpan))
  // A call, a call written in parentheses, or a method with no argument yet (`prices.map`).
  assert(
    host instanceof Ast.MutableApp ||
      host instanceof Ast.MutableGroup ||
      host instanceof Ast.MutablePropertyAccess,
  )
  if (frame) host.mutableNodeMetadata().set('frame', frame)
  prepare?.(parsedAst.module, id)
  const scope = effectScope()
  const module =
    live ?
      liveModule(parsedAst.module, scope, from, losesPositions)
    : staticModule(parsedAst, code, getSpan)
  const mod = module.ast
  const ast = live ? (mod.root() as Ast.MutableBodyBlock) : parsedAst
  const runEvents = new ObservableV2<{ executionComplete(): void; executionFailed(): void }>()
  const executionContext = shallowReactive({
    on: runEvents.on.bind(runEvents),
    off: runEvents.off.bind(runEvents),
    /** Whether the engine has the method that is shown. */
    isStackSynced: (): boolean => true,
    /** Whether it has run that already. */
    hasRunStack: () => hasRun,
    getStackTop: () => ({ type: 'ExplicitCall' as const, methodPointer: pointer }),
    setCallSample: vi.fn(),
    frameSamples: shallowReactive(new Map<ExternalId, FrameSample>()),
    /** Set when the engine does not sample calls. */
    callSamplingUnsupported: false,
  })
  const registry = ComputedValueRegistry.Mock()
  /** The text of the dataflow errors the project would fetch, by expression. */
  const ordinaryErrors = shallowReactive(new Map<ExternalId, string>())
  const bodyErrors = shallowReactive(new Map<ExternalId, string>())
  const lookupIn = (texts: Map<ExternalId, string>) => (id: ExternalId) => {
    const message = texts.get(id)
    return message != null ? { value: { kind: 'Dataflow', message } } : undefined
  }
  /** The expressions the graph store asked the project to fetch the text of (a body's). */
  const bodyErrorDb = new ReactiveDb<ExternalId, object>()
  const setFrameSampleKey = vi.fn()
  const proj = {
    moduleProjectPath: Ok(pointer.module),
    executionContext,
    computedValueRegistry: registry,
    dataflowErrors: { lookup: lookupIn(ordinaryErrors) },
    bodyDataflowErrors: { db: bodyErrorDb, lookup: lookupIn(bodyErrors) },
    setFrameSampleKey,
  }
  const suggestionDb = { entries: new SuggestionDb(), groups: [], loaded: true }
  const store = scope.run(() =>
    createGraphStore(
      proj as never,
      suggestionDb as never,
      mockProjectNameStore(),
      module as never,
      options,
    ),
  )!
  // Vitest keeps every mock, with what it was called with, and that leads to the store. Long random runs
  // have no room for all of theirs.
  scope.run(() =>
    onScopeDispose(() => {
      const mocks = [
        setFrameSampleKey,
        ...Object.values(executionContext),
        ...Object.values(module),
      ]
      for (const mock of mocks) if (vi.isMockFunction(mock)) mock.mockClear()
    }),
  )
  /** The node for the expression named in `spans`. */
  const nodeId = (name: keyof T): NodeId => asNodeId(eid(name))
  const trackedBodyErrors = () => bodyErrorDb.keys()
  return {
    store,
    suggestions: suggestionDb.entries,
    module,
    mod,
    ast,
    id,
    eid,
    nodeId,
    executionContext,
    /** The engine has run a method, whose nodes have values then, if they are to. */
    endRun: (
      withValues = true,
      event: 'executionComplete' | 'executionFailed' = 'executionComplete',
    ) => {
      if (withValues)
        for (const { innerExpr } of store.db.nodeIdToNode.values())
          registry.db.set(innerExpr.externalId, {
            typeInfo: undefined,
            methodCall: undefined,
            payload: { type: 'Value' },
            profilingInfo: [],
            evaluationId: 1,
          })
      runEvents.emit(event, [])
    },
    registry,
    scope,
    ordinaryErrors,
    bodyErrors,
    trackedBodyErrors,
    setFrameSampleKey,
  }
}

function methodOf(root: Ast.Ast | undefined) {
  const func = root instanceof Ast.BodyBlock ? iter.first(root.statements()) : undefined
  assert(func instanceof Ast.FunctionDef)
  return func
}

/** The module store of {@link setupFrameStore} without `live`: edits run on the parsed module. */
function staticModule(
  ast: Ast.MutableBodyBlock,
  code: string,
  getSpan: (id: Ast.AstId) => SourceRange | undefined,
) {
  const mod = ast.module
  const func = methodOf(ast)
  return {
    root: ast,
    ast: mod,
    source: { text: code, getSpan },
    observe: () => () => {},
    edit: vi.fn((f: (edit: Ast.MutableModule) => unknown) => f(mod)),
    batchEdits: vi.fn((f: () => void, _origin?: Origin) => f()),
    beforeEditApplied: () => () => {},
    mutableNodeMetadata: vi.fn((node: Ast.AstId | undefined, edit?: Ast.MutableModule) =>
      node != null ? (edit ?? mod).tryGet(node)?.mutableNodeMetadata() : undefined,
    ),
    getMethodAst: () => Ok(func),
    setWidgetMetadata: (id: Ast.AstId, key: string, metadata: unknown) =>
      mod.tryGet(id)?.setWidgetMetadata(key, metadata),
    addMissingImports: vi.fn(),
    addDetectedImports: vi.fn(),
    /** A test with an undo manager of its own sets it. */
    undoManager: { isUndoingOrRedoing: false, holdStep: () => () => {} },
  }
}

/**
 * The module store of {@link setupFrameStore} with `live`: see there.
 */
function liveModule(
  parsed: Ast.MutableModule,
  scope: EffectScope,
  from: Y.Doc | undefined,
  losesPositions: boolean,
) {
  const doc = new Y.Doc()
  if (from) Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
  else new Ast.MutableModule(doc).applyEdit(parsed)
  const cleanups: (() => void)[] = []
  const mod = reactiveModule(doc, (f) => cleanups.push(f))
  const source = SourceDocument.Empty(reactive)
  const observers = new Set<(update: Ast.ModuleUpdate) => void>()
  const handle = mod.observe((update) => {
    source.applyUpdate(mod, update)
    for (const observer of observers) observer(update)
  })
  scope.run(() =>
    onScopeDispose(() => {
      mod.unobserve(handle)
      for (const f of cleanups) f()
    }),
  )
  let manager: Y.UndoManager | undefined
  const beforeEdits = new Set<(edit: Ast.MutableModule, origin?: Origin) => void>()
  /** As the app's (`ModuleStore`): the module's `nodes` map, the user's actions. */
  function createManager() {
    const nodes = doc.getMap('nodes')
    const created = losesPositions ? new Y.UndoManager([nodes]) : new NodesUndoManager(nodes)
    for (const origin of localUserActionOrigins) created.addTrackedOrigin(origin)
    return created
  }
  return {
    /** The module's document: the app's undo manager tracks its `nodes` map. */
    doc,
    undoManager: {
      /** Made when a test first asks for it: a test may have an undo manager of its own. */
      get manager() {
        return (manager ??= createManager())
      },
      get isUndoingOrRedoing() {
        return manager != null && (manager.undoing || manager.redoing)
      },
      holdStep: () => (manager ? holdUndoStep(manager) : () => {}),
      undo() {
        this.manager.undo()
      },
      redo() {
        this.manager.redo()
      },
    },
    get root() {
      return mod.root() as Ast.MutableBodyBlock
    },
    ast: mod,
    source,
    observe: (f: (update: Ast.ModuleUpdate) => void) => {
      observers.add(f)
      return () => observers.delete(f)
    },
    /**
     * As `ModuleStore.edit`: on a fork, applied in one update when `f` succeeds (once its promise
     * resolves, for an async `f`).
     */
    edit: (f: (edit: Ast.MutableModule) => unknown, options?: { origin?: Origin }) => {
      const edit = mod.edit()
      const apply = (result: unknown) => {
        const failed =
          result != null && typeof result === 'object' && 'ok' in result && result.ok === false
        if (!failed) {
          edit.transact(() => beforeEdits.forEach((f) => f(edit, options?.origin)))
          mod.applyEdit(edit, options?.origin)
        }
        return result
      }
      const result = edit.transact(() => f(edit))
      return result instanceof Promise ? result.then(apply) : apply(result)
    },
    beforeEditApplied: (f: (edit: Ast.MutableModule, origin?: Origin) => void) => {
      beforeEdits.add(f)
      return () => beforeEdits.delete(f)
    },
    batchEdits: vi.fn((f: () => void, origin?: Origin) => mod.transact(f, origin)),
    mutableNodeMetadata: (node: Ast.AstId | undefined, edit?: Ast.MutableModule) =>
      node != null ? (edit ?? mod).tryGet(node)?.mutableNodeMetadata() : undefined,
    /** The method of that name, else the first (a test may change the method to none). */
    getMethodAst: (method: MethodPointer | undefined, edit?: Ast.MutableModule) => {
      const root = (edit ?? mod).root()
      const functions =
        root instanceof Ast.BodyBlock ?
          [...root.statements()].filter((statement) => statement instanceof Ast.FunctionDef)
        : []
      const func = functions.find(({ name }) => name.code() === method?.name) ?? functions[0]
      return func ? Ok(func) : Err('no method')
    },
    setWidgetMetadata: (id: Ast.AstId, key: string, metadata: unknown) =>
      mod.tryGet(id)?.setWidgetMetadata(key, metadata),
    addMissingImports: vi.fn(),
    addDetectedImports: vi.fn(),
  }
}

/** The engine's answer to the selection of `requestedCall`, when the lambda ran `totalCalls` times. */
export function callSampleEntry(
  expressionId: ExternalId,
  requestedCall: number,
  totalCalls: number,
  extra: Partial<CallSampleEntry> = {},
): CallSampleEntry {
  return {
    expressionId,
    requestedCall,
    status: totalCalls >= requestedCall ? 'sampled' : 'notReached',
    snapshot: 1,
    totalCalls,
    failedCalls: 0,
    ...extra,
  }
}

/** What the execution context holds for a lambda whose selection the engine answered with `entry`. */
export function answeredFrameSample(
  entry: CallSampleEntry,
  infos: ReadonlyMap<ExternalId, ExpressionInfo> = new Map(),
  unavailable: ReadonlyMap<ExternalId, UnavailableReason> = new Map(),
): FrameSample {
  return {
    state: entry.status,
    call: entry.requestedCall,
    selectedAt: 1,
    entry,
    last: entry,
    infos,
    unavailable,
  }
}

/** What the execution context holds for a lambda whose selection is not answered yet. */
export function pendingFrameSample(
  call: number,
  last?: CallSampleEntry,
  infos: ReadonlyMap<ExternalId, ExpressionInfo> = new Map(),
): FrameSample {
  return { state: 'pending', call, selectedAt: 2, last, infos, unavailable: new Map() }
}

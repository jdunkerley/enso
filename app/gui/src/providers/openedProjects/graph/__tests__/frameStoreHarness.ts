import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { createGraphStore } from '$/providers/openedProjects/graph/graph'
import { asNodeId, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  ComputedValueRegistry,
  type ExpressionInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import type { FrameSample } from '$/providers/openedProjects/project/executionContext'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { ReactiveDb } from '@/util/database/reactiveDb'
import type { MethodPointer } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Ok } from 'enso-common/src/utilities/data/result'
import { vi } from 'vitest'
import { effectScope, shallowReactive } from 'vue'
import type { CallSampleEntry, UnavailableReason } from 'ydoc-shared/languageServerTypes'
import type { SourceRange } from 'ydoc-shared/util/data/text'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const pointer: MethodPointer = {
  module: stdPath('Standard.Base.Main'),
  definedOnType: stdPath('Standard.Base.Main'),
  name: 'main' as Identifier,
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
) {
  const { ast, id, eid, getSpan } = parseWithSpans(code, spans)
  const host = ast.module.get(id(hostSpan))
  assert(host instanceof Ast.MutableApp)
  if (frame) host.mutableNodeMetadata().set('frame', frame)
  prepare?.(ast.module, id)
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  const mod = ast.module
  const module = {
    root: ast,
    ast: mod,
    source: { text: code, getSpan },
    observe: () => () => {},
    edit: vi.fn((f: (edit: Ast.MutableModule) => unknown) => f(mod)),
    batchEdits: vi.fn((f: () => void) => f()),
    mutableNodeMetadata: vi.fn((node: Ast.AstId | undefined, edit?: Ast.MutableModule) =>
      node != null ? (edit ?? mod).tryGet(node)?.mutableNodeMetadata() : undefined,
    ),
    getMethodAst: () => Ok(func),
    addMissingImports: vi.fn(),
    addDetectedImports: vi.fn(),
  }
  const executionContext = shallowReactive({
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
    executionContext,
    computedValueRegistry: registry,
    dataflowErrors: { lookup: lookupIn(ordinaryErrors) },
    bodyDataflowErrors: { db: bodyErrorDb, lookup: lookupIn(bodyErrors) },
    setFrameSampleKey,
  }
  const suggestionDb = { entries: new SuggestionDb(), groups: [], loaded: true }
  const scope = effectScope()
  const store = scope.run(() =>
    createGraphStore(proj as never, suggestionDb as never, mockProjectNameStore(), module as never),
  )!
  /** The node for the expression named in `spans`. */
  const nodeId = (name: keyof T): NodeId => asNodeId(eid(name))
  const trackedBodyErrors = () => bodyErrorDb.keys()
  return {
    store,
    module,
    mod,
    ast,
    id,
    eid,
    nodeId,
    executionContext,
    registry,
    scope,
    ordinaryErrors,
    bodyErrors,
    trackedBodyErrors,
    setFrameSampleKey,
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

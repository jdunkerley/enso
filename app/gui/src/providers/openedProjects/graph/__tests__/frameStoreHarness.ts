import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { createGraphStore } from '$/providers/openedProjects/graph/graph'
import { asNodeId, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { ComputedValueRegistry } from '$/providers/openedProjects/project/computedValueRegistry'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import type { MethodPointer } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Ok } from 'enso-common/src/utilities/data/result'
import { vi } from 'vitest'
import { effectScope, shallowReactive } from 'vue'
import type { CallSample } from 'ydoc-shared/languageServerTypes'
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
    callSamples: shallowReactive(new Map<ExternalId, CallSample>()),
    /** Set when the engine answered `setCallSample` with "method not found". */
    callSamplingUnsupported: false,
  })
  const registry = ComputedValueRegistry.Mock()
  const proj = { executionContext, computedValueRegistry: registry }
  const suggestionDb = { entries: new SuggestionDb(), groups: [], loaded: true }
  const scope = effectScope()
  const store = scope.run(() =>
    createGraphStore(proj as never, suggestionDb as never, mockProjectNameStore(), module as never),
  )!
  /** The node for the expression named in `spans`. */
  const nodeId = (name: keyof T): NodeId => asNodeId(eid(name))
  return { store, module, mod, ast, id, eid, nodeId, executionContext, registry, scope }
}

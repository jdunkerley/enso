import type { GraphStore } from '$/providers/openedProjects/graph'
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import type { ModuleStore } from '$/providers/openedProjects/module'
import type { ProjectStore } from '$/providers/openedProjects/project'
import type { ComputedValueRegistry } from '$/providers/openedProjects/project/computedValueRegistry'
import type { ToValue } from '$/utils/reactivity'
import { valueExt, type ValueExt } from '@/util/codemirror/stateEffect'
import { forceLinting, linter, type Diagnostic } from '@codemirror/lint'
import type { Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import * as iter from 'enso-common/src/utilities/data/iter'
import { computed, toValue, watchEffect, type ComputedRef, type Ref } from 'vue'
import type { Diagnostic as LSDiagnostic } from 'ydoc-shared/languageServerTypes'
import type { SourceRange } from 'ydoc-shared/util/data/text'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/**
 * CodeMirror extension providing diagnostics for an Enso module. Provides CodeMirror diagnostics
 * based on dataflow errors and diagnostics the LS provided in an `executionStatus` message.
 */
export function useEnsoDiagnostics(
  projectStore: Ref<Pick<ProjectStore, 'computedValueRegistry' | 'diagnostics'>>,
  moduleStore: Ref<Pick<ModuleStore, 'source'>>,
  graphStore: Ref<Pick<GraphStore, 'db'>>,
  view: EditorView,
): Extension {
  function spanOfExternalId(externalId: ExternalId): SourceRange | undefined {
    const astId = graphStore.value.db.idFromExternal(externalId)
    return astId && moduleStore.value.source.getSpan(astId)
  }
  return [
    reactiveDiagnostics(
      view,
      expressionUpdateDiagnostics,
      useExpressionUpdateDiagnostics({
        spanOfExternalId,
        computedValueDb: () => projectStore.value.computedValueRegistry.db,
        db: graphStore.value.db,
      }),
    ),
    reactiveDiagnostics(
      view,
      executionContextDiagnostics,
      useExecutionContextDiagnostics({
        spanOfExternalId,
        lsDiagnostics: () => projectStore.value.diagnostics,
      }),
    ),
  ]
}

function reactiveDiagnostics(
  view: EditorView,
  state: ValueExt<Diagnostic[]>,
  diagnostics: ToValue<Diagnostic[]>,
) {
  watchEffect(() => {
    view.dispatch({ effects: state.set.of(toValue(diagnostics)) })
    forceLinting(view)
  })
  return [
    state.extension,
    linter((view) => view.state.field(state.get) ?? [], {
      needsRefresh: state.changed,
    }),
  ]
}

// === Expression Update Diagnostics ===

const expressionUpdateDiagnostics = valueExt<Diagnostic[]>([])

/**
 * The diagnostics of the panics and dataflow errors the engine reported. What is reported for an
 * expression is read through `db`, so that the expressions in the body of a function frame have
 * those of the sampled call (and none while it is not sampled), not the value registry's.
 */
export function useExpressionUpdateDiagnostics({
  spanOfExternalId,
  computedValueDb,
  db: graphDb,
}: {
  spanOfExternalId: (externalId: ExternalId) => SourceRange | undefined
  computedValueDb: ToValue<ComputedValueRegistry['db']>
  db: Pick<GraphDb, 'getExpressionInfo' | 'sampledBodyInfos' | 'getDataflowErrorMessage'>
}): ComputedRef<Diagnostic[]> {
  return computed<Diagnostic[]>(() => {
    const db = toValue(computedValueDb)
    const panics = db.type.reverseLookup('Panic')
    const errors = db.type.reverseLookup('DataflowError')
    const bodies = iter.map(graphDb.sampledBodyInfos(), ([id]) => id)
    const diagnostics: Diagnostic[] = []
    for (const externalId of new Set(iter.chain(panics, errors, bodies))) {
      const update = graphDb.getExpressionInfo(externalId)
      if (!update) continue
      const span = spanOfExternalId(externalId)
      if (!span) continue
      const { from, to } = span
      switch (update.payload.type) {
        case 'Panic': {
          diagnostics.push({ from, to, message: update.payload.message, severity: 'error' })
          break
        }
        case 'DataflowError': {
          const error = graphDb.getDataflowErrorMessage(externalId)
          if (error) diagnostics.push({ from, to, message: error, severity: 'error' })
          break
        }
      }
    }
    return atOrigin(diagnostics)
  })
}

/**
 * The diagnostics where a problem comes from. A panic leaves every expression that ran what threw
 * it, so the engine reports it for each of them (the failing expression, its call, the node, the
 * function's body), with the same message: only the innermost is marked, once; marking the others
 * would underline everything around it, up to the whole function.
 */
function atOrigin(diagnostics: Diagnostic[]): Diagnostic[] {
  const encloses = (outer: Diagnostic, inner: Diagnostic) =>
    outer.message === inner.message &&
    outer.from <= inner.from &&
    inner.to <= outer.to &&
    (outer.from < inner.from || inner.to < outer.to)
  // Only diagnostics of one message enclose one another: compare within the group, so the cost is
  // quadratic in the repeats of a message, not in all the diagnostics of the module.
  const byMessage = new Map<string, Diagnostic[]>()
  for (const d of diagnostics) {
    const group = byMessage.get(d.message)
    if (group) group.push(d)
    else byMessage.set(d.message, [d])
  }
  const seen = new Set<string>()
  return diagnostics.filter((d) => {
    if (byMessage.get(d.message)!.some((other) => encloses(d, other))) return false
    const key = `${d.from}:${d.to}:${d.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// === Execution Status Diagnostics ===

const executionContextDiagnostics = valueExt<Diagnostic[]>([])

function executionContextDiagnostic(
  { from, to }: SourceRange,
  diagnostic: LSDiagnostic,
): Diagnostic {
  return {
    from,
    to,
    message: diagnostic.message,
    severity:
      diagnostic.kind === 'Error' ? 'error'
      : diagnostic.kind === 'Warning' ? 'warning'
      : 'info',
  }
}

function useExecutionContextDiagnostics({
  spanOfExternalId,
  lsDiagnostics,
}: {
  spanOfExternalId: (externalId: ExternalId) => SourceRange | undefined
  lsDiagnostics: ToValue<LSDiagnostic[]>
}): ComputedRef<Diagnostic[]> {
  return computed<Diagnostic[]>(() =>
    toValue(lsDiagnostics).flatMap((diagnostic) => {
      const span = diagnostic.expressionId && spanOfExternalId(diagnostic.expressionId)
      if (!span) return []
      return [executionContextDiagnostic(span, diagnostic)]
    }),
  )
}

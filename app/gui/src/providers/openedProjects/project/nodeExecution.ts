import type { NodeId } from '$/providers/openedProjects/graph'
import type { ProjectStore } from '$/providers/openedProjects/project'
import type { RunModel } from '$/providers/openedProjects/project/runs'
import { createContextStore } from '@/providers'
import { useToast } from '@/util/toast'
import { computed, reactive, ref } from 'vue'
import type { ExecutionEnvironment } from 'ydoc-shared/languageServerTypes'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/** Allows to recompute certain expressions (usually nodes). */
export const [provideNodeExecution, useNodeExecution] = createContextStore(
  'nodeExecution',
  (projectStore: ProjectStore) => {
    const notWritten = useToast.error()
    return createNodeExecution(projectStore, (reason) =>
      notWritten.show(
        `Nothing was written: your last changes may not have reached the engine. ${reason}`,
      ),
    )
  },
)

/* Note [Writing Waits For The Edits]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * An edit goes to the Language Server by way of the ydoc server, and `recompute` goes there
 * straight. So "Write All" right after an edit could get there first, and wrote the result of the
 * code before the edit; the run of the edit then only showed the new values (#1227). The ydoc
 * server tells when the edits have arrived (`sendEdits`), and only then the run is asked for. The
 * engine keeps that order (Note [A Run With Effects Follows The Edits Before It] in its
 * `CommandExecutionEngine`).
 *
 * If they have not arrived after some seconds, nothing is written, and the user is told. A run that
 * does not write need not wait: the run of the edit comes after it.
 */

/**
 * What {@link useNodeExecution} gives.
 * @param notWritten tells the user that nothing was written, and why.
 */
export function createNodeExecution(
  projectStore: {
    readonly sendEdits: ProjectStore['sendEdits']
    readonly executionContext: Pick<ProjectStore['executionContext'], 'recompute' | 'once'>
    readonly runs: RunModel
  },
  notWritten: (reason: string) => void,
) {
  const recomputationInProgress = reactive(new Set<ExternalId>())
  const globalRecomputationInProgress = ref(false)

  const { runs } = projectStore

  /** Recompute all expressions using provided environment. */
  async function recomputeAll(environment?: ExecutionEnvironment) {
    globalRecomputationInProgress.value = true
    const ended = () => (globalRecomputationInProgress.value = false)
    if (!(await startRun(environment))) return ended()
    projectStore.executionContext.recompute('all', environment)
    whenExecutionFinished(ended)
  }

  /** Recompute a specific node and its using provided environment. */
  async function recomputeOnce(id: ExternalId, environment: ExecutionEnvironment) {
    recomputationInProgress.add(id)
    const ended = () => recomputationInProgress.delete(id)
    if (!(await startRun(environment))) return ended()
    // We don’t need to pass `invalidatedIds` when providing per-expression configs.
    const invalidatedIds = undefined
    projectStore.executionContext.recompute(invalidatedIds, undefined, [
      { expressionId: id, executionEnvironment: environment },
    ])
    whenExecutionFinished(ended)
  }

  /**
   * Tell the run model of a run that is asked for; `false` if it must not be made: the code the
   * user sees has not arrived, or the user pressed Stop while it was on its way.
   */
  async function startRun(environment: ExecutionEnvironment | undefined): Promise<boolean> {
    const writes = environment === 'Live'
    const stops = runs.stops
    runs.started({ writes })
    const can = await canRun(environment)
    if (!can || runs.stops !== stops) {
      runs.ended()
      return false
    }
    // Again: what ended while the edits were on their way was an earlier run.
    runs.started({ writes })
    return true
  }

  /** Whether a run would be one of the code that the user sees: Note [Writing Waits For The Edits]. */
  async function canRun(environment: ExecutionEnvironment | undefined): Promise<boolean> {
    if (environment !== 'Live') return true
    const sent = await projectStore.sendEdits()
    if (!sent.ok) notWritten(sent.error.message(''))
    return sent.ok
  }

  function isBeingRecomputed(id: NodeId) {
    return computed(() => globalRecomputationInProgress.value || recomputationInProgress.has(id))
  }

  function whenExecutionFinished(f: () => void) {
    projectStore.executionContext.once('executionComplete', f)
    projectStore.executionContext.once('executionFailed', f)
  }

  return { recomputeOnce, isBeingRecomputed, recomputeAll, runs }
}

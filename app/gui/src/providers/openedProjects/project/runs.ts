/**
 * @file What runs in an execution context, as far as the IDE knows, and what a Stop left
 * unfinished. The engine's messages feed it; so does a test, as its own engine.
 */
import type { ExecutionContext } from '$/providers/openedProjects/project/executionContext'
import { useToast } from '@/util/toast'
import { reactive, ref, shallowReactive } from 'vue'
import type { LanguageServer } from 'ydoc-shared/languageServer'
import type { ExternalId } from 'ydoc-shared/yjsModel'

/**
 * What a stopped expression had written: it writes nothing (`none`), its write was undone
 * (`undone`), or the engine cannot tell (`unknown`). Only `undone` lets the IDE say that nothing
 * was written.
 */
export type WriteOutcome = 'none' | 'undone' | 'unknown'

/** An expression that a Stop left without a value. */
export interface StoppedExpression {
  id: ExternalId
  write?: WriteOutcome | undefined
}

/** `stopping` is from a Stop until the engine says that everything has ended. */
export type RunPhase = 'idle' | 'running' | 'stopping'

/** What {@link createRunModel} gives. */
export type RunModel = ReturnType<typeof createRunModel>

/**
 * The runs of one execution context.
 * @param requestStop asks the engine to stop everything; `false` if it could not be asked.
 */
export function createRunModel(requestStop: () => Promise<boolean>) {
  const phase = ref<RunPhase>('idle')
  /** Whether the run, or the one before if none runs, could write (a Live run). */
  let couldWrite = false
  const stops = ref(0)
  const stopped = shallowReactive(new Map<ExternalId, WriteOutcome>())

  return reactive({
    phase,
    /** How many Stops were asked for: a run asked for before one of them must not be made. */
    stops,
    /**
     * Something began to run, or waits to. `writes`: with outputs enabled. Heard while stopping, it
     * is of the run being stopped.
     */
    started({ writes }: { writes: boolean }) {
      if (phase.value === 'idle') couldWrite = writes
      else couldWrite ||= writes
      if (phase.value !== 'stopping') phase.value = 'running'
    },
    /** Nothing runs or waits any more. */
    ended() {
      phase.value = 'idle'
    },
    /** Stop everything that runs or waits. */
    stop() {
      if (phase.value !== 'running') return
      phase.value = 'stopping'
      stops.value++
      void requestStop().then((asked) => {
        if (!asked && phase.value === 'stopping') phase.value = 'running'
      })
    },
    /** What a Stop left without a value. Where the engine says nothing of a write, it may be one. */
    stoppedExpressions(expressions: readonly StoppedExpression[]) {
      for (const { id, write } of expressions)
        stopped.set(id, write ?? (couldWrite ? 'unknown' : 'none'))
    },
    /** Expressions that there is news of: they are not stopped any more. */
    updated(ids: Iterable<ExternalId>) {
      if (stopped.size === 0) return
      for (const id of ids) stopped.delete(id)
    },
    /** What the expression had written when a Stop left it; `undefined` if it is not stopped. */
    stoppedWrite(id: ExternalId): WriteOutcome | undefined {
      return stopped.get(id)
    },
  })
}

/**
 * The runs of `context`, as far as today's messages tell: its runs' ends, the news of expressions,
 * and the interrupt. The engine does not yet say that a run started, that everything ended after a
 * Stop, or what a Stop left unfinished (#1203).
 */
export function connectRuns(
  context: Pick<ExecutionContext, 'id' | 'on'>,
  languageServer: Pick<LanguageServer, 'interruptExecutionContext'>,
): RunModel {
  const notStopped = useToast.error()
  const runs = createRunModel(async () => {
    const result = await languageServer.interruptExecutionContext(context.id)
    if (!result.ok) notStopped.show(result.error.message('Could not stop'))
    return result.ok
  })
  context.on('executionComplete', () => runs.ended())
  context.on('executionFailed', () => runs.ended())
  context.on('expressionUpdates', (updates) =>
    runs.updated(updates.map((update) => update.expressionId)),
  )
  return runs
}

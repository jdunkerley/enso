/**
 * @file What runs in an execution context, and the Stop of it. The engine says when each run starts
 * and ends (`executionStarted`, `executionEnded`); what a Stop left without a value arrives as the
 * expressions' own updates (a `Stopped` payload).
 */
import type { ExecutionContext } from '$/providers/openedProjects/project/executionContext'
import { useToast } from '@/util/toast'
import { computed, reactive, ref } from 'vue'
import type { LanguageServer } from 'ydoc-shared/languageServer'

/** `stopping` is from a Stop until the engine says that the run has really ended. */
export type RunPhase = 'idle' | 'running' | 'stopping'

/** What {@link createRunModel} gives. */
export type RunModel = ReturnType<typeof createRunModel>

/**
 * The runs of one execution context.
 * @param requestStop asks the engine to stop everything; `false` if it could not be asked.
 * @param writesByDefault whether a run the IDE did not ask for writes (the project is live).
 */
export function createRunModel(
  requestStop: () => Promise<boolean>,
  writesByDefault: () => boolean = () => false,
) {
  /** An engine that does not report its runs leaves the model idle: nothing can be stopped. */
  let engineReports = false
  const engineRunning = ref(false)
  /** Runs the IDE is about to ask for (a write waits for the edits to arrive). */
  const preparingRuns = ref(0)
  const stopping = ref(false)
  const stops = ref(0)
  /** Whether a run with outputs was asked for, and the engine has not started it. */
  let liveAsked = false
  let runWrites = false
  /** Whether the run asked for, and the run under way, are of one component and what it needs. */
  let oneAsked = false
  let runOfOne = false
  const stoppedRunWrote = ref(false)
  const finishedRuns = ref(0)

  const phase = computed<RunPhase>(() => {
    if (stopping.value) return 'stopping'
    return engineRunning.value || preparingRuns.value > 0 ? 'running' : 'idle'
  })

  return reactive({
    phase,
    /** How many Stops were asked for: a run asked for before one of them must not be made. */
    stops,
    /** Whether the run that was last stopped could write. */
    stoppedRunWrote,
    /** How many runs have ended without a Stop: what a Stop left unanswered can be asked again. */
    finishedRuns,
    /**
     * A run is about to be asked for; `writes`: with outputs; `ofOne`: of one component and what it
     * needs. Returns what to call once it was asked for, or given up.
     */
    preparing({ writes, ofOne = false }: { writes: boolean; ofOne?: boolean }) {
      const counted = engineReports
      if (counted) preparingRuns.value++
      return (asked: boolean) => {
        if (counted) preparingRuns.value--
        if (asked && writes) liveAsked = true
        if (asked) oneAsked = ofOne
      }
    },
    /**
     * The run has started; `writes`: it may write. Said again of the same run when it comes to
     * write.
     */
    engineStarted(writes?: boolean) {
      engineReports = true
      if (!engineRunning.value) {
        runOfOne = oneAsked
        oneAsked = false
      }
      engineRunning.value = true
      // An engine that does not say is taken to write when asked to, or when the project is live.
      runWrites = writes ?? (liveAsked || writesByDefault())
      liveAsked = false
    },
    /**
     * The run has really ended. `wasStopped` also answers a Stop that found nothing running, and is
     * true of a run that only reached a component an earlier Stop left: only the end of a Stop
     * asked for here says something of that Stop.
     */
    engineEnded({ wasStopped }: { wasStopped: boolean }) {
      engineReports = true
      engineRunning.value = false
      const stopAsked = stopping.value
      stopping.value = false
      if (!wasStopped) finishedRuns.value++
      else if (stopAsked) {
        // A run of one leaves the other stopped components as they were.
        stoppedRunWrote.value = runWrites || (runOfOne && stoppedRunWrote.value)
        liveAsked = false
      }
      runWrites = false
    },
    /** Stop everything that runs or waits. */
    stop() {
      if (phase.value !== 'running') return
      stopping.value = true
      stops.value++
      void requestStop().then((asked) => {
        if (!asked) stopping.value = false
      })
    },
    /** The connection to the engine was lost, and with it its runs. */
    reset() {
      engineRunning.value = false
      stopping.value = false
      liveAsked = false
      oneAsked = false
    },
  })
}

/** The runs of `context`, as its engine reports them. */
export function connectRuns(
  context: Pick<ExecutionContext, 'id' | 'on' | 'executionEnvironment'>,
  languageServer: Pick<LanguageServer, 'interruptExecutionContext' | 'on'>,
): RunModel {
  const notStopped = useToast.error()
  const runs = createRunModel(
    async () => {
      const result = await languageServer.interruptExecutionContext(context.id)
      if (!result.ok) notStopped.show(result.error.message('Could not stop'))
      return result.ok
    },
    () => context.executionEnvironment === 'Live',
  )
  // Before any Stop: one that finds nothing running is answered at once by an end.
  context.on('executionStarted', (writes) => runs.engineStarted(writes))
  context.on('executionEnded', (wasStopped) => runs.engineEnded({ wasStopped }))
  languageServer.on('transport/closed', () => runs.reset())
  return runs
}

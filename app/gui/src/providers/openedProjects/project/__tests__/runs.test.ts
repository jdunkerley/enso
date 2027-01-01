/**
 * @file What runs, as the engine reports it: the phases of a run and of a Stop. The test is the
 * engine: it says when a run starts and ends.
 */
import { createRunModel } from '$/providers/openedProjects/project/runs'
import { describe, expect, test, vi } from 'vitest'

function model(requestStop: () => Promise<boolean> = async () => true) {
  const stop = vi.fn(requestStop)
  return { runs: createRunModel(stop), stop }
}

/** An engine that reports its runs has reported one. */
function ready(runs: ReturnType<typeof createRunModel>) {
  runs.engineStarted()
  runs.engineEnded({ wasStopped: false })
}

test('a run is running from its start to its end', () => {
  const { runs } = model()
  expect(runs.phase).toBe('idle')
  runs.engineStarted()
  expect(runs.phase).toBe('running')
  runs.engineEnded({ wasStopped: false })
  expect(runs.phase).toBe('idle')
})

test('a Stop is asked for once, and it is stopping until the engine says the run ended', () => {
  const { runs, stop } = model()
  runs.engineStarted()
  runs.stop()
  runs.stop()
  expect(runs.phase).toBe('stopping')
  expect(stop).toHaveBeenCalledOnce()
  runs.engineEnded({ wasStopped: true })
  expect(runs.phase).toBe('idle')
})

test('nothing is stopped when nothing runs', () => {
  const { runs, stop } = model()
  runs.stop()
  expect(runs.phase).toBe('idle')
  expect(stop).not.toHaveBeenCalled()
})

test('a run is running again when the Stop could not be asked for', async () => {
  const { runs } = model(async () => false)
  runs.engineStarted()
  runs.stop()
  await vi.waitFor(() => expect(runs.phase).toBe('running'))
})

test('a lost connection leaves nothing running', () => {
  const { runs } = model()
  runs.engineStarted()
  runs.stop()
  runs.reset()
  expect(runs.phase).toBe('idle')
})

describe('a run the IDE is about to ask for', () => {
  test('is running before the engine starts it, and until it is asked for', () => {
    const { runs } = model()
    ready(runs)
    const asked = runs.preparing({ writes: true })
    expect(runs.phase).toBe('running')
    asked(true)
    runs.engineStarted()
    expect(runs.phase).toBe('running')
  })

  test('can be stopped, and the engine answers with an end without a start', () => {
    const { runs, stop } = model()
    ready(runs)
    const asked = runs.preparing({ writes: true })
    runs.stop()
    expect(stop).toHaveBeenCalledOnce()
    runs.engineEnded({ wasStopped: true })
    asked(false)
    expect(runs.phase).toBe('idle')
  })

  test('says nothing with an engine that reports no runs', () => {
    const { runs } = model()
    const asked = runs.preparing({ writes: true })
    expect(runs.phase).toBe('idle')
    asked(true)
    expect(runs.phase).toBe('idle')
  })
})

describe('whether the stopped run could write', () => {
  const stopped = (runs: ReturnType<typeof createRunModel>) => {
    runs.engineStarted()
    runs.stop()
    runs.engineEnded({ wasStopped: true })
    return runs.stoppedRunWrote
  }

  test('the engine says whether a run writes, and says it again when the run comes to write', () => {
    const { runs } = model()
    ready(runs)
    runs.preparing({ writes: true })(true)
    runs.engineStarted(false)
    expect(runs.phase).toBe('running')
    runs.engineStarted(true)
    runs.stop()
    runs.engineEnded({ wasStopped: true })
    expect(runs.stoppedRunWrote).toBe(true)
    // One end ends it, however often it was said to start.
    expect(runs.phase).toBe('idle')
    runs.preparing({ writes: true })(true)
    runs.engineStarted(false)
    runs.stop()
    runs.engineEnded({ wasStopped: true })
    expect(runs.stoppedRunWrote).toBe(false)
  })

  test('a run of an edit could not', () => {
    expect(stopped(model().runs)).toBe(false)
  })

  test('a Write All could', () => {
    const { runs } = model()
    ready(runs)
    runs.preparing({ writes: true })(true)
    expect(stopped(runs)).toBe(true)
  })

  test('any run of a live project could', () => {
    const runs = createRunModel(
      async () => true,
      () => true,
    )
    expect(stopped(runs)).toBe(true)
  })

  test('a design run that ends before the Write All starts does not take its place', () => {
    const { runs } = model()
    ready(runs)
    runs.engineStarted()
    runs.preparing({ writes: true })(true)
    runs.engineEnded({ wasStopped: false })
    expect(stopped(runs)).toBe(true)
  })
})

test('a Stop during a run of one component leaves what is said of the ones stopped before', () => {
  const { runs } = model()
  ready(runs)
  runs.preparing({ writes: true })(true)
  runs.engineStarted(true)
  runs.stop()
  runs.engineEnded({ wasStopped: true })
  // "Run" on one of them: the others stay stopped, as the Write All left them.
  runs.preparing({ writes: false, ofOne: true })(true)
  runs.engineStarted(false)
  runs.stop()
  runs.engineEnded({ wasStopped: true })
  expect(runs.stoppedRunWrote).toBe(true)
  // A Stop of a run of everything says it anew.
  runs.preparing({ writes: false })(true)
  runs.engineStarted(false)
  runs.stop()
  runs.engineEnded({ wasStopped: true })
  expect(runs.stoppedRunWrote).toBe(false)
})

test('a run that finishes is counted, one that a Stop ends is not', () => {
  const { runs } = model()
  runs.engineStarted(false)
  runs.engineEnded({ wasStopped: false })
  expect(runs.finishedRuns).toBe(1)
  runs.engineStarted(false)
  runs.stop()
  runs.engineEnded({ wasStopped: true })
  expect(runs.finishedRuns).toBe(1)
})

test('a run that only reaches a stopped component says nothing of what the Stop wrote', () => {
  const { runs } = model()
  runs.engineStarted(true)
  runs.stop()
  runs.engineEnded({ wasStopped: true })
  expect(runs.stoppedRunWrote).toBe(true)
  // A visualization opened afterwards: its run reaches the stopped component, and ends as stopped.
  runs.engineStarted(false)
  runs.engineEnded({ wasStopped: true })
  expect(runs.stoppedRunWrote).toBe(true)
  expect(runs.finishedRuns).toBe(0)
  expect(runs.phase).toBe('idle')
})

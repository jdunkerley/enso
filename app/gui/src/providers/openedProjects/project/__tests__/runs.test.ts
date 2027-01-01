/**
 * @file What runs, as far as the IDE knows: the phases of a run and of a Stop, and what a Stop
 * leaves unfinished. The test is the source of the engine's messages.
 */
import { createRunModel } from '$/providers/openedProjects/project/runs'
import { describe, expect, test, vi } from 'vitest'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const A = 'a' as ExternalId
const B = 'b' as ExternalId

function model(requestStop: () => Promise<boolean> = async () => true) {
  const stop = vi.fn(requestStop)
  return { runs: createRunModel(stop), stop }
}

describe('a run', () => {
  test('goes from idle to running and back', () => {
    const { runs } = model()
    expect(runs.phase).toBe('idle')
    runs.started({ writes: false })
    expect(runs.phase).toBe('running')
    runs.ended()
    expect(runs.phase).toBe('idle')
  })

  test('is stopped once: the phase stays "stopping" until the engine says it ended', () => {
    const { runs, stop } = model()
    runs.started({ writes: true })
    runs.stop()
    runs.stop()
    expect(runs.phase).toBe('stopping')
    expect(stop).toHaveBeenCalledOnce()
    // A start heard while stopping does not end the Stop.
    runs.started({ writes: false })
    expect(runs.phase).toBe('stopping')
    runs.ended()
    expect(runs.phase).toBe('idle')
  })

  test('is not stopped when nothing runs', () => {
    const { runs, stop } = model()
    runs.stop()
    expect(runs.phase).toBe('idle')
    expect(stop).not.toHaveBeenCalled()
  })

  test('is running again when the Stop could not be asked for', async () => {
    const { runs } = model(async () => false)
    runs.started({ writes: false })
    runs.stop()
    await vi.waitFor(() => expect(runs.phase).toBe('running'))
  })
})

describe('what a Stop leaves unfinished', () => {
  test('is stopped until an update of it arrives', () => {
    const { runs } = model()
    runs.started({ writes: false })
    runs.stoppedExpressions([{ id: A }, { id: B }])
    runs.ended()
    expect(runs.stoppedWrite(A)).toBe('none')
    runs.updated([A])
    expect(runs.stoppedWrite(A)).toBeUndefined()
    expect(runs.stoppedWrite(B)).toBe('none')
  })

  test('says nothing was written only when the engine says so', () => {
    const { runs } = model()
    runs.started({ writes: true })
    runs.stoppedExpressions([{ id: A, write: 'undone' }, { id: B }])
    expect(runs.stoppedWrite(A)).toBe('undone')
    // The run could write and the engine said nothing: it is not known.
    expect(runs.stoppedWrite(B)).toBe('unknown')
  })

  test('of a run that could not write, wrote nothing', () => {
    const { runs } = model()
    runs.started({ writes: true })
    runs.ended()
    runs.started({ writes: false })
    runs.stoppedExpressions([{ id: A }])
    expect(runs.stoppedWrite(A)).toBe('none')
  })
})

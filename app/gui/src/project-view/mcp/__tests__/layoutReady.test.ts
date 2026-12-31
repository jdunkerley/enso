/** @file An edit of the layout waits until the graph can be laid out (`EditSessionDeps.layoutReady`). */
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test, vi } from 'vitest'
import {
  EDIT_MIN_REMAINING_MS,
  EditSession,
  NOT_MEASURED_ERROR,
  type EditSessionDeps,
} from '../editSession'

const caller = { kind: 'external', name: 'claude-code' } as const

function setup(layoutReady: NonNullable<EditSessionDeps['layoutReady']>) {
  const log: string[] = []
  const session = new EditSession({
    isLive: () => false,
    isActive: () => true,
    holdUndoStep: () => {
      log.push('hold')
      return () => {}
    },
    onForeignEdit: () => () => {},
    historyDepth: () => ({ undo: 0, redo: 0 }),
    undo: () => false,
    redo: () => false,
    enablesOutput: () => false,
    saveVersion: async () => void log.push('save'),
    layoutReady: (ms) => {
      log.push('wait')
      return layoutReady(ms)
    },
    watchGraphUpdate: () => ({ updated: async () => true, cancel: () => {} }),
    watchExecution: () => ({ editApplied: () => {}, settled: async () => true, cancel: () => {} }),
    now: () => 0,
    setTimeout: () => undefined,
    clearTimeout: () => {},
  })
  const edit = vi.fn(() => {
    log.push('edit')
    return Ok(1)
  })
  return { session, log, edit }
}

test('it waits before the version is saved and the undo step held, and looks again after that', async () => {
  let ready = () => {}
  const measured = new Promise<boolean>((resolve) => (ready = () => resolve(true)))
  const { session, log, edit } = setup(() => measured)
  const outcome = session.run(caller, edit, { editsLayout: true })
  await new Promise((resolve) => setTimeout(resolve))
  expect(log).toEqual(['wait'])
  ready()
  expect((await outcome).ok).toBe(true)
  expect(log).toEqual(['wait', 'save', 'wait', 'hold', 'edit'])
  // The step is held already: another edit joins it.
  await session.run(caller, edit, { editsLayout: true })
  expect(log.slice(5)).toEqual(['wait', 'edit'])
})

test('at the deadline it is refused, with nothing saved, held or changed', async () => {
  const layoutReady = vi.fn(async () => false)
  const { session, log, edit } = setup(layoutReady)
  const deadline = EDIT_MIN_REMAINING_MS + 500
  const outcome = await session.run(caller, edit, { editsLayout: true, deadline })
  expect(outcome.ok ? undefined : outcome.error.payload).toBe(NOT_MEASURED_ERROR)
  expect(layoutReady).toHaveBeenCalledExactlyOnceWith(500)
  expect(log).toEqual(['wait'])
})

test('an edit that cannot change the layout does not wait', async () => {
  const { session, log, edit } = setup(async () => false)
  expect((await session.run(caller, edit)).ok).toBe(true)
  expect(log).toEqual(['save', 'hold', 'edit'])
})

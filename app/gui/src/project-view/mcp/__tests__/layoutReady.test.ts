/** @file An edit of the layout waits until the graph can be laid out (`EditSessionDeps.layout`). */
import { Ok, type Result } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import {
  EDIT_MIN_REMAINING_MS,
  EditSession,
  LAYOUT_WAIT_MS,
  LIVE_EDIT_ERROR,
  NOT_MEASURED_ERROR,
  NOT_ON_SCREEN_ERROR,
  PROJECT_CLOSED_ERROR,
} from '../editSession'
import { layoutReadiness } from '../projectEvents'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const claude = { kind: 'external', name: 'claude-code' } as const
const errorOf = (result: Result<unknown>) => (result.ok ? undefined : result.error.payload)

function setup() {
  const log: string[] = []
  const isLayoutReady = ref(true)
  const state = { active: true, live: false }
  const onSave = vi.fn()
  const session = new EditSession({
    isLive: () => state.live,
    isActive: () => state.active,
    holdUndoStep: () => {
      log.push('hold')
      return () => void log.push('release')
    },
    onForeignEdit: () => () => {},
    historyDepth: () => ({ undo: 0, redo: 0 }),
    undo: () => false,
    redo: () => false,
    enablesOutput: () => false,
    saveVersion: async () => {
      log.push('save')
      onSave()
    },
    layout: layoutReadiness(() => ({ isLayoutReady: isLayoutReady.value })),
    watchGraphUpdate: () => ({ updated: async () => true, cancel: () => {} }),
    watchExecution: () => ({ editApplied: () => {}, settled: async () => true, cancel: () => {} }),
    now: () => Date.now(),
    setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  })
  const run = (editsLayout = true, deadline?: number) =>
    session.run(
      claude,
      () => {
        log.push('edit')
        return Ok(1)
      },
      { editsLayout, ...(deadline != null ? { deadline } : {}) },
    )
  return { session, log, run, isLayoutReady, state, onSave }
}
const flush = () => vi.advanceTimersByTimeAsync(0)

test('it waits before a version is saved and an undo step held', async () => {
  const { log, run, isLayoutReady } = setup()
  isLayoutReady.value = false
  const outcome = run()
  await flush()
  expect(log).toEqual([])
  isLayoutReady.value = true
  expect((await outcome).ok).toBe(true)
  expect(log).toEqual(['save', 'hold', 'edit'])
})

test('a step that is held already ends before the wait', async () => {
  const { log, run, isLayoutReady } = setup()
  await run()
  isLayoutReady.value = false
  const outcome = run()
  await flush()
  expect(log.slice(3)).toEqual(['release'])
  isLayoutReady.value = true
  await outcome
  expect(log.slice(4)).toEqual(['save', 'hold', 'edit'])
})

test('it looks again after the version was saved', async () => {
  const { log, run, isLayoutReady, onSave } = setup()
  // Another method is opened while the version is saved.
  onSave.mockImplementation(() => (isLayoutReady.value = false))
  const outcome = run()
  await vi.advanceTimersByTimeAsync(LAYOUT_WAIT_MS)
  expect(errorOf(await outcome)).toBe(NOT_MEASURED_ERROR)
  expect(log).toEqual(['save'])
})

test.each([
  ['without a deadline', undefined, LAYOUT_WAIT_MS],
  ['with a nearer deadline', EDIT_MIN_REMAINING_MS + 500, 500],
])('the wait ends by itself, with nothing saved, held or changed: %s', async (_, left, ms) => {
  const { log, run, isLayoutReady } = setup()
  isLayoutReady.value = false
  const done = vi.fn()
  const outcome = run(true, left && Date.now() + left).then((result) => {
    done()
    return result
  })
  await vi.advanceTimersByTimeAsync(ms - 1)
  expect(done).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(errorOf(await outcome)).toBe(NOT_MEASURED_ERROR)
  expect(log).toEqual([])
})

test('closing the project ends the wait at once', async () => {
  const { session, run, isLayoutReady } = setup()
  isLayoutReady.value = false
  const outcome = run()
  await flush()
  session.dispose()
  expect(errorOf(await outcome)).toBe(PROJECT_CLOSED_ERROR)
})

test.each([
  ['active', false, NOT_ON_SCREEN_ERROR],
  ['live', true, LIVE_EDIT_ERROR],
] as const)(
  'after the wait the answer is the reason of that moment: %s',
  async (key, value, error) => {
    const { run, isLayoutReady, state } = setup()
    isLayoutReady.value = false
    const outcome = run()
    await flush()
    state[key] = value
    await vi.advanceTimersByTimeAsync(LAYOUT_WAIT_MS)
    expect(errorOf(await outcome)).toBe(error)
  },
)

test('an edit that cannot change the layout does not wait', async () => {
  const { log, run, isLayoutReady } = setup()
  isLayoutReady.value = false
  expect((await run(false)).ok).toBe(true)
  expect(log).toEqual(['save', 'hold', 'edit'])
})

test('whether it is ready is not worked out while a change is applied', async () => {
  const change = ref(0)
  let isApplying = false
  const readiness = computed(() => {
    expect(isApplying).toBe(false)
    return change.value > 1
  })
  const { watch } = layoutReadiness(() => ({ isLayoutReady: readiness.value }))
  const layout = watch()
  const ready = layout.ready(1000)
  for (let i = 0; i < 2; i++) {
    isApplying = true
    change.value++
    isApplying = false
    await nextTick()
  }
  expect(await ready).toBe(true)
})

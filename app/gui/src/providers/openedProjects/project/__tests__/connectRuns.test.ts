/** @file The run model as the execution context and the Language Server feed it. */
import { connectRuns } from '$/providers/openedProjects/project/runs'
import { ObservableV2 } from 'lib0/observable'
import { expect, test, vi } from 'vitest'
import type { ContextId } from 'ydoc-shared/languageServerTypes'

test('starts and ends come from the context, a Stop goes to the engine, a lost link ends all', () => {
  const context = Object.assign(new ObservableV2<any>(), {
    id: 'context' as ContextId,
    executionEnvironment: 'Design' as const,
  })
  const interrupt = vi.fn(async () => ({ ok: true as const, value: undefined }))
  const languageServer = Object.assign(new ObservableV2<any>(), {
    interruptExecutionContext: interrupt,
  })
  const runs = connectRuns(context as never, languageServer as never)
  context.emit('executionStarted', [true])
  expect(runs.phase).toBe('running')
  runs.stop()
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('context')
  context.emit('executionEnded', [true])
  expect(runs.phase).toBe('idle')
  expect(runs.stoppedRunWrote).toBe(true)
  context.emit('executionStarted', [])
  languageServer.emit('transport/closed', [])
  expect(runs.phase).toBe('idle')
})

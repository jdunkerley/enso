import { createNodeExecution } from '$/providers/openedProjects/project/nodeExecution'
import { createRunModel } from '$/providers/openedProjects/project/runs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { YjsChannel } from 'ydoc-channel'
import {
  FLUSH_DEADLINE_MS,
  moduleStateCovers,
  parseControlMessage,
  YDOC_CONTROL_CHANNEL,
} from 'ydoc-shared/ydocControl'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { createModuleFlusher, FLUSH_TIMEOUT_MS } from '../flush'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const NODE = 'f00d' as ExternalId

/**
 * A project whose ydoc server gets each edit `delayMs` late, and so the engine. `runs` is what was
 * run: the code that the engine had by then, and the arguments of `recompute`.
 */
function slowProject(delayMs: number) {
  const indexDoc = new Y.Doc()
  const guiDoc = new Y.Doc()
  const code = (doc: Y.Doc) => doc.getText('code').toJSON()
  const engineDoc = new Y.Doc()
  guiDoc.on('update', (update: Uint8Array) =>
    setTimeout(() => Y.applyUpdate(engineDoc, update), delayMs),
  )
  const server = new YjsChannel<string>(indexDoc, YDOC_CONTROL_CHANNEL)
  const requests: unknown[] = []
  server.subscribe((raw) => {
    const message = parseControlMessage(raw)
    if (message?.type !== 'flush') return
    requests.push(message)
    const answer = (reply: object) =>
      server.send(JSON.stringify({ type: 'flushed', id: message.id, ...reply }))
    const deadline = Date.now() + FLUSH_DEADLINE_MS
    const poll = setInterval(() => {
      const hasArrived = moduleStateCovers(engineDoc, message.modules[guiDoc.guid]!)
      if (!hasArrived && Date.now() < deadline) return
      clearInterval(poll)
      answer(hasArrived ? { ok: true } : { ok: false, error: 'The last edits did not arrive.' })
    }, 10)
  })

  const runs: unknown[] = []
  const ended = new Set<() => void>()
  const messages: string[] = []
  const state = createRunModel(async () => true)
  // The engine reports its runs: it has reported one.
  state.engineStarted()
  state.engineEnded({ wasStopped: false })
  const nodeExecution = createNodeExecution(
    {
      sendEdits: createModuleFlusher(indexDoc, () => [guiDoc]).sendEdits,
      executionContext: {
        recompute: (...args) => void runs.push([code(engineDoc), ...args]),
        once: ((_event: string, f: () => void) => void ended.add(f)) as never,
      },
      runs: state,
    },
    (reason) => messages.push(reason),
  )
  return {
    nodeExecution,
    state,
    runs,
    messages,
    requests,
    edit: (text: string) =>
      guiDoc.transact(() => {
        guiDoc.getText('code').delete(0, guiDoc.getText('code').length)
        guiDoc.getText('code').insert(0, text)
      }),
    endRun: () => ended.forEach((f) => f()),
  }
}

describe('a run that writes', () => {
  test.each([
    ['all nodes', ['all', 'Live']],
    ['one node', [undefined, undefined, [{ expressionId: NODE, executionEnvironment: 'Live' }]]],
  ])('of %s is asked for once the last edit has arrived', async (which, args) => {
    const project = slowProject(1_500)
    project.edit('value = 1')
    await vi.advanceTimersByTimeAsync(2_000)
    project.edit('value = 2')
    const { recomputeAll, recomputeOnce, isBeingRecomputed } = project.nodeExecution
    void (which === 'all nodes' ? recomputeAll('Live') : recomputeOnce(NODE, 'Live'))
    const isBusy = isBeingRecomputed(NODE as never)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(project.runs).toEqual([])
    expect(isBusy.value).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(project.runs).toEqual([['value = 2', ...args]])
    expect(isBusy.value).toBe(true)
    project.endRun()
    expect(isBusy.value).toBe(false)
    expect(project.messages).toEqual([])
    // The files are left to the engine's own save.
    expect(project.requests).toEqual([expect.objectContaining({ save: false })])
  })

  test('is not made if the last edit does not arrive, and the user is told', async () => {
    const project = slowProject(60_000)
    project.edit('value = 2')
    const isBusy = project.nodeExecution.isBeingRecomputed(NODE as never)
    void project.nodeExecution.recomputeAll('Live')
    void project.nodeExecution.recomputeOnce(NODE, 'Live')
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS)
    expect(project.runs).toEqual([])
    expect(project.messages).toEqual([
      'The last edits did not arrive.',
      'The last edits did not arrive.',
    ])
    expect(isBusy.value).toBe(false)
    // Not later either: the user has to ask again.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(project.runs).toEqual([])
  })

  test('without a new edit does not wait', async () => {
    const project = slowProject(1_500)
    project.edit('value = 1')
    await vi.advanceTimersByTimeAsync(2_000)
    void project.nodeExecution.recomputeAll('Live')
    await vi.advanceTimersByTimeAsync(20)
    expect(project.runs).toEqual([['value = 1', 'all', 'Live']])
  })
})

test('a run that does not write waits for nothing', async () => {
  const project = slowProject(1_500)
  project.edit('value = 1')
  void project.nodeExecution.recomputeAll()
  await vi.advanceTimersByTimeAsync(0)
  expect(project.runs).toEqual([['', 'all', undefined]])
  expect(project.requests).toEqual([])
})

describe('what the Write All button is told', () => {
  test('a run that writes is running from the press, and the stopped run then could write', async () => {
    const project = slowProject(1_500)
    project.edit('value = 1')
    void project.nodeExecution.recomputeAll('Live')
    expect(project.state.phase).toBe('running')
    await vi.advanceTimersByTimeAsync(2_000)
    project.state.engineStarted()
    project.state.stop()
    project.state.engineEnded({ wasStopped: true })
    expect(project.state.stoppedRunWrote).toBe(true)
  })

  test('a Stop while it waits for the edits writes nothing', async () => {
    const project = slowProject(1_500)
    project.edit('value = 1')
    void project.nodeExecution.recomputeAll('Live')
    void project.nodeExecution.recomputeOnce(NODE, 'Live')
    const isBusy = project.nodeExecution.isBeingRecomputed(NODE as never)
    await vi.advanceTimersByTimeAsync(500)
    project.state.stop()
    project.state.engineEnded({ wasStopped: true })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(project.runs).toEqual([])
    expect(project.messages).toEqual([])
    expect(isBusy.value).toBe(false)
    expect(project.state.phase).toBe('idle')
  })

  test('a run that was not made is not running', async () => {
    const project = slowProject(60_000)
    project.edit('value = 2')
    void project.nodeExecution.recomputeAll('Live')
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS)
    expect(project.state.phase).toBe('idle')
  })
})

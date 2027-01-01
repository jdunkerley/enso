/**
 * @file The execution context's call sampling: `setCallSample` edits the set of selections, which is
 * sent whole (`setCallSamples`) under a revision, and `callSamples` notifications fill
 * `frameSamples`.
 */
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { AbortScope } from '@/util/net'
import { ProjectPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { YjsChannel } from 'ydoc-channel'
import { LanguageServer } from 'ydoc-shared/languageServer'
import type {
  CallSampleEntry,
  ContextId,
  ExpressionUpdate,
  Uuid,
} from 'ydoc-shared/languageServerTypes'
import { YjsTransport } from 'ydoc-shared/util/net/YjsTransport'
import { DistributedProject, type ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { ExecutionContext } from '../executionContext'

const LAMBDA = '11111111-1111-1111-1111-111111111111' as ExternalId
const OTHER_LAMBDA = '22222222-2222-2222-2222-222222222222' as ExternalId
const THIRD_LAMBDA = '33333333-3333-3333-3333-333333333333' as ExternalId

interface Request {
  method: string
  params: Record<string, unknown>
}

// The clock is the test's own: the retries wait up to 30 s, and "nothing more is sent" must not
// depend on how fast the machine is.
beforeEach(() => void vi.useFakeTimers())

const scopes: AbortScope[] = []
afterEach(() => {
  for (const scope of scopes.splice(0)) scope.dispose('test end')
  vi.useRealTimers()
})

/** Let `ms` go by, and everything that is asked and answered meanwhile. */
const elapse = (ms: number) => vi.advanceTimersByTimeAsync(ms)

// Node's own, taken before any test fakes the timers: a turn of the real event loop, in which what
// is on its way arrives.
const realSetImmediate = setImmediate
const turn = () => new Promise<void>((resolve) => realSetImmediate(resolve))

/**
 * `vi.waitFor` without the waiting. With fake timers it still polls every 50 ms of real time, so a
 * retry 1.5 s away costs the test 1.5 s. This does what a poll of it does (move the clock on by
 * 50 ms and look, at once the first time) with only a turn of the event loop between two.
 */
async function eventually(check: () => void, { timeout = 1000 } = {}) {
  for (let waited = 50; ; waited += 50) {
    vi.advanceTimersByTime(50)
    try {
      return check()
    } catch (error) {
      if (waited >= timeout) throw error
    }
    await turn()
  }
}

/** An execution context connected to a stand-in Language Server that records the requests. */
function setup(
  options: {
    /** Answer `setCallSamples` with "method not found", as an engine without it does. */
    rejectSetCallSamples?: boolean
    /** The initialization reply lists no features (an engine that has none to list). */
    noFeatures?: boolean
    /**
     * After `skip` successful `setCallSamples` requests (default 0), the next `times` fail with an
     * internal error (as a timeout or any other transient failure does), then they succeed.
     */
    failSetCallSamples?: { times: number; skip?: number; code?: number }
    /** Hold the acknowledgment of `setCallSamples` until `releaseAck` (as a slow engine does). */
    holdAck?: boolean
    /** The first `times` `recompute` requests fail. */
    failRecompute?: number
    /**
     * The first `times` `setCallSamples` requests are taken by the engine, and their
     * acknowledgment is lost: the client gets an error that is no answer of the engine's (as a
     * timeout is).
     */
    loseAck?: number
  } = {},
) {
  let recomputeFailures = options.failRecompute ?? 0
  let lostAcks = options.loseAck ?? 0
  let holdAck = options.holdAck ?? false
  const heldAcks: (() => void)[] = []
  let failures = options.failSetCallSamples?.times ?? 0
  let skips = options.failSetCallSamples?.skip ?? 0
  const doc = new Y.Doc()
  const server = new YjsChannel<string>(doc, 'ls')
  const requests: Request[] = []
  server.subscribe((raw) => {
    const message = JSON.parse(raw)
    if (typeof message.method !== 'string' || message.id == null) return
    requests.push({ method: message.method, params: message.params })
    const result =
      message.method === 'session/initProtocolConnection' ?
        { contentRoots: [], ...(options.noFeatures ? {} : { features: ['callSamples'] }) }
      : message.method === 'executionContext/create' ?
        {
          contextId: message.params.contextId,
          canModify: { method: 'canModify', registerOptions: {} },
          receivesUpdates: { method: 'receivesUpdates', registerOptions: {} },
        }
      : null
    if (options.rejectSetCallSamples && message.method === 'executionContext/setCallSamples') {
      const error = { code: -32601, message: 'Method not found' }
      queueMicrotask(() => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error })))
      return
    }
    if (failures > 0 && message.method === 'executionContext/setCallSamples' && skips-- <= 0) {
      failures--
      const error = { code: options.failSetCallSamples?.code ?? -32603, message: 'Failed' }
      queueMicrotask(() => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error })))
      return
    }
    if (lostAcks > 0 && message.method === 'executionContext/setCallSamples') {
      lostAcks--
      const error = { message: 'Request timed out' }
      queueMicrotask(() => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error })))
      return
    }
    if (recomputeFailures > 0 && message.method === 'executionContext/recompute') {
      recomputeFailures--
      const error = { code: -32603, message: 'Failed' }
      queueMicrotask(() => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error })))
      return
    }
    const reply = () => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    if (
      holdAck &&
      (message.method === 'executionContext/setCallSamples' ||
        message.method === 'executionContext/setExecutionEnvironment')
    )
      heldAcks.push(reply)
    else queueMicrotask(reply)
  })
  /** Acknowledge what was held, and acknowledge the rest at once from now on. */
  const releaseAck = () => {
    holdAck = false
    for (const reply of heldAcks.splice(0)) reply()
  }
  /** Hold the acknowledgments again. */
  const holdAcks = () => (holdAck = true)
  const notify = (method: string, params: object) =>
    server.send(JSON.stringify({ jsonrpc: '2.0', method, params }))
  const ls = new LanguageServer(crypto.randomUUID() as Uuid, new YjsTransport(doc, 'ls'))
  const abort = new AbortScope()
  scopes.push(abort)
  const main = ProjectPath.create(undefined, 'Main' as Identifier)
  const project = new DistributedProject(new Y.Doc())
  /** The visualization slots the context wrote, by request id (a subdoc the project gets on demand). */
  const visDoc = new Y.Doc()
  project.adoptVisualizationsDoc(visDoc)
  const slots = () => [...visDoc.getMap('slots').keys()]
  const context = new ExecutionContext(
    ls,
    {
      methodPointer: { module: main, definedOnType: main, name: 'main' as Identifier },
      positionalArgumentsExpressions: [],
    },
    abort,
    mockProjectNameStore(),
    project,
  )
  const sampleRequests = () =>
    requests.filter((r) => r.method === 'executionContext/setCallSamples').map((r) => r.params)
  const methods = () => requests.map((r) => r.method)
  const environmentRequests = () =>
    requests
      .filter((r) => r.method === 'executionContext/setExecutionEnvironment')
      .map((r) => r.params.executionEnvironment)
  const creations = () => requests.filter((r) => r.method === 'executionContext/create').length
  return {
    ls,
    context,
    notify,
    sampleRequests,
    creations,
    methods,
    releaseAck,
    holdAcks,
    slots,
    environmentRequests,
  }
}

/** A body value in the item shape of `expressionUpdates`. */
function value(
  expressionId: ExternalId,
  type = 'Standard.Base.Data.Numbers.Integer',
): ExpressionUpdate {
  return {
    expressionId,
    type: [type],
    hiddenType: [],
    profilingInfo: [],
    fromCache: false,
    payload: { type: 'Value' },
  }
}

/** The engine's answer to the selection of `requestedCall`, when the lambda ran `totalCalls` times. */
function entry(
  expressionId: ExternalId,
  requestedCall: number,
  totalCalls: number,
  extra: Partial<CallSampleEntry> = {},
): CallSampleEntry {
  return {
    expressionId,
    requestedCall,
    status: totalCalls >= requestedCall ? 'sampled' : 'notReached',
    snapshot: 1,
    totalCalls,
    failedCalls: 0,
    ...(totalCalls >= requestedCall ? { values: [], unavailable: [] } : {}),
    ...extra,
  }
}

const selection = (expressionId: ExternalId, call: number) => ({ expressionId, call })

/** Silence the failure reports of a test whose requests fail on purpose. */
async function withConsoleSilenced(body: () => Promise<void>) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await body()
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
}

test('setCallSample sends the whole set under a revision, and an empty set clears it', async () => {
  const { context, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 2)
  await eventually(() => expect(sampleRequests()).toHaveLength(1))
  expect(sampleRequests()[0]).toEqual({
    contextId: context.id,
    revision: expect.any(Number),
    selections: [selection(LAMBDA, 2)],
  })
  context.setCallSample(OTHER_LAMBDA, 1)
  await eventually(() => expect(sampleRequests()).toHaveLength(2))
  // The set replaces the previous one in full: it names both lambdas.
  expect(sampleRequests()[1]!.selections).toEqual([
    selection(LAMBDA, 2),
    selection(OTHER_LAMBDA, 1),
  ])
  expect(sampleRequests()[1]!.revision).toBeGreaterThan(sampleRequests()[0]!.revision as number)
  context.setCallSample(LAMBDA, null)
  context.setCallSample(OTHER_LAMBDA, null)
  await eventually(() => expect(sampleRequests().at(-1)?.selections).toEqual([]))
})

test('an unchanged selection is not sent again', async () => {
  const { context, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(sampleRequests()).toHaveLength(1))
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(OTHER_LAMBDA, 3)
  await eventually(() => expect(sampleRequests()).toHaveLength(2))
  expect(sampleRequests()[1]!.selections).toEqual([
    selection(LAMBDA, 1),
    selection(OTHER_LAMBDA, 3),
  ])
  // Nothing follows: the unchanged one did not make a request of its own.
  await elapse(50)
  expect(sampleRequests()).toHaveLength(2)
})

test('clearing a selection nothing was sent for sends nothing', async () => {
  const { context, sampleRequests, creations } = setup()
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(LAMBDA, null)
  await eventually(() => expect(creations()).toBe(1))
  await elapse(50)
  // Not even the empty set: the engine holds nothing, and is told nothing.
  expect(sampleRequests()).toHaveLength(0)
})

test('a selected lambda is pending at once, and a callSamples message answers it', async () => {
  const { context, notify } = setup()
  expect(context.frameSamples.has(LAMBDA)).toBe(false)
  context.setCallSample(LAMBDA, 2)
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ state: 'pending', call: 2 })
  const answer = entry(LAMBDA, 2, 3)
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [answer] })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ entry: answer, last: answer })
})

test('a stopped call sample answers the selection, with what it had computed', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  const answer = entry(LAMBDA, 1, 1, {
    status: 'stopped',
    values: [value(OTHER_LAMBDA)],
    unavailable: [{ expressionId: THIRD_LAMBDA, reason: 'stopped' }],
  })
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [answer] })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('stopped'))
  const sample = context.frameSamples.get(LAMBDA)!
  expect([...sample.infos.keys()]).toEqual([OTHER_LAMBDA])
  expect(sample.unavailable.get(THIRD_LAMBDA)).toBe('stopped')
})

test('a callSamples message for another context is ignored', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSamples', {
    contextId: crypto.randomUUID() as ContextId,
    revision: 2,
    samples: [entry(LAMBDA, 1, 3)],
  })
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 2,
    samples: [entry(OTHER_LAMBDA, 1, 1)],
  })
  await eventually(() => expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
})

test('an entry for a lambda that is not selected is ignored', async () => {
  const { context, notify } = setup()
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [entry(LAMBDA, 1, 3), entry(OTHER_LAMBDA, 1, 3)],
  })
  await eventually(() => expect(context.frameSamples.has(OTHER_LAMBDA)).toBe(true))
  await eventually(() => expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.has(LAMBDA)).toBe(false)
})

test('an entry with an older revision only refreshes the last counts', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [entry(LAMBDA, 1, 4)],
  })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  // The call is changed (revision 2); a run that started before still answers call 1.
  context.setCallSample(LAMBDA, 3)
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ state: 'pending', selectedAt: 2 })
  const late = entry(LAMBDA, 1, 1)
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [late] })
  // Even an entry that looks like an answer to call 3 (from a run that did not see the change).
  const stale = entry(LAMBDA, 3, 6)
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [stale] })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.last).toEqual(stale))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
  expect(context.frameSamples.get(LAMBDA)?.entry).toBeUndefined()
  // The answer of a run that started at the new revision is taken.
  const answer = entry(LAMBDA, 3, 4)
  notify('executionContext/callSamples', { contextId: context.id, revision: 2, samples: [answer] })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.get(LAMBDA)?.entry).toEqual(answer)
})

test('an entry for another call than the one selected does not answer, whatever its revision', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 3)
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 5,
    samples: [entry(LAMBDA, 1, 4)],
  })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.last?.requestedCall).toBe(1))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
})

test('notReached, notEvaluated and notFound map to their states', async () => {
  const { context, notify } = setup()
  const third = '33333333-3333-3333-3333-333333333333' as ExternalId
  for (const id of [LAMBDA, OTHER_LAMBDA, third]) context.setCallSample(id, 5)
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 3,
    samples: [
      entry(LAMBDA, 5, 3),
      { ...entry(OTHER_LAMBDA, 5, 0), status: 'notEvaluated' },
      { ...entry(third, 5, 0), status: 'notFound' },
    ],
  })
  await eventually(() => expect(context.frameSamples.get(third)?.state).toBe('notFound'))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('notReached')
  expect(context.frameSamples.get(LAMBDA)?.entry?.totalCalls).toBe(3)
  expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('notEvaluated')
})

test('pending keeps the last entry and the last values for the stepper and the layout', async () => {
  const { context, notify } = setup()
  const first = '44444444-4444-4444-4444-444444444444' as ExternalId
  context.setCallSample(LAMBDA, 1)
  const answer = entry(LAMBDA, 1, 4, {
    failedCalls: 2,
    firstFailedCall: 3,
    values: [value(first)],
    unavailable: [{ expressionId: OTHER_LAMBDA, reason: 'notExecuted' }],
  })
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [answer] })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  const sampled = context.frameSamples.get(LAMBDA)!
  expect(sampled.infos.get(first)?.typeInfo).toBeDefined()
  expect(sampled.unavailable.get(OTHER_LAMBDA)).toBe('notExecuted')
  context.setCallSample(LAMBDA, 3)
  const pending = context.frameSamples.get(LAMBDA)!
  expect(pending.state).toBe('pending')
  expect(pending.entry).toBeUndefined()
  expect(pending.last).toEqual(answer)
  expect(pending.infos).toBe(sampled.infos)
})

test('an entry sent again with the same snapshot keeps the values it built', async () => {
  const { context, notify } = setup()
  const first = '44444444-4444-4444-4444-444444444444' as ExternalId
  context.setCallSample(LAMBDA, 1)
  const answer = entry(LAMBDA, 1, 4, { values: [value(first)] })
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [answer] })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  const infos = context.frameSamples.get(LAMBDA)!.infos
  // The entry as the context stored it (the message carries a copy).
  const stored = context.frameSamples.get(LAMBDA)!.entry
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [{ ...answer }],
  })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.entry).not.toBe(stored))
  expect(context.frameSamples.get(LAMBDA)?.infos).toBe(infos)
  // A new snapshot builds them afresh.
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [{ ...answer, snapshot: 2, values: [value(first, 'Standard.Base.Data.Text.Text')] }],
  })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.infos).not.toBe(infos))
})

test('clearing the selection drops the sample', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [entry(LAMBDA, 1, 4)],
  })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  context.setCallSample(LAMBDA, null)
  expect(context.frameSamples.has(LAMBDA)).toBe(false)
})

test('the selections are sent again after the context is recreated, and are pending again', async () => {
  const { ls, context, notify, sampleRequests, creations } = setup()
  context.setCallSample(LAMBDA, 2)
  context.setCallSample(OTHER_LAMBDA, 1)
  await eventually(() => expect(sampleRequests().length).toBeGreaterThan(0))
  context.setCallSample(OTHER_LAMBDA, null)
  await eventually(() =>
    expect(sampleRequests().at(-1)?.selections).toEqual([selection(LAMBDA, 2)]),
  )
  const answer = entry(LAMBDA, 2, 4)
  notify('executionContext/callSamples', { contextId: context.id, revision: 3, samples: [answer] })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  const before = sampleRequests().length
  const lastRevision = sampleRequests().at(-1)!.revision as number
  // The connection was lost: the context on the server is gone and is created again.
  ls.emit('transport/closed', [])
  await eventually(() => expect(creations()).toBe(2))
  await eventually(() => expect(sampleRequests().length).toBe(before + 1))
  // Only the live selection is sent, under a new revision.
  const resent = sampleRequests().at(-1)!
  expect(resent.selections).toEqual([selection(LAMBDA, 2)])
  expect(resent.revision).toBeGreaterThan(lastRevision)
  // No sample of the context before answers it; its counts stay for the stepper.
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ state: 'pending', last: answer })
  // An answer of the old context's revision does not count either.
  notify('executionContext/callSamples', { contextId: context.id, revision: 3, samples: [answer] })
  await elapse(20)
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: resent.revision,
    samples: [answer],
  })
  await eventually(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
})

test('no features in the initialization reply means unsupported, and no request is sent', async () => {
  const { context, sampleRequests, creations } = setup({ noFeatures: true })
  let configured = 0
  context.on('visualizationsConfigured', () => configured++)
  context.setCallSample(LAMBDA, 2)
  await eventually(() => expect(context.callSamplingUnsupported).toBe(true))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('unsupported')
  // Later selections are unsupported too, and the synchronisation goes on to the visualizations.
  context.setCallSample(OTHER_LAMBDA, 1)
  expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('unsupported')
  const before = configured
  await eventually(() => expect(configured).toBeGreaterThan(before))
  expect(creations()).toBe(1)
  expect(sampleRequests()).toEqual([])
})

test('an engine answering "method not found" is unsupported, and is not asked again', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ rejectSetCallSamples: true })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    // The sync reaches the visualization step although the request was rejected.
    await eventually(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    expect(context.callSamplingUnsupported).toBe(true)
    expect(context.frameSamples.get(LAMBDA)?.state).toBe('unsupported')
    context.setCallSample(OTHER_LAMBDA, 1)
    const before = configured
    await eventually(() => expect(configured).toBeGreaterThan(before))
    expect(sampleRequests()).toHaveLength(1)
  }))

test('an engine without call sampling is asked again once the context is recreated', () =>
  withConsoleSilenced(async () => {
    const { ls, context, sampleRequests, creations } = setup({ rejectSetCallSamples: true })
    context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(context.callSamplingUnsupported).toBe(true))
    expect(sampleRequests()).toHaveLength(1)
    // A new context may be on another engine (restarted, updated): it is asked again.
    ls.emit('transport/closed', [])
    await eventually(() => expect(creations()).toBe(2))
    await eventually(() => expect(sampleRequests()).toHaveLength(2))
    expect(sampleRequests()[1]!.selections).toEqual([selection(LAMBDA, 2)])
    await eventually(() => expect(context.callSamplingUnsupported).toBe(true))
  }))

test('a rejected request does not block the synchronisation that follows, and is sent again', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSamples: { times: 2 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    // Tried once in the sync, which goes on to the visualizations; the lambda stays pending.
    await eventually(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
    expect(context.callSamplingUnsupported).toBe(false)
    // The next synchronisation sends the whole set again (and fails again), then it goes through.
    context.setCallSample(OTHER_LAMBDA, 1)
    await eventually(() => expect(sampleRequests()).toHaveLength(3))
    expect(sampleRequests()[2]!.selections).toEqual([
      selection(LAMBDA, 2),
      selection(OTHER_LAMBDA, 1),
    ])
    // It is not sent again once it succeeded.
    await elapse(100)
    expect(sampleRequests()).toHaveLength(3)
  }))

test('a transient failure is retried without any other activity', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSamples: { times: 1 } })
    context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(sampleRequests()).toHaveLength(2), { timeout: 3000 })
    expect(sampleRequests()[1]).toEqual(sampleRequests()[0])
    // It succeeded: nothing more is sent.
    await elapse(1200)
    expect(sampleRequests()).toHaveLength(2)
  }))

test('a request that keeps failing is retried ever more slowly, and blocks nothing', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSamples: { times: 100 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(configured).toBeGreaterThan(0))
    await eventually(() => expect(sampleRequests()).toHaveLength(2), { timeout: 3000 })
    // The first retry waits half a second, the next twice that: not a loop.
    await elapse(600)
    expect(sampleRequests().length).toBeLessThanOrEqual(2)
    // Other synchronisations go through meanwhile.
    const before = configured
    context.setCallSample(OTHER_LAMBDA, 1)
    await eventually(() => expect(configured).toBeGreaterThan(before))
  }))

test('the failure is reported once', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  return (async () => {
    try {
      const { context, sampleRequests } = setup({ failSetCallSamples: { times: 3 } })
      context.setCallSample(LAMBDA, 2)
      await eventually(() => expect(sampleRequests()).toHaveLength(3), { timeout: 5000 })
      const reports = [...warn.mock.calls, ...error.mock.calls].filter((args) =>
        String(args[0]).includes('sampled calls'),
      )
      expect(reports).toHaveLength(1)
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })()
})

test('a selection made while the features are awaited is sent under the revision of the set sent', async () => {
  const { ls, context, notify, sampleRequests } = setup()
  let release!: () => void
  const gate = new Promise<readonly string[]>(
    (resolve) => (release = () => resolve(['callSamples'])),
  )
  const features = vi.spyOn(ls, 'features', 'get').mockReturnValue(gate)
  context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(features).toHaveBeenCalled())
  // A second frame opens in the gap.
  context.setCallSample(OTHER_LAMBDA, 2)
  release()
  await eventually(() => expect(sampleRequests().length).toBeGreaterThan(0))
  // The first request is the one the engine runs for (a repeat of the same set schedules no run).
  const sent = sampleRequests()[0]!
  expect(sent.selections).toEqual([selection(LAMBDA, 1), selection(OTHER_LAMBDA, 2)])
  // The engine answers the set it got, under the revision it got: it answers both selections.
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: sent.revision,
    samples: [entry(LAMBDA, 1, 3), entry(OTHER_LAMBDA, 2, 3)],
  })
  await eventually(() => expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled')
})

test('a request the engine refuses for good (an invalid selection, no access) is not retried', () =>
  withConsoleSilenced(async () => {
    for (const code of [2008, 100]) {
      const { context, sampleRequests } = setup({ failSetCallSamples: { times: 100, code } })
      let configured = 0
      context.on('visualizationsConfigured', () => configured++)
      context.setCallSample(LAMBDA, 2)
      await eventually(() => expect(configured).toBeGreaterThan(0))
      // The retry would come after half a second: it never does, for a request that cannot succeed.
      await elapse(900)
      expect(sampleRequests()).toHaveLength(1)
    }
  }))

test('a new context forgets the failures of the one before: no retry waits, the failure is reported again', () =>
  withConsoleSilenced(async () => {
    const { ls, context, sampleRequests, creations } = setup({
      failSetCallSamples: { times: 1, skip: 0 },
    })
    context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(sampleRequests()).toHaveLength(1))
    // The connection is lost before the retry (500 ms) comes: the new context sends the set at once.
    ls.emit('transport/closed', [])
    await eventually(() => expect(creations()).toBe(2))
    await eventually(() => expect(sampleRequests()).toHaveLength(2))
    // The timer of the old context's failure is gone: nothing more is sent after it would have fired.
    await elapse(800)
    expect(sampleRequests()).toHaveLength(2)
  }))

/** Select `call` of `LAMBDA` and let the engine answer it (a sampled call 1 of `total` by default). */
async function answered(ctx: ReturnType<typeof setup>, call: number, total = 3) {
  ctx.context.setCallSample(LAMBDA, call)
  await eventually(() => expect(ctx.sampleRequests().length).toBeGreaterThan(0))
  const sent = ctx.sampleRequests().at(-1)!
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: sent.revision,
    samples: [entry(LAMBDA, call, total)],
  })
  await eventually(() => expect(ctx.context.frameSamples.get(LAMBDA)?.entry).toBeDefined())
  return sent
}
const recomputes = (ctx: ReturnType<typeof setup>) =>
  ctx.methods().filter((m) => m === 'executionContext/recompute').length

type Ctx = ReturnType<typeof setup>

/** The latest `setCallSamples` request, and the `callSamples` message the engine would answer it with. */
const lastRequest = (ctx: Ctx) => ctx.sampleRequests().at(-1)!
const replay = (ctx: Ctx, call: number, total = 3, snapshot = 1) =>
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: lastRequest(ctx).revision,
    samples: [entry(LAMBDA, call, total, { snapshot })],
  })
const state = (ctx: Ctx) => ctx.context.frameSamples.get(LAMBDA)

test('stepped away from and back before a request goes out: one set, one recompute, and the replayed answer is taken', async () => {
  const ctx = setup()
  const held = await answered(ctx, 1)
  const before = ctx.sampleRequests().length
  // Coalesced: the request for 2 never goes out.
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(before + 1))
  // The same content under a new revision: the engine runs nothing, so one recompute follows.
  expect(lastRequest(ctx).revision).toBeGreaterThan(held.revision as number)
  expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 1)])
  await eventually(() => expect(recomputes(ctx)).toBe(1))
  // Never promoted client-side: the old answer is history, the frame waits for the replay.
  expect(state(ctx)?.state).toBe('pending')
  expect(state(ctx)?.entry).toBeUndefined()
  replay(ctx, 1, 4, 1)
  await eventually(() => expect(state(ctx)?.state).toBe('sampled'))
  expect(state(ctx)?.entry?.totalCalls).toBe(4)
  await elapse(100)
  expect(recomputes(ctx)).toBe(1)
})

test('a frame closed and opened within one synchronisation sends the set and recomputes once', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  const before = ctx.sampleRequests().length
  ctx.context.setCallSample(LAMBDA, null)
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(before + 1))
  await eventually(() => expect(recomputes(ctx)).toBe(1))
  expect(state(ctx)?.state).toBe('pending')
  replay(ctx, 1)
  await eventually(() => expect(state(ctx)?.state).toBe('sampled'))
})

test('stepped to B and back to A while the acknowledgment for B is held: A is a change of what the engine holds, and no recompute', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  ctx.holdAcks()
  ctx.context.setCallSample(LAMBDA, 2)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 2)]))
  ctx.context.setCallSample(LAMBDA, 1)
  ctx.releaseAck()
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 1)]))
  await elapse(100)
  // The engine held 2 when it took 1: it runs by itself. The frame is not "A, answered".
  expect(recomputes(ctx)).toBe(0)
  expect(state(ctx)?.state).toBe('pending')
  // B's late answer (the engine's run for 2, under B's revision) says nothing of A.
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: lastRequest(ctx).revision,
    samples: [entry(LAMBDA, 2, 3)],
  })
  await elapse(50)
  expect(state(ctx)?.state).toBe('pending')
  replay(ctx, 1)
  await eventually(() => expect(state(ctx)?.state).toBe('sampled'))
  expect(state(ctx)?.entry?.requestedCall).toBe(1)
})

test('stepped to 2 and then 3 before the acknowledgment for 2: 3 is sent, whatever the engine held', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  ctx.holdAcks()
  ctx.context.setCallSample(LAMBDA, 2)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 2)]))
  ctx.context.setCallSample(LAMBDA, 3)
  ctx.releaseAck()
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 3)]))
  await elapse(100)
  expect(recomputes(ctx)).toBe(0)
  expect(state(ctx)?.call).toBe(3)
})

test('a late answer for A, arriving while stepped to C, does not make A current when the frame returns to it', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  ctx.context.setCallSample(LAMBDA, 3)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 3)]))
  // The run for 1 ends late: its entry arrives under the revision of C's selection or older.
  replay(ctx, 1, 3, 9)
  await elapse(50)
  expect(state(ctx)?.state).toBe('pending')
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 1)]))
  // Back to A: waiting for A's own answer, not the late entry as the current one.
  expect(state(ctx)?.state).toBe('pending')
  expect(state(ctx)?.entry).toBeUndefined()
})

test('a request whose outcome is unknown is sent again, and followed by a recompute once', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 1 } })
    ctx.context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2), { timeout: 3000 })
    // It cannot tell whether the engine took the first: it recomputes once, to be sure.
    await eventually(() => expect(recomputes(ctx)).toBe(1))
    await elapse(200)
    expect(recomputes(ctx)).toBe(1)
  }))

test('a new context holds nothing: the first set is a change, and no recompute follows it', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  ctx.ls.emit('transport/closed', [])
  await eventually(() => expect(ctx.creations()).toBe(2))
  await eventually(() => expect(ctx.sampleRequests().length).toBeGreaterThanOrEqual(2))
  await elapse(100)
  expect(recomputes(ctx)).toBe(0)
})

test('a failed recompute is retried with the backoff, never dropped and never in a loop', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failRecompute: 2 })
    await answered(ctx, 1)
    ctx.context.setCallSample(LAMBDA, 2)
    ctx.context.setCallSample(LAMBDA, 1)
    await eventually(() => expect(recomputes(ctx)).toBe(1))
    // The retry waits (500 ms, then 1 s): no spinning at one revision.
    await elapse(300)
    expect(recomputes(ctx)).toBe(1)
    await eventually(() => expect(recomputes(ctx)).toBe(3), { timeout: 5000 })
    await elapse(300)
    expect(recomputes(ctx)).toBe(3)
  }))

test('the same set in another order is not sent again after it was refused for good', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 100, code: 2008 } })
    ctx.context.setCallSample(LAMBDA, 2)
    ctx.context.setCallSample(OTHER_LAMBDA, 1)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(1))
    // The same content, the other way round in the map.
    ctx.context.setCallSample(LAMBDA, null)
    ctx.context.setCallSample(OTHER_LAMBDA, null)
    ctx.context.setCallSample(OTHER_LAMBDA, 1)
    ctx.context.setCallSample(LAMBDA, 2)
    await elapse(300)
    expect(ctx.sampleRequests()).toHaveLength(1)
  }))

test('a set refused for good is not sent again unchanged by an unrelated synchronisation', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 100, code: 2008 } })
    ctx.context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(1))
    // Another synchronisation (a visualization, say) finds the same set to send.
    ctx.context.setVisualization(crypto.randomUUID() as Uuid, null)
    ctx.context.recompute()
    await elapse(300)
    expect(ctx.sampleRequests()).toHaveLength(1)
    // A changed set is sent.
    ctx.context.setCallSample(LAMBDA, 3)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
  }))

const OTHER = OTHER_LAMBDA
test('two answered frames: one stepped away from and back while the other closes, the engine runs nothing and one recompute follows', async () => {
  const ctx = setup()
  ctx.context.setCallSample(LAMBDA, 1)
  ctx.context.setCallSample(OTHER, 1)
  await eventually(() => expect(ctx.sampleRequests().length).toBeGreaterThan(0))
  await eventually(() => expect(lastRequest(ctx).selections).toHaveLength(2))
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: lastRequest(ctx).revision,
    samples: [entry(LAMBDA, 1, 3), entry(OTHER, 1, 3)],
  })
  await eventually(() => expect(state(ctx)?.state).toBe('sampled'))
  const before = ctx.sampleRequests().length
  // One synchronisation: the set goes from {A1, X1} to {A1}, which removes a selection and adds or
  // changes none: the engine runs nothing, and A waits for an answer to the new revision.
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  ctx.context.setCallSample(OTHER, null)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(before + 1))
  expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 1)])
  await eventually(() => expect(recomputes(ctx)).toBe(1))
})

test('a recompute made unnecessary by a newer set that changes the call is not sent', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  const before = ctx.sampleRequests().length
  ctx.holdAcks()
  // The same content under a new revision, its acknowledgment held; then a different call.
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(before + 1))
  ctx.context.setCallSample(LAMBDA, 3)
  ctx.releaseAck()
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 3)]))
  await elapse(150)
  // The engine runs for 3 by itself, and answers it: nothing to recompute.
  expect(recomputes(ctx)).toBe(0)
})

test('an acknowledgment that is lost leaves the held set unknown, and closing the frame still sends the empty set', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ loseAck: 1 })
    ctx.context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(1))
    // The engine has the set; the client does not know. The frame closes before the retry.
    ctx.context.setCallSample(LAMBDA, null)
    await eventually(() => expect(lastRequest(ctx).selections).toEqual([]), { timeout: 3000 })
  }))

test('a set refused for good is reported as not reported, with the reason, until the set changes', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 1, code: 2008 } })
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
    ctx.context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/refused/))
    // The set changes, and is taken: the frame is reported on again.
    ctx.context.setCallSample(LAMBDA, 3)
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
  }))

/** Let every retry of a request that keeps failing go by. */
const exhaustRetries = () => elapse(10 * 31_000)

test('a request that keeps failing is given up on after a few retries, with one report', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 1000 } })
    ctx.context.setCallSample(LAMBDA, 2)
    await exhaustRetries()
    const sent = ctx.sampleRequests().length
    // The first attempt and 8 retries.
    expect(sent).toBe(9)
    expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/did not answer/)
    // No more attempts, however long it waits.
    await exhaustRetries()
    expect(ctx.sampleRequests()).toHaveLength(sent)
    // An answer that does come (the engine took the set after all) restores the picker.
    replay(ctx, 2)
    await eventually(() => expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined())
    expect(state(ctx)?.state).toBe('sampled')
    // A changed set is tried again.
    ctx.context.setCallSample(LAMBDA, 3)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(sent + 1))
  }))

test('a set that was given up on is not sent again by an unrelated synchronisation', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 9 } })
    ctx.context.setCallSample(LAMBDA, 2)
    await exhaustRetries()
    const sent = ctx.sampleRequests().length
    ctx.context.setVisualization(crypto.randomUUID() as Uuid, null)
    await elapse(1000)
    expect(ctx.sampleRequests()).toHaveLength(sent)
    // A new context is another matter: it is asked.
    ctx.ls.emit('transport/closed', [])
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(sent + 1))
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
  }))

test('a recompute that was given up on is not tried again by an unrelated synchronisation', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failRecompute: 1000 })
    await answered(ctx, 1)
    ctx.context.setCallSample(LAMBDA, 2)
    ctx.context.setCallSample(LAMBDA, 1)
    await exhaustRetries()
    const tried = recomputes(ctx)
    expect(tried).toBe(9)
    // The engine took the set, but nothing tells its answer.
    expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/did not answer/)
    ctx.context.setVisualization(crypto.randomUUID() as Uuid, null)
    await elapse(1000)
    expect(recomputes(ctx)).toBe(tried)
  }))

test('only the frames that wait for a refused set are not reported', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 1, skip: 2, code: 2008 } })
    await answered(ctx, 1)
    // Taken by the engine, its answer still to come.
    ctx.context.setCallSample(OTHER, 1)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
    await elapse(50)
    // A third frame's selection is refused.
    ctx.context.setCallSample(THIRD_LAMBDA, 1)
    await eventually(() => expect(ctx.context.callsNotReported(THIRD_LAMBDA)).toMatch(/refused/))
    expect(state(ctx)?.state).toBe('sampled')
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
    expect(ctx.context.callsNotReported(OTHER)).toBeUndefined()
  }))

test('a frame closed while the run for another one is under way does not start that run again', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  // The engine takes the second frame's selection and runs for it.
  ctx.context.setCallSample(OTHER, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
  await elapse(50)
  const run = lastRequest(ctx)
  // The first closes meanwhile: the engine stops nothing for a removal.
  ctx.context.setCallSample(LAMBDA, null)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(OTHER, 1)]))
  await elapse(1000)
  expect(recomputes(ctx)).toBe(0)
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: run.revision,
    samples: [entry(OTHER, 1, 3)],
  })
  await eventually(() => expect(ctx.context.frameSamples.get(OTHER)?.state).toBe('sampled'))
})

test('a selection made after the set that started a run is recomputed when a removal carries it', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  ctx.context.setCallSample(OTHER, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
  await elapse(50)
  // The second frame closes, and the first is stepped away from and back: the run under way
  // started before, and does not answer the first one's new selection.
  ctx.context.setCallSample(OTHER, null)
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(recomputes(ctx)).toBe(1))
  await elapse(1000)
  expect(recomputes(ctx)).toBe(1)
})

/**
 * `LAMBDA` is stepped away from and back, so that it needs a recompute, and a second frame opens
 * before that set is acknowledged: the set with the second one fails.
 */
async function recomputeNeededWhileTheNextSetFails(ctx: Ctx) {
  await answered(ctx, 1)
  ctx.holdAcks()
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
  ctx.context.setCallSample(OTHER, 1)
  ctx.releaseAck()
}

test.each([
  { failure: 'keeps failing', code: -32603, message: /did not answer/ },
  { failure: 'is refused', code: 2008, message: /refused/ },
])('a set that $failure does not hold up the recompute of a selection taken before', (c) =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 1000, skip: 2, code: c.code } })
    await recomputeNeededWhileTheNextSetFails(ctx)
    await eventually(() => expect(recomputes(ctx)).toBe(1))
    // The engine holds the set it took: it answers under that revision.
    ctx.notify('executionContext/callSamples', {
      contextId: ctx.context.id,
      revision: ctx.sampleRequests()[1]!.revision,
      samples: [entry(LAMBDA, 1, 3)],
    })
    await eventually(() => expect(state(ctx)?.state).toBe('sampled'))
    await exhaustRetries()
    expect(recomputes(ctx)).toBe(1)
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
    expect(ctx.context.callsNotReported(OTHER)).toMatch(c.message)
  }),
)

test('when the set and the recompute both keep failing, every frame that waits says so', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 1000, skip: 2 }, failRecompute: 1000 })
    await recomputeNeededWhileTheNextSetFails(ctx)
    await exhaustRetries()
    expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/did not answer/)
    expect(ctx.context.callsNotReported(OTHER)).toMatch(/did not answer/)
    // Each was tried as often as it would have been alone: once, once more by the synchronisation
    // that opening the second frame queued, and 8 retries.
    expect(recomputes(ctx)).toBe(10)
    expect(ctx.sampleRequests()).toHaveLength(2 + 10)
    await exhaustRetries()
    expect(recomputes(ctx)).toBe(10)
    expect(ctx.sampleRequests()).toHaveLength(2 + 10)
  }))

test('a set that goes through after the recompute was given up on is answered', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 3, skip: 2 }, failRecompute: 1000 })
    await recomputeNeededWhileTheNextSetFails(ctx)
    await exhaustRetries()
    // The engine took the second frame's selection in the end.
    expect(ctx.sampleRequests()).toHaveLength(2 + 4)
    expect(lastRequest(ctx).selections).toHaveLength(2)
    replay(ctx, 1)
    await eventually(() => expect(state(ctx)?.state).toBe('sampled'))
    expect(ctx.context.callsNotReported(LAMBDA)).toBeUndefined()
  }))

describe('a frame closes while another one waits for the answer of a run', () => {
  /** Two frames, the second one's run under way; returns the set that started it. */
  async function secondFrameWaits(ctx: Ctx) {
    await answered(ctx, 1)
    await complete(ctx)
    ctx.context.setCallSample(OTHER, 1)
    await eventually(() => expect(ctx.sampleRequests()).toHaveLength(2))
    await elapse(50)
  }
  async function closeFirst(ctx: Ctx) {
    ctx.context.setCallSample(LAMBDA, null)
    await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(OTHER, 1)]))
    await elapse(1000)
  }
  const complete = async (ctx: Ctx) => {
    ctx.notify('executionContext/executionComplete', { contextId: ctx.context.id })
    await elapse(50)
  }

  test('that was interrupted: it is over without an answer, and one recompute asks again', async () => {
    const ctx = setup()
    await secondFrameWaits(ctx)
    // An interrupted run completes and sends no call samples.
    await complete(ctx)
    await closeFirst(ctx)
    expect(recomputes(ctx)).toBe(1)
  })

  test('that is still to come: the end of an older run says nothing of it', async () => {
    const ctx = setup()
    await secondFrameWaits(ctx)
    ctx.notify('executionContext/callSamples', {
      contextId: ctx.context.id,
      revision: ctx.sampleRequests()[0]!.revision,
      samples: [entry(LAMBDA, 1, 3)],
    })
    await complete(ctx)
    await closeFirst(ctx)
    expect(recomputes(ctx)).toBe(0)
  })
})

test('a connection lost while a synchronisation is queued: the context is created again', async () => {
  const ctx = setup({ holdAck: true })
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(1))
  // Stepped while the first set is not acknowledged: the next synchronisation waits its turn.
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.ls.emit('transport/closed', [])
  ctx.releaseAck()
  await eventually(() => expect(ctx.creations()).toBe(2))
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 2)]))
  // Later changes are sent as well.
  ctx.context.setCallSample(LAMBDA, 3)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 3)]))
})

test('an ordinary visualization is attached while the acknowledgment of a set is held; a body one waits for it', async () => {
  const ctx = setup({ holdAck: true })
  const config = (expressionId: ExternalId, sampleKey?: string) => ({
    expressionId,
    visualizationModule: 'Standard.Visualization.Id',
    expression: 'x -> x',
    ...(sampleKey ? { sampleKey } : {}),
  })
  // Made together, so that one synchronisation carries the set and both visualizations. (A change
  // made while it waits queues behind it, as it does behind any other request.)
  ctx.context.setVisualization(crypto.randomUUID() as Uuid, config(OTHER_LAMBDA))
  ctx.context.setVisualization(crypto.randomUUID() as Uuid, config(LAMBDA, 'lambda:1'))
  ctx.context.setCallSample(LAMBDA, 1)
  await eventually(() => expect(ctx.sampleRequests()).toHaveLength(1))
  // The set is not acknowledged, and the ordinary one is not held up by it.
  await eventually(() => expect(ctx.slots()).toHaveLength(1))
  await elapse(100)
  expect(ctx.slots()).toHaveLength(1)
  // The body one follows the acknowledgment.
  ctx.releaseAck()
  await eventually(() => expect(ctx.slots()).toHaveLength(2))
})

test('the environment recorded is the one that was sent: a mode changed back meanwhile is sent again', async () => {
  const ctx = setup({ holdAck: true })
  ctx.context.executionEnvironment = 'Live'
  await eventually(() => expect(ctx.environmentRequests()).toEqual(['Live']))
  // Back to design while the request for live is in flight, then the acknowledgment arrives.
  ctx.context.executionEnvironment = 'Design'
  ctx.releaseAck()
  await eventually(() => expect(ctx.environmentRequests()).toEqual(['Live', 'Design']))
})

test('the same set reopened before it is sent again is not sent, and keeps its refusal reason', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 100, code: 2008 } })
    ctx.context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/refused/))
    // Closed and opened again at the same call, within one synchronisation.
    ctx.context.setCallSample(LAMBDA, null)
    ctx.context.setCallSample(LAMBDA, 2)
    await eventually(() => expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/refused/))
    await elapse(200)
    expect(ctx.sampleRequests()).toHaveLength(1)
    expect(ctx.context.callsNotReported(LAMBDA)).toMatch(/refused/)
  }))

test('a switch to Design while a step is acknowledged goes out before the next run is started', async () => {
  const ctx = setup()
  ctx.context.executionEnvironment = 'Live'
  await eventually(() => expect(ctx.environmentRequests()).toEqual(['Live']))
  await answered(ctx, 1)
  ctx.holdAcks()
  ctx.context.setCallSample(LAMBDA, 2)
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 2)]))
  // Stepped on, and switched off Live, while the acknowledgment is held.
  ctx.context.setCallSample(LAMBDA, 3)
  ctx.context.executionEnvironment = 'Design'
  ctx.releaseAck()
  await eventually(() => expect(ctx.environmentRequests()).toEqual(['Live', 'Design']))
  await eventually(() => expect(lastRequest(ctx).selections).toEqual([selection(LAMBDA, 3)]))
  // The step that runs the program (a new call) is sent after the downgrade, not before it.
  const wire = ctx.methods()
  const design = wire.lastIndexOf('executionContext/setExecutionEnvironment')
  const stepTo3 = wire.lastIndexOf('executionContext/setCallSamples')
  expect(design).toBeLessThan(stepTo3)
})

describe('whether the engine has run the method that is shown', () => {
  const states = ({ context }: ReturnType<typeof setup>) => [
    context.isStackSynced(),
    context.hasRunStack(),
  ]

  test.each(['executionComplete', 'executionFailed'])('with %s', async (event) => {
    const ctx = setup()
    const end = async (contextId: ContextId = ctx.context.id) => {
      ctx.notify(`executionContext/${event}`, { contextId, message: '' })
      await elapse(1)
    }
    expect(states(ctx)).toEqual([false, false])
    await elapse(100)
    expect(states(ctx)).toEqual([true, false])
    // A run of another context, of this project too, says nothing about this one.
    await end(crypto.randomUUID() as ContextId)
    expect(states(ctx)).toEqual([true, false])
    await end()
    expect(states(ctx)).toEqual([true, true])
    // Another method is entered. The run of the first ends before the engine knows.
    ctx.context.push(LAMBDA)
    ctx.context.emit('executionComplete', [])
    expect(states(ctx)).toEqual([false, false])
    await elapse(100)
    expect(states(ctx)).toEqual([true, false])
    await end()
    expect(states(ctx)).toEqual([true, true])
    ctx.context.pop()
    expect(states(ctx)).toEqual([false, false])
    // The engine is there again, with a context made anew.
    await elapse(100)
    await end()
    ctx.ls.emit('transport/closed', [])
    await elapse(100)
    expect(states(ctx)).toEqual([true, false])
  })
})

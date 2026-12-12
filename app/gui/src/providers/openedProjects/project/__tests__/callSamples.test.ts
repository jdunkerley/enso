/**
 * @file The execution context's call sampling: `setCallSample` edits the set of selections, which is
 * sent whole (`setCallSamples`) under a revision, and `callSamples` notifications fill
 * `frameSamples`.
 */
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { AbortScope } from '@/util/net'
import { ProjectPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { afterEach, expect, test, vi } from 'vitest'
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

interface Request {
  method: string
  params: Record<string, unknown>
}

const scopes: AbortScope[] = []
afterEach(() => {
  for (const scope of scopes.splice(0)) scope.dispose('test end')
})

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
  } = {},
) {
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
    queueMicrotask(() => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })))
  })
  const notify = (method: string, params: object) =>
    server.send(JSON.stringify({ jsonrpc: '2.0', method, params }))
  const ls = new LanguageServer(crypto.randomUUID() as Uuid, new YjsTransport(doc, 'ls'))
  const abort = new AbortScope()
  scopes.push(abort)
  const main = ProjectPath.create(undefined, 'Main' as Identifier)
  const context = new ExecutionContext(
    ls,
    {
      methodPointer: { module: main, definedOnType: main, name: 'main' as Identifier },
      positionalArgumentsExpressions: [],
    },
    abort,
    mockProjectNameStore(),
    new DistributedProject(new Y.Doc()),
  )
  const sampleRequests = () =>
    requests.filter((r) => r.method === 'executionContext/setCallSamples').map((r) => r.params)
  const methods = () => requests.map((r) => r.method)
  const creations = () => requests.filter((r) => r.method === 'executionContext/create').length
  return { ls, context, notify, sampleRequests, creations, methods }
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
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(1))
  expect(sampleRequests()[0]).toEqual({
    contextId: context.id,
    revision: expect.any(Number),
    selections: [selection(LAMBDA, 2)],
  })
  context.setCallSample(OTHER_LAMBDA, 1)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
  // The set replaces the previous one in full: it names both lambdas.
  expect(sampleRequests()[1]!.selections).toEqual([
    selection(LAMBDA, 2),
    selection(OTHER_LAMBDA, 1),
  ])
  expect(sampleRequests()[1]!.revision).toBeGreaterThan(sampleRequests()[0]!.revision as number)
  context.setCallSample(LAMBDA, null)
  context.setCallSample(OTHER_LAMBDA, null)
  await vi.waitFor(() => expect(sampleRequests().at(-1)?.selections).toEqual([]))
})

test('an unchanged selection is not sent again', async () => {
  const { context, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(1))
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(OTHER_LAMBDA, 3)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
  expect(sampleRequests()[1]!.selections).toEqual([
    selection(LAMBDA, 1),
    selection(OTHER_LAMBDA, 3),
  ])
  // Nothing follows: the unchanged one did not make a request of its own.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(sampleRequests()).toHaveLength(2)
})

test('clearing a selection nothing was sent for sends nothing', async () => {
  const { context, sampleRequests, creations } = setup()
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(LAMBDA, null)
  await vi.waitFor(() => expect(creations()).toBe(1))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(sampleRequests().every((request) => (request.selections as unknown[]).length === 0)).toBe(
    true,
  )
})

test('a selected lambda is pending at once, and a callSamples message answers it', async () => {
  const { context, notify } = setup()
  expect(context.frameSamples.has(LAMBDA)).toBe(false)
  context.setCallSample(LAMBDA, 2)
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ state: 'pending', call: 2 })
  const answer = entry(LAMBDA, 2, 3)
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [answer] })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ entry: answer, last: answer })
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
  await vi.waitFor(() => expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('sampled'))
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
  await vi.waitFor(() => expect(context.frameSamples.has(OTHER_LAMBDA)).toBe(true))
  await vi.waitFor(() => expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('sampled'))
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
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  // The call is changed (revision 2); a run that started before still answers call 1.
  context.setCallSample(LAMBDA, 3)
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ state: 'pending', selectedAt: 2 })
  const late = entry(LAMBDA, 1, 1)
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [late] })
  // Even an entry that looks like an answer to call 3 (from a run that did not see the change).
  const stale = entry(LAMBDA, 3, 6)
  notify('executionContext/callSamples', { contextId: context.id, revision: 1, samples: [stale] })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.last).toEqual(stale))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
  expect(context.frameSamples.get(LAMBDA)?.entry).toBeUndefined()
  // The answer of a run that started at the new revision is taken.
  const answer = entry(LAMBDA, 3, 4)
  notify('executionContext/callSamples', { contextId: context.id, revision: 2, samples: [answer] })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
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
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.last?.requestedCall).toBe(1))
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
  await vi.waitFor(() => expect(context.frameSamples.get(third)?.state).toBe('notFound'))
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
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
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
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  const infos = context.frameSamples.get(LAMBDA)!.infos
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [{ ...answer }],
  })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.entry).not.toBe(answer))
  expect(context.frameSamples.get(LAMBDA)?.infos).toBe(infos)
  // A new snapshot builds them afresh.
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [{ ...answer, snapshot: 2, values: [value(first, 'Standard.Base.Data.Text.Text')] }],
  })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.infos).not.toBe(infos))
})

test('clearing the selection drops the sample', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: 1,
    samples: [entry(LAMBDA, 1, 4)],
  })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  context.setCallSample(LAMBDA, null)
  expect(context.frameSamples.has(LAMBDA)).toBe(false)
})

test('the selections are sent again after the context is recreated, and are pending again', async () => {
  const { ls, context, notify, sampleRequests, creations } = setup()
  context.setCallSample(LAMBDA, 2)
  context.setCallSample(OTHER_LAMBDA, 1)
  await vi.waitFor(() => expect(sampleRequests().length).toBeGreaterThan(0))
  context.setCallSample(OTHER_LAMBDA, null)
  await vi.waitFor(() =>
    expect(sampleRequests().at(-1)?.selections).toEqual([selection(LAMBDA, 2)]),
  )
  const answer = entry(LAMBDA, 2, 4)
  notify('executionContext/callSamples', { contextId: context.id, revision: 3, samples: [answer] })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  const before = sampleRequests().length
  const lastRevision = sampleRequests().at(-1)!.revision as number
  // The connection was lost: the context on the server is gone and is created again.
  ls.emit('transport/closed', [])
  await vi.waitFor(() => expect(creations()).toBe(2))
  await vi.waitFor(() => expect(sampleRequests().length).toBe(before + 1))
  // Only the live selection is sent, under a new revision.
  const resent = sampleRequests().at(-1)!
  expect(resent.selections).toEqual([selection(LAMBDA, 2)])
  expect(resent.revision).toBeGreaterThan(lastRevision)
  // No sample of the context before answers it; its counts stay for the stepper.
  expect(context.frameSamples.get(LAMBDA)).toMatchObject({ state: 'pending', last: answer })
  // An answer of the old context's revision does not count either.
  notify('executionContext/callSamples', { contextId: context.id, revision: 3, samples: [answer] })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: resent.revision,
    samples: [answer],
  })
  await vi.waitFor(() => expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
})

test('no features in the initialization reply means unsupported, and no request is sent', async () => {
  const { context, sampleRequests, creations } = setup({ noFeatures: true })
  let configured = 0
  context.on('visualizationsConfigured', () => configured++)
  context.setCallSample(LAMBDA, 2)
  await vi.waitFor(() => expect(context.callSamplingUnsupported).toBe(true))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('unsupported')
  // Later selections are unsupported too, and the synchronisation goes on to the visualizations.
  context.setCallSample(OTHER_LAMBDA, 1)
  expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('unsupported')
  const before = configured
  await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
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
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    expect(context.callSamplingUnsupported).toBe(true)
    expect(context.frameSamples.get(LAMBDA)?.state).toBe('unsupported')
    context.setCallSample(OTHER_LAMBDA, 1)
    const before = configured
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
    expect(sampleRequests()).toHaveLength(1)
  }))

test('an engine without call sampling is asked again once the context is recreated', () =>
  withConsoleSilenced(async () => {
    const { ls, context, sampleRequests, creations } = setup({ rejectSetCallSamples: true })
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(context.callSamplingUnsupported).toBe(true))
    expect(sampleRequests()).toHaveLength(1)
    // A new context may be on another engine (restarted, updated): it is asked again.
    ls.emit('transport/closed', [])
    await vi.waitFor(() => expect(creations()).toBe(2))
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
    expect(sampleRequests()[1]!.selections).toEqual([selection(LAMBDA, 2)])
    await vi.waitFor(() => expect(context.callSamplingUnsupported).toBe(true))
  }))

test('a rejected request does not block the synchronisation that follows, and is sent again', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSamples: { times: 2 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    // Tried once in the sync, which goes on to the visualizations; the lambda stays pending.
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    expect(context.frameSamples.get(LAMBDA)?.state).toBe('pending')
    expect(context.callSamplingUnsupported).toBe(false)
    // The next synchronisation sends the whole set again (and fails again), then it goes through.
    context.setCallSample(OTHER_LAMBDA, 1)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(3))
    expect(sampleRequests()[2]!.selections).toEqual([
      selection(LAMBDA, 2),
      selection(OTHER_LAMBDA, 1),
    ])
    // It is not sent again once it succeeded.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(sampleRequests()).toHaveLength(3)
  }))

test('a transient failure is retried without any other activity', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSamples: { times: 1 } })
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2), { timeout: 3000 })
    expect(sampleRequests()[1]).toEqual(sampleRequests()[0])
    // It succeeded: nothing more is sent.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(sampleRequests()).toHaveLength(2)
  }))

test('a request that keeps failing is retried ever more slowly, and blocks nothing', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSamples: { times: 100 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2), { timeout: 3000 })
    // The first retry waits half a second, the next twice that: not a loop.
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(sampleRequests().length).toBeLessThanOrEqual(2)
    // Other synchronisations go through meanwhile.
    const before = configured
    context.setCallSample(OTHER_LAMBDA, 1)
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
  }))

test('the failure is reported once', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  return (async () => {
    try {
      const { context, sampleRequests } = setup({ failSetCallSamples: { times: 3 } })
      context.setCallSample(LAMBDA, 2)
      await vi.waitFor(() => expect(sampleRequests()).toHaveLength(3), { timeout: 5000 })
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
  await vi.waitFor(() => expect(features).toHaveBeenCalled())
  // A second frame opens in the gap.
  context.setCallSample(OTHER_LAMBDA, 2)
  release()
  await vi.waitFor(() => expect(sampleRequests().length).toBeGreaterThan(0))
  // The first request is the one the engine runs for (a repeat of the same set schedules no run).
  const sent = sampleRequests()[0]!
  expect(sent.selections).toEqual([selection(LAMBDA, 1), selection(OTHER_LAMBDA, 2)])
  // The engine answers the set it got, under the revision it got: it answers both selections.
  notify('executionContext/callSamples', {
    contextId: context.id,
    revision: sent.revision,
    samples: [entry(LAMBDA, 1, 3), entry(OTHER_LAMBDA, 2, 3)],
  })
  await vi.waitFor(() => expect(context.frameSamples.get(OTHER_LAMBDA)?.state).toBe('sampled'))
  expect(context.frameSamples.get(LAMBDA)?.state).toBe('sampled')
})

test('a request the engine refuses for good (an invalid selection, no access) is not retried', () =>
  withConsoleSilenced(async () => {
    for (const code of [2008, 100]) {
      const { context, sampleRequests } = setup({ failSetCallSamples: { times: 100, code } })
      let configured = 0
      context.on('visualizationsConfigured', () => configured++)
      context.setCallSample(LAMBDA, 2)
      await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
      // The retry would come after half a second: it never does, for a request that cannot succeed.
      await new Promise((resolve) => setTimeout(resolve, 900))
      expect(sampleRequests()).toHaveLength(1)
    }
  }))

test('a new context forgets the failures of the one before: no retry waits, the failure is reported again', () =>
  withConsoleSilenced(async () => {
    const { ls, context, sampleRequests, creations } = setup({
      failSetCallSamples: { times: 1, skip: 0 },
    })
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(1))
    // The connection is lost before the retry (500 ms) comes: the new context sends the set at once.
    ls.emit('transport/closed', [])
    await vi.waitFor(() => expect(creations()).toBe(2))
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
    // The timer of the old context's failure is gone: nothing more is sent after it would have fired.
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(sampleRequests()).toHaveLength(2)
  }))

/** Select `call` of `LAMBDA` and let the engine answer it (a sampled call 1 of `total` by default). */
async function answered(ctx: ReturnType<typeof setup>, call: number, total = 3) {
  ctx.context.setCallSample(LAMBDA, call)
  await vi.waitFor(() => expect(ctx.sampleRequests().length).toBeGreaterThan(0))
  const sent = ctx.sampleRequests().at(-1)!
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: sent.revision,
    samples: [entry(LAMBDA, call, total)],
  })
  await vi.waitFor(() => expect(ctx.context.frameSamples.get(LAMBDA)?.entry).toBeDefined())
  return sent
}
const recomputes = (ctx: ReturnType<typeof setup>) =>
  ctx.methods().filter((m) => m === 'executionContext/recompute').length

test('a call stepped away from and back before a request goes out keeps its answer: the engine runs nothing for an unchanged set', async () => {
  const ctx = setup()
  const held = await answered(ctx, 1)
  const before = ctx.sampleRequests().length
  // Coalesced: the request for 2 never goes out.
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() => expect(ctx.context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(ctx.sampleRequests()).toHaveLength(before)
  expect(recomputes(ctx)).toBe(0)
  // It answers under the revision the engine holds: a later run's answer is taken.
  ctx.notify('executionContext/callSamples', {
    contextId: ctx.context.id,
    revision: held.revision,
    samples: [entry(LAMBDA, 1, 4, { snapshot: 2 })],
  })
  await vi.waitFor(() => expect(ctx.context.frameSamples.get(LAMBDA)?.entry?.totalCalls).toBe(4))
})

test('a frame closed and opened within one synchronisation keeps its answer', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  const before = ctx.sampleRequests().length
  ctx.context.setCallSample(LAMBDA, null)
  ctx.context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() => expect(ctx.context.frameSamples.get(LAMBDA)?.state).toBe('sampled'))
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(ctx.sampleRequests()).toHaveLength(before)
  expect(recomputes(ctx)).toBe(0)
})

test('a call beyond the count, stepped away from and back, keeps its notReached answer', async () => {
  const ctx = setup()
  await answered(ctx, 5, 3)
  expect(ctx.context.frameSamples.get(LAMBDA)?.state).toBe('notReached')
  const before = ctx.sampleRequests().length
  ctx.context.setCallSample(LAMBDA, 3)
  ctx.context.setCallSample(LAMBDA, 5)
  await vi.waitFor(() => expect(ctx.context.frameSamples.get(LAMBDA)?.state).toBe('notReached'))
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(ctx.sampleRequests()).toHaveLength(before)
})

test('away and back after the request for the other call went out is a real change: it is sent', async () => {
  const ctx = setup()
  await answered(ctx, 1)
  ctx.context.setCallSample(LAMBDA, 2)
  await vi.waitFor(() =>
    expect(ctx.sampleRequests().at(-1)?.selections).toEqual([selection(LAMBDA, 2)]),
  )
  ctx.context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() =>
    expect(ctx.sampleRequests().at(-1)?.selections).toEqual([selection(LAMBDA, 1)]),
  )
  // The engine holds 1 again: the frame waits for its answer.
  expect(ctx.context.frameSamples.get(LAMBDA)?.state).toBe('pending')
})

test('away and back when the call was never answered asks the engine to run again', async () => {
  const ctx = setup()
  ctx.context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() => expect(ctx.sampleRequests()).toHaveLength(1))
  // No answer came (or it was lost). Away and back before a request goes out:
  ctx.context.setCallSample(LAMBDA, 2)
  ctx.context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() => expect(recomputes(ctx)).toBe(1))
  expect(ctx.sampleRequests()).toHaveLength(1)
})

test('a set refused for good is not sent again unchanged by an unrelated synchronisation', () =>
  withConsoleSilenced(async () => {
    const ctx = setup({ failSetCallSamples: { times: 100, code: 2008 } })
    ctx.context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(ctx.sampleRequests()).toHaveLength(1))
    // Another synchronisation (a visualization, say) finds the same set to send.
    ctx.context.setVisualization(crypto.randomUUID() as Uuid, null)
    ctx.context.recompute()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(ctx.sampleRequests()).toHaveLength(1)
    // A changed set is sent.
    ctx.context.setCallSample(LAMBDA, 3)
    await vi.waitFor(() => expect(ctx.sampleRequests()).toHaveLength(2))
  }))

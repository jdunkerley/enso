/**
 * @file The execution context's call sampling: `setCallSample` selects the sampled call of a lambda
 * on the Language Server, and `callSampleUpdate` notifications fill `callSamples`.
 */
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { AbortScope } from '@/util/net'
import { ProjectPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { afterEach, expect, test, vi } from 'vitest'
import { YjsChannel } from 'ydoc-channel'
import { LanguageServer } from 'ydoc-shared/languageServer'
import type { CallSample, ContextId, Uuid } from 'ydoc-shared/languageServerTypes'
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
    rejectSetCallSample?: boolean
    /**
     * After `skip` successful `setCallSample` requests (default 0), the next `times` fail with an
     * internal error (as a timeout or any other transient failure does), then they succeed.
     */
    failSetCallSample?: { times: number; skip?: number }
  } = {},
) {
  let failures = options.failSetCallSample?.times ?? 0
  let skips = options.failSetCallSample?.skip ?? 0
  const doc = new Y.Doc()
  const server = new YjsChannel<string>(doc, 'ls')
  const requests: Request[] = []
  server.subscribe((raw) => {
    const message = JSON.parse(raw)
    if (typeof message.method !== 'string' || message.id == null) return
    requests.push({ method: message.method, params: message.params })
    const result =
      message.method === 'session/initProtocolConnection' ? { contentRoots: [] }
      : message.method === 'executionContext/create' ?
        {
          contextId: message.params.contextId,
          canModify: { method: 'canModify', registerOptions: {} },
          receivesUpdates: { method: 'receivesUpdates', registerOptions: {} },
        }
      : null
    if (options.rejectSetCallSample && message.method === 'executionContext/setCallSample') {
      const error = { code: -32601, message: 'Method not found' }
      queueMicrotask(() => server.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error })))
      return
    }
    if (failures > 0 && message.method === 'executionContext/setCallSample' && skips-- <= 0) {
      failures--
      const error = { code: -32603, message: 'Internal error' }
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
    requests.filter((r) => r.method === 'executionContext/setCallSample').map((r) => r.params)
  const creations = () => requests.filter((r) => r.method === 'executionContext/create').length
  return { ls, context, notify, sampleRequests, creations }
}

/** The engine's answer to the selection of `requestedCall`, when the lambda ran `totalCalls` times. */
function sample(expressionId: ExternalId, requestedCall: number, totalCalls: number): CallSample {
  return {
    expressionId,
    totalCalls,
    failedCalls: 0,
    requestedCall,
    ...(totalCalls > 0 ? { sampledCall: Math.min(requestedCall, totalCalls) } : {}),
  }
}

test('setCallSample sends the selection, and null clears it', async () => {
  const { context, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 2)
  await vi.waitFor(() =>
    expect(sampleRequests()).toEqual([{ contextId: context.id, expressionId: LAMBDA, call: 2 }]),
  )
  context.setCallSample(LAMBDA, null)
  await vi.waitFor(() =>
    expect(sampleRequests()).toEqual([
      { contextId: context.id, expressionId: LAMBDA, call: 2 },
      { contextId: context.id, expressionId: LAMBDA, call: null },
    ]),
  )
})

test('an unchanged selection is not sent again', async () => {
  const { context, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 1)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(1))
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(OTHER_LAMBDA, 3)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
  expect(sampleRequests()[1]).toEqual({
    contextId: context.id,
    expressionId: OTHER_LAMBDA,
    call: 3,
  })
})

test('a callSampleUpdate for this context fills callSamples', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 2)
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 3), sample(OTHER_LAMBDA, 1, 0)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 2, 3)))
  expect(context.callSamples.get(OTHER_LAMBDA)).toEqual(sample(OTHER_LAMBDA, 1, 0))
  // A later update replaces the counts of the lambdas it names and keeps the others.
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 5)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)?.totalCalls).toBe(5))
  expect(context.callSamples.get(OTHER_LAMBDA)?.totalCalls).toBe(0)
})

test('a callSampleUpdate for another context is ignored', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: crypto.randomUUID() as ContextId,
    samples: [sample(LAMBDA, 1, 3)],
  })
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(OTHER_LAMBDA, 1, 1)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(OTHER_LAMBDA)).toBe(true))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
})

test('the selections are sent again after the context is recreated', async () => {
  const { ls, context, sampleRequests, creations } = setup()
  context.setCallSample(LAMBDA, 2)
  context.setCallSample(OTHER_LAMBDA, 1)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
  context.setCallSample(OTHER_LAMBDA, null)
  await vi.waitFor(() => expect(sampleRequests().at(-1)?.call).toBe(null))
  const before = sampleRequests().length
  // The connection was lost: the context on the server is gone and is created again.
  ls.emit('transport/closed', [])
  await vi.waitFor(() => expect(creations()).toBe(2))
  await vi.waitFor(() => expect(sampleRequests().length).toBe(before + 1))
  // Only the live selection is sent; a cleared one needs nothing on a new context.
  expect(sampleRequests().at(-1)).toEqual({ contextId: context.id, expressionId: LAMBDA, call: 2 })
})

test('a rejected setCallSample does not block the synchronisation that follows', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { context, sampleRequests } = setup({ rejectSetCallSample: true })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    // The sync reaches the visualization step although the selection was rejected.
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    // The frame has no sample, and the engine is known not to sample calls: later syncs neither
    // fail nor send the request again, for this lambda or another.
    expect(context.callSamples.has(LAMBDA)).toBe(false)
    expect(context.callSamplingUnsupported).toBe(true)
    context.setCallSample(OTHER_LAMBDA, 1)
    const before = configured
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
    expect(sampleRequests()).toHaveLength(1)
    context.setCallSample(LAMBDA, 3)
    const again = configured
    await vi.waitFor(() => expect(configured).toBeGreaterThan(again))
    expect(sampleRequests()).toHaveLength(1)
    // The failure is reported once.
    const reports = [...warn.mock.calls, ...error.mock.calls].filter((args) =>
      String(args[0]).includes('sampled call'),
    )
    expect(reports).toHaveLength(1)
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})

test('an engine without call sampling is asked again once the context is recreated', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { ls, context, sampleRequests, creations } = setup({ rejectSetCallSample: true })
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(context.callSamplingUnsupported).toBe(true))
    expect(sampleRequests()).toHaveLength(1)
    // A new context may be on another engine (restarted, updated): it is asked again.
    ls.emit('transport/closed', [])
    await vi.waitFor(() => expect(creations()).toBe(2))
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2))
    expect(sampleRequests()[1]).toEqual({ contextId: context.id, expressionId: LAMBDA, call: 2 })
    await vi.waitFor(() => expect(context.callSamplingUnsupported).toBe(true))
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})

test('a new selection drops the old sample until the engine answers', async () => {
  const { context, notify, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 1)
  context.setCallSample(OTHER_LAMBDA, 5)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 1, 3), sample(OTHER_LAMBDA, 5, 5)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 1, 3)))
  // The same selection again, or the call the sample is for, keeps it.
  context.setCallSample(LAMBDA, 1)
  expect(context.callSamples.has(LAMBDA)).toBe(true)
  // Another call: the old count and values are not those of the new call.
  context.setCallSample(LAMBDA, 2)
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  // Other lambdas are left alone.
  expect(context.callSamples.get(OTHER_LAMBDA)).toEqual(sample(OTHER_LAMBDA, 5, 5))
  await vi.waitFor(() =>
    expect(
      sampleRequests()
        .filter((r) => r.expressionId === LAMBDA)
        .at(-1)?.call,
    ).toBe(2),
  )
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 3)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 2, 3)))
})

test('a delayed answer to an earlier selection is ignored, though it looks like a clamp', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 1, 4)],
  })
  await vi.waitFor(() => expect(context.knownTotalCalls(LAMBDA)).toBe(4))
  context.setCallSample(LAMBDA, 3)
  // The answer to the selection of call 1, from an execution that ran it once: "1 of 1".
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 1, 1)],
  })
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(OTHER_LAMBDA, 1, 1)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(OTHER_LAMBDA)).toBe(true))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  expect(context.knownTotalCalls(LAMBDA)).toBe(4)
  // The answer to call 3 is taken.
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 3, 4)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 3, 4)))
})

test('a sample for a lambda that is not selected is ignored', async () => {
  const { context, notify } = setup()
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 1, 3), sample(OTHER_LAMBDA, 1, 3)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(OTHER_LAMBDA)).toBe(true))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  expect(context.knownTotalCalls(LAMBDA)).toBeUndefined()
})

test('the engine clamping the call to the last one is an answer', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 5)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 5, 3)],
  })
  await vi.waitFor(() =>
    expect(context.callSamples.get(LAMBDA)).toEqual({
      expressionId: LAMBDA,
      totalCalls: 3,
      failedCalls: 0,
      requestedCall: 5,
      sampledCall: 3,
    }),
  )
})

test('a lambda that never ran is answered with no sampled call', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 2)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 0)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)?.totalCalls).toBe(0))
  expect(context.callSamples.get(LAMBDA)?.sampledCall).toBeUndefined()
})

test('clearing the selection drops the sample', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 1, 4)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(LAMBDA)).toBe(true))
  context.setCallSample(LAMBDA, null)
  expect(context.callSamples.has(LAMBDA)).toBe(false)
})

test('a recreated context has no sample for a live selection until it answers', async () => {
  const { ls, context, notify, creations, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 2)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(1))
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 4)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(LAMBDA)).toBe(true))
  ls.emit('transport/closed', [])
  await vi.waitFor(() => expect(creations()).toBe(2))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 4)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 2, 4)))
})

test('the last known total stays the cap while the answer to a new selection is awaited', async () => {
  const { context, notify } = setup()
  expect(context.knownTotalCalls(LAMBDA)).toBeUndefined()
  context.setCallSample(LAMBDA, 1)
  expect(context.knownTotalCalls(LAMBDA)).toBeUndefined()
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 1, 4)],
  })
  await vi.waitFor(() => expect(context.knownTotalCalls(LAMBDA)).toBe(4))
  // The sample is dropped for the new call, the total it had is still the best cap.
  context.setCallSample(LAMBDA, 3)
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  expect(context.knownTotalCalls(LAMBDA)).toBe(4)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 3, 5)],
  })
  await vi.waitFor(() => expect(context.knownTotalCalls(LAMBDA)).toBe(5))
  // A lambda that never ran has no calls to step through; clearing the selection forgets the total.
  context.setCallSample(OTHER_LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(OTHER_LAMBDA, 1, 0)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(OTHER_LAMBDA)).toBe(true))
  expect(context.knownTotalCalls(OTHER_LAMBDA)).toBeUndefined()
  context.setCallSample(LAMBDA, null)
  expect(context.knownTotalCalls(LAMBDA)).toBeUndefined()
})

test('a recreated context keeps the last known total', async () => {
  const { ls, context, notify, creations, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 2)
  await vi.waitFor(() => expect(sampleRequests()).toHaveLength(1))
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 4)],
  })
  await vi.waitFor(() => expect(context.knownTotalCalls(LAMBDA)).toBe(4))
  ls.emit('transport/closed', [])
  await vi.waitFor(() => expect(creations()).toBe(2))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  expect(context.knownTotalCalls(LAMBDA)).toBe(4)
})

test('a selection that failed for a transient reason is sent again by the next synchronisation', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { context, sampleRequests } = setup({ failSetCallSample: { times: 2 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    // Tried once in the sync, which goes on to the visualizations.
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    // The next synchronisation tries it again (and fails again), the other selection goes through.
    context.setCallSample(OTHER_LAMBDA, 1)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(3))
    expect(sampleRequests().map((r) => r.expressionId)).toEqual([LAMBDA, LAMBDA, OTHER_LAMBDA])
    const before = configured
    // The third attempt succeeds, and then it is not sent again.
    context.setCallSample(OTHER_LAMBDA, 1)
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(4))
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
    context.setCallSample(OTHER_LAMBDA, 1)
    const again = configured
    await vi.waitFor(() => expect(configured).toBeGreaterThan(again))
    expect(sampleRequests()).toHaveLength(4)
    // The failures are reported once.
    const reports = [...warn.mock.calls, ...error.mock.calls].filter((args) =>
      String(args[0]).includes('sampled call'),
    )
    expect(reports).toHaveLength(1)
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})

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

test('a selection whose request failed is unknown: closing the frame sends a clear', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSample: { times: 1 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    // The engine may or may not have applied it: the frame closing must clear it.
    context.setCallSample(LAMBDA, null)
    await vi.waitFor(() =>
      expect(sampleRequests()).toEqual([
        { contextId: context.id, expressionId: LAMBDA, call: 2 },
        { contextId: context.id, expressionId: LAMBDA, call: null },
      ]),
    )
  }))

test('a clear whose request failed is unknown: reopening on the same call selects it again', () =>
  withConsoleSilenced(async () => {
    const { context, notify, sampleRequests } = setup({ failSetCallSample: { times: 1, skip: 1 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    expect(sampleRequests()).toHaveLength(1)
    const before = configured
    context.setCallSample(LAMBDA, null)
    // The clear fails; the synchronisation goes on.
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
    expect(sampleRequests()).toHaveLength(2)
    // The frame opens again on call 2: the engine may have cleared it, so it is selected afresh.
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(3))
    expect(sampleRequests()[2]).toEqual({ contextId: context.id, expressionId: LAMBDA, call: 2 })
    // And its values come back with the answer.
    notify('executionContext/callSampleUpdate', {
      contextId: context.id,
      samples: [sample(LAMBDA, 2, 3)],
    })
    await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 2, 3)))
  }))

test('a transient failure is retried without any other activity', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSample: { times: 1 } })
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2), { timeout: 3000 })
    expect(sampleRequests()[1]).toEqual({ contextId: context.id, expressionId: LAMBDA, call: 2 })
    // It succeeded: nothing more is sent.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(sampleRequests()).toHaveLength(2)
  }))

test('a request that keeps failing is retried ever more slowly, and blocks nothing', () =>
  withConsoleSilenced(async () => {
    const { context, sampleRequests } = setup({ failSetCallSample: { times: 100 } })
    let configured = 0
    context.on('visualizationsConfigured', () => configured++)
    context.setCallSample(LAMBDA, 2)
    await vi.waitFor(() => expect(configured).toBeGreaterThan(0))
    await vi.waitFor(() => expect(sampleRequests()).toHaveLength(2), { timeout: 3000 })
    // The first retry waits half a second, the next twice that: not a loop.
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(sampleRequests().length).toBeLessThanOrEqual(2)
    // Other selections go through meanwhile.
    const before = configured
    context.setCallSample(OTHER_LAMBDA, 1)
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
    expect(sampleRequests().some((r) => r.expressionId === OTHER_LAMBDA)).toBe(true)
  }))

test('the last known failed count stays while the answer to a new selection is awaited', async () => {
  const { context, notify } = setup()
  expect(context.knownFailedCalls(LAMBDA)).toBe(0)
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [{ ...sample(LAMBDA, 1, 4), failedCalls: 2, firstFailedCall: 3 }],
  })
  await vi.waitFor(() => expect(context.knownFailedCalls(LAMBDA)).toBe(2))
  // The sample is dropped for the new call, the failed count it had is the best answer meanwhile.
  context.setCallSample(LAMBDA, 3)
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  expect(context.knownFailedCalls(LAMBDA)).toBe(2)
  // The answer replaces it, and none failing is an answer too.
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 3, 4)],
  })
  await vi.waitFor(() => expect(context.knownFailedCalls(LAMBDA)).toBe(0))
  // A lambda whose body never ran has no failed calls, and a cleared selection forgets them.
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [{ ...sample(LAMBDA, 1, 4), failedCalls: 1 }],
  })
  await vi.waitFor(() => expect(context.knownFailedCalls(LAMBDA)).toBe(1))
  context.setCallSample(LAMBDA, null)
  expect(context.knownFailedCalls(LAMBDA)).toBe(0)
})

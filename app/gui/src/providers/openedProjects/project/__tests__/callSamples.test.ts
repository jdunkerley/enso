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
    /** The next `times` `setCallSample` requests fail with an internal error, then they succeed. */
    failSetCallSample?: { times: number }
  } = {},
) {
  let failures = options.failSetCallSample?.times ?? 0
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
    if (failures > 0 && message.method === 'executionContext/setCallSample') {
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

function sample(expressionId: ExternalId, totalCalls: number, sampledCall?: number): CallSample {
  return {
    expressionId,
    totalCalls,
    failedCalls: 0,
    ...(sampledCall != null ? { sampledCall } : {}),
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
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 3, 2), sample(OTHER_LAMBDA, 0)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 3, 2)))
  expect(context.callSamples.get(OTHER_LAMBDA)).toEqual(sample(OTHER_LAMBDA, 0))
  // A later update replaces the counts of the lambdas it names and keeps the others.
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 5, 5)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)?.totalCalls).toBe(5))
  expect(context.callSamples.get(OTHER_LAMBDA)?.totalCalls).toBe(0)
})

test('a callSampleUpdate for another context is ignored', async () => {
  const { context, notify } = setup()
  notify('executionContext/callSampleUpdate', {
    contextId: crypto.randomUUID() as ContextId,
    samples: [sample(LAMBDA, 3, 1)],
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
    // The frame has no sample, and later syncs neither fail nor repeat the request.
    expect(context.callSamples.has(LAMBDA)).toBe(false)
    context.setCallSample(OTHER_LAMBDA, 1)
    const before = configured
    await vi.waitFor(() => expect(configured).toBeGreaterThan(before))
    expect(sampleRequests()).toHaveLength(2)
    context.setCallSample(LAMBDA, 2)
    const again = configured
    await vi.waitFor(() => expect(configured).toBeGreaterThan(again))
    expect(sampleRequests()).toHaveLength(2)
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

test('a new selection drops the old sample until the engine answers', async () => {
  const { context, notify, sampleRequests } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 3, 1), sample(OTHER_LAMBDA, 5, 5)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 3, 1)))
  // The same selection again, or the call the sample is for, keeps it.
  context.setCallSample(LAMBDA, 1)
  expect(context.callSamples.has(LAMBDA)).toBe(true)
  // Another call: the old count and values are not those of the new call.
  context.setCallSample(LAMBDA, 2)
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  // Other lambdas are left alone.
  expect(context.callSamples.get(OTHER_LAMBDA)).toEqual(sample(OTHER_LAMBDA, 5, 5))
  await vi.waitFor(() => expect(sampleRequests().at(-1)?.call).toBe(2))
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 3, 2)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 3, 2)))
})

test('an update for the previous selection, arriving late, is not taken for the answer', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 1)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(LAMBDA)).toBe(true))
  context.setCallSample(LAMBDA, 3)
  // The answer to the first selection, still on its way.
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 1)],
  })
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(OTHER_LAMBDA, 1, 1)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(OTHER_LAMBDA)).toBe(true))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 3)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 4, 3)))
})

test('the engine clamping the call to the last one is an answer', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 1)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(LAMBDA)).toBe(true))
  context.setCallSample(LAMBDA, 9)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 2, 2)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 2, 2)))
})

test('clearing the selection drops the sample', async () => {
  const { context, notify } = setup()
  context.setCallSample(LAMBDA, 1)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 1)],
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
    samples: [sample(LAMBDA, 4, 2)],
  })
  await vi.waitFor(() => expect(context.callSamples.has(LAMBDA)).toBe(true))
  ls.emit('transport/closed', [])
  await vi.waitFor(() => expect(creations()).toBe(2))
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 2)],
  })
  await vi.waitFor(() => expect(context.callSamples.get(LAMBDA)).toEqual(sample(LAMBDA, 4, 2)))
})

test('the last known total stays the cap while the answer to a new selection is awaited', async () => {
  const { context, notify } = setup()
  expect(context.knownTotalCalls(LAMBDA)).toBeUndefined()
  context.setCallSample(LAMBDA, 1)
  expect(context.knownTotalCalls(LAMBDA)).toBeUndefined()
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 4, 1)],
  })
  await vi.waitFor(() => expect(context.knownTotalCalls(LAMBDA)).toBe(4))
  // The sample is dropped for the new call, the total it had is still the best cap.
  context.setCallSample(LAMBDA, 3)
  expect(context.callSamples.has(LAMBDA)).toBe(false)
  expect(context.knownTotalCalls(LAMBDA)).toBe(4)
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(LAMBDA, 5, 3)],
  })
  await vi.waitFor(() => expect(context.knownTotalCalls(LAMBDA)).toBe(5))
  // A lambda that never ran has no calls to step through; clearing the selection forgets the total.
  notify('executionContext/callSampleUpdate', {
    contextId: context.id,
    samples: [sample(OTHER_LAMBDA, 0)],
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
    samples: [sample(LAMBDA, 4, 2)],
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

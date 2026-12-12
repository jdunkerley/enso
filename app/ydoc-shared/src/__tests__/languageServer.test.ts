import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { YjsChannel } from 'ydoc-channel'
import * as Y from 'yjs'
import { ErrorCode, LanguageServer, LsRpcError } from '../languageServer'
import type { ContextId, ExpressionId } from '../languageServerTypes'
import { YjsTransport } from '../util/net/YjsTransport'
import type { Uuid } from '../yjsModel'

// Polyfill DOM event types that are missing from some Node.js versions.
if (typeof globalThis.CloseEvent === 'undefined') {
  ;(globalThis as any).CloseEvent = class CloseEvent extends Event {}
}
if (typeof globalThis.MessageEvent === 'undefined') {
  ;(globalThis as any).MessageEvent = class MessageEvent extends Event {
    data: any
    constructor(type: string, options?: any) {
      super(type, options)
      this.data = options?.data
    }
  }
}
if (typeof globalThis.ErrorEvent === 'undefined') {
  ;(globalThis as any).ErrorEvent = class ErrorEvent extends Event {
    error: any
    message: string
    constructor(type: string, options?: any) {
      super(type, options)
      this.error = options?.error
      this.message = options?.message || ''
    }
  }
}

const CHANNEL = 'language-server'
const CLIENT_ID = '00000000-0000-0000-0000-000000000001' as Uuid
const INIT = 'session/initProtocolConnection'

/**
 * The Language Server side of the channel: records every request and answers each with an empty
 * success result.
 */
function fakeLanguageServer(doc: Y.Doc) {
  const channel = new YjsChannel<string>(doc, CHANNEL)
  const requests: string[] = []
  const initReply = { contentRoots: [] as object[] }
  channel.subscribe((raw) => {
    const message = JSON.parse(raw)
    if (typeof message.method !== 'string') return
    requests.push(message.method)
    if (message.id == null) return
    const result = message.method === INIT ? initReply : null
    queueMicrotask(() => channel.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })))
  })
  return {
    requests,
    initReply,
    initRequests: () => requests.filter((method) => method === INIT).length,
    notify: (method: string, params: object) =>
      channel.send(JSON.stringify({ jsonrpc: '2.0', method, params })),
  }
}

/** A transport whose `open` is only emitted when the test calls {@link open}. */
class DeferredOpenTransport extends YjsTransport {
  private pendingOpen: (() => void) | undefined
  override connect(): Promise<void> {
    return new Promise((resolve) => {
      this.pendingOpen = () => void super.connect().then(resolve)
    })
  }
  open() {
    const pendingOpen = this.pendingOpen
    this.pendingOpen = undefined
    pendingOpen?.()
  }
}

describe('LanguageServer initialization', () => {
  let doc: Y.Doc
  let server: ReturnType<typeof fakeLanguageServer>
  let warn: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>
  let ls: LanguageServer | undefined

  beforeEach(() => {
    doc = new Y.Doc()
    server = fakeLanguageServer(doc)
    warn = vi.spyOn(console, 'warn')
    error = vi.spyOn(console, 'error')
  })

  afterEach(() => {
    ls?.stopReconnecting()
    ls?.release()
    ls = undefined
    vi.restoreAllMocks()
  })

  function connectedCounter(ls: LanguageServer) {
    let count = 0
    ls.on('transport/connected', () => (count += 1))
    return () => count
  }

  test('transport that opens while the client is being constructed', async () => {
    // `YjsTransport.connect` emits `open` synchronously, from inside `new RequestManager`.
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    const result = await ls.initialized
    expect(result.ok).toBe(true)
    expect(server.initRequests()).toBe(1)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('transport that is already open at construction', async () => {
    const transport = new YjsTransport(doc, CHANNEL)
    await transport.connect()
    ls = new LanguageServer(CLIENT_ID, transport)
    const result = await ls.initialized
    expect(result.ok).toBe(true)
    expect(server.initRequests()).toBe(1)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('transport that opens after construction', async () => {
    const transport = new DeferredOpenTransport(doc, CHANNEL)
    ls = new LanguageServer(CLIENT_ID, transport)
    const connected = connectedCounter(ls)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(server.initRequests()).toBe(0)
    transport.open()
    const result = await ls.initialized
    expect(result.ok).toBe(true)
    expect(server.initRequests()).toBe(1)
    expect(connected()).toBe(1)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('re-initializes after the transport closes and opens again', async () => {
    const transport = new YjsTransport(doc, CHANNEL)
    ls = new LanguageServer(CLIENT_ID, transport)
    expect((await ls.initialized).ok).toBe(true)
    expect(server.initRequests()).toBe(1)

    const connected = connectedCounter(ls)
    let closed = 0
    ls.on('transport/closed', () => (closed += 1))
    transport.close()
    expect(closed).toBe(1)
    // Until the transport opens again, requests wait for the new initialization.
    let settled = false
    const reinitialized = ls.initialized.then((result) => {
      settled = true
      return result
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)

    await transport.connect()
    expect((await reinitialized).ok).toBe(true)
    expect(server.initRequests()).toBe(2)
    expect(connected()).toBe(1)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('serves requests after reconnect()', async () => {
    // The ydoc server restarts its Language Server client this way (`restartClient`).
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    expect((await ls.initialized).ok).toBe(true)

    ls.reconnect()
    expect((await ls.initialized).ok).toBe(true)
    expect(server.initRequests()).toBe(2)
    const root = { rootId: CLIENT_ID, segments: [] }
    expect((await ls.listFiles(root)).ok).toBe(true)
    expect(server.requests.at(-1)).toBe('file/list')
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('a content root announced before anyone asks is kept, once', async () => {
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    expect((await ls.initialized).ok).toBe(true)
    const library = {
      type: 'Library',
      id: '00000000-0000-0000-0000-0000000000b1',
      namespace: 'Standard',
      name: 'Image',
      version: '0.0.0-dev',
    }
    // Nothing is listening to `file/rootAdded` but the connection itself.
    server.notify('file/rootAdded', { root: library })
    server.notify('file/rootAdded', { root: library })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await ls.contentRoots).toEqual([library])
  })

  test('the content roots of a re-initialization are recorded, without duplicates', async () => {
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    expect((await ls.initialized).ok).toBe(true)
    const library = {
      type: 'Library',
      id: '00000000-0000-0000-0000-0000000000b1',
      namespace: 'Standard',
      name: 'Image',
      version: '0.0.0-dev',
    }
    server.notify('file/rootAdded', { root: library })
    await new Promise((resolve) => setTimeout(resolve, 10))
    server.initReply.contentRoots = [{ type: 'Project', id: CLIENT_ID }, library]
    ls.reconnect()
    expect((await ls.initialized).ok).toBe(true)
    expect(await ls.contentRoots).toHaveLength(2)
    expect(await ls.contentRoots).toEqual(
      expect.arrayContaining([{ type: 'Project', id: CLIENT_ID }, library]),
    )
  })

  test('a re-initialization replaces the recorded content roots with those of its reply', async () => {
    const oldProject = { type: 'Project', id: '00000000-0000-0000-0000-0000000000a1' }
    const newProject = { type: 'Project', id: '00000000-0000-0000-0000-0000000000a2' }
    const oldLibrary = {
      type: 'Library',
      id: '00000000-0000-0000-0000-0000000000b1',
      namespace: 'Standard',
      name: 'Image',
      version: '0.0.0-dev',
    }
    const newLibrary = { ...oldLibrary, id: '00000000-0000-0000-0000-0000000000b2' }
    server.initReply.contentRoots = [oldProject, oldLibrary]
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    expect((await ls.initialized).ok).toBe(true)
    expect(await ls.contentRoots).toEqual([oldProject, oldLibrary])

    // A restarted server mints new root ids: none of the old ones is valid any more.
    server.initReply.contentRoots = [newProject]
    ls.reconnect()
    expect((await ls.initialized).ok).toBe(true)
    expect(await ls.contentRoots).toEqual([newProject])

    // What is announced after the reply is still appended.
    server.notify('file/rootAdded', { root: newLibrary })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await ls.contentRoots).toEqual([newProject, newLibrary])
  })

  test('a request waiting for initialization ends with an error when the server is disposed', async () => {
    const transport = new YjsTransport(doc, CHANNEL)
    ls = new LanguageServer(CLIENT_ID, transport)
    expect((await ls.initialized).ok).toBe(true)
    // The transport closes and never opens again, so initialization never completes.
    transport.close()
    const root = { rootId: CLIENT_ID, segments: [] }
    const waiting = ls.listFiles(root)
    const roots = ls.contentRoots
    await new Promise((resolve) => setTimeout(resolve, 10))

    ls.stopReconnecting()
    ls.release()
    ls = undefined
    const result = await waiting
    expect(result.ok).toBe(false)
    expect(await roots).toEqual([])
  })
})

describe('LanguageServer call samples', () => {
  let doc: Y.Doc
  let ls: LanguageServer | undefined
  const CONTEXT = '00000000-0000-0000-0000-0000000000c1' as ContextId

  /** A server that records the params of `setCallSamples` and answers it with `answer`. */
  function serverAnswering(
    answer: { result: unknown } | { error: { code: number; message: string } },
    features?: string[],
  ) {
    const channel = new YjsChannel<string>(doc, CHANNEL)
    const params: unknown[] = []
    channel.subscribe((raw) => {
      const message = JSON.parse(raw)
      if (typeof message.method !== 'string' || message.id == null) return
      let reply: object
      if (message.method === INIT)
        reply = { result: { contentRoots: [], ...(features ? { features } : {}) } }
      else if (message.method === 'executionContext/setCallSamples') {
        params.push(message.params)
        reply = answer
      } else reply = { result: null }
      queueMicrotask(() =>
        channel.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply })),
      )
    })
    return params
  }

  beforeEach(() => {
    doc = new Y.Doc()
  })
  afterEach(() => {
    ls?.stopReconnecting()
    ls?.release()
    ls = undefined
  })

  test('features are those of the initialization reply; none when it lists none', async () => {
    serverAnswering({ result: null }, ['callSamples'])
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    expect(await ls.features).toEqual(['callSamples'])
    ls.stopReconnecting()
    ls.release()
    doc = new Y.Doc()
    serverAnswering({ result: null })
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    expect(await ls.features).toEqual([])
  })

  test('setCallSamples sends the revision and the whole set', async () => {
    const params = serverAnswering({ result: null }, ['callSamples'])
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    const selections = [
      { expressionId: '11111111-1111-1111-1111-111111111111' as ExpressionId, call: 2 },
    ]
    const result = await ls.setCallSamples(CONTEXT, 12, selections)
    expect(result.ok).toBe(true)
    expect(params).toEqual([{ contextId: CONTEXT, revision: 12, selections }])
  })

  test('the engine refusing a selection with code 2008 is a known error', async () => {
    serverAnswering({ error: { code: 2008, message: 'Invalid call sample' } }, ['callSamples'])
    ls = new LanguageServer(CLIENT_ID, new YjsTransport(doc, CHANNEL))
    const result = await ls.setCallSamples(CONTEXT, 1, [])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.payload).toBeInstanceOf(LsRpcError)
    expect((result.error.payload as LsRpcError).cause).toMatchObject({
      code: ErrorCode.INVALID_CALL_SAMPLE,
    })
  })
})

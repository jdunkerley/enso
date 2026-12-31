import { ENGINE_LOG_APPEND_PATH } from 'enso-common/src/services/engineLogs'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { allowForRealIo } from '../../__tests__/timeBudget.js'
import type { EngineLogChannel } from '../../engineLogs/channel.js'
import { EngineLogHub } from '../../engineLogs/hub.js'
import {
  handleEngineLogAppend,
  handleEngineLogStream,
  isEngineLogAppendRequest,
  isEngineLogStreamRequest,
  MAX_APPEND_BYTES,
  MAX_APPEND_DRAIN_BYTES,
  type AppendRequest,
  type EngineLogStreamOptions,
  type EventStreamRequest,
  type EventStreamResponse,
} from '../engineLogs.js'

allowForRealIo()

class FakeRequest extends EventEmitter implements EventStreamRequest {
  destroyed = false
  constructor(
    readonly url: string,
    readonly method = 'GET',
  ) {
    super()
  }
}

class FakeResponse extends EventEmitter implements EventStreamResponse {
  destroyed = false
  status: number | undefined
  headers: Record<string, string> = {}
  readonly chunks: string[] = []
  ended = false
  /** Make every write throw, as a socket that is already gone does. */
  failWrites = false

  writeHead(status: number, headers: Record<string, string>) {
    this.status = status
    this.headers = headers
    return this
  }
  flushHeaders() {}
  write(chunk: string) {
    if (this.failWrites || this.ended) throw new Error('write after end')
    this.chunks.push(chunk)
    return true
  }
  end(chunk?: string) {
    if (chunk != null) this.chunks.push(chunk)
    this.ended = true
    return this
  }
  get body() {
    return this.chunks.join('')
  }
  /** The events written, as `[name, data]`. */
  events(): [string, unknown][] {
    return this.body
      .split('\n\n')
      .filter((block) => block.startsWith('event: '))
      .map((block) => {
        const [eventLine = '', dataLine = ''] = block.split('\n')
        return [eventLine.slice('event: '.length), JSON.parse(dataLine.slice('data: '.length))]
      })
  }
}

const HEADERS = { 'Cross-Origin-Resource-Policy': 'same-origin' }

let root: string
let projectPath: string
let hub: EngineLogHub
let channel: EngineLogChannel

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'engine-log-stream-'))
  projectPath = path.join(root, 'Project')
  hub = new EngineLogHub({ pollMs: 20 })
  channel = hub.open({
    projectPath,
    logDirectory: path.join(root, 'logs', 'key'),
    localProjectKey: 'key',
  })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await channel.close()
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** The query naming the project as the GUI does: its asset id, `project-<encoded path>`. */
function projectQuery(extra = '') {
  return `${new URLSearchParams({ project: `project-${encodeURIComponent(projectPath)}` })}${extra}`
}

/** Open a stream on `streamHub`. There is deliberately no default, so `undefined` stays `undefined`. */
function openOn(
  streamHub: EngineLogHub | undefined,
  query: string,
  options: EngineLogStreamOptions = {},
  method = 'GET',
) {
  const request = new FakeRequest(`/api/engine-logs/stream?${query}`, method)
  const response = new FakeResponse()
  handleEngineLogStream(request, response, streamHub, HEADERS, options)
  return { request, response }
}

function open(query: string, options: EngineLogStreamOptions = {}, method = 'GET') {
  return openOn(hub, query, options, method)
}

describe('isEngineLogStreamRequest', () => {
  test('recognises the route, with or without a query', () => {
    expect(isEngineLogStreamRequest('/api/engine-logs/stream')).toBe(true)
    expect(isEngineLogStreamRequest('/api/engine-logs/stream?project=x')).toBe(true)
    expect(isEngineLogStreamRequest('/api/engine-logs')).toBe(false)
    expect(isEngineLogStreamRequest('/api/project-service/project/open')).toBe(false)
  })
})

describe('handleEngineLogStream', () => {
  test.each([
    ['a hub that does not hold the project', () => hub],
    ['no hub at all (no project service yet)', () => undefined],
  ])('answers %s with a stream that ends at once', (_, getHub) => {
    const { response } = openOn(
      getHub(),
      new URLSearchParams({ project: 'project-%2Fnowhere' }).toString(),
    )
    expect(response.status).toBe(200)
    expect(response.headers['Content-Type']).toBe('text/event-stream; charset=utf-8')
    expect(response.headers['Cache-Control']).toBe('no-cache, no-transform')
    expect(response.headers['Cross-Origin-Resource-Policy']).toBe('same-origin')
    expect(response.events()).toEqual([['end', { reason: 'not-open' }]])
    expect(response.ended).toBe(true)
  })

  test.each([
    ['no project', ''],
    ['the id of something other than a project', 'project=directory-%252Fx'],
    ['a negative `after`', 'project=project-x&after=-1'],
    ['a `after` that is not a number', 'project=project-x&after=soon'],
  ])('refuses %s', (_, query) => {
    const { response } = open(query)
    expect(response.status).toBe(400)
    expect(response.ended).toBe(true)
  })

  test('refuses anything but GET', () => {
    const { response } = open(projectQuery(), {}, 'POST')
    expect(response.status).toBe(405)
    expect(response.headers['Allow']).toBe('GET')
    expect(response.ended).toBe(true)
  })

  test('sends hello, then the buffered events, then live ones', () => {
    channel.engineStderr(Buffer.from('one\ntwo\n'))
    const { response } = open(projectQuery())
    expect(response.events()).toEqual([
      ['hello', { channel: channel.id, oldestSeq: 1, nextSeq: 3, sessionId: null, logFile: null }],
      ['line', { seq: 1, source: 'stderr', sessionId: null, text: 'one' }],
      ['line', { seq: 2, source: 'stderr', sessionId: null, text: 'two' }],
    ])
    channel.engineStderr(Buffer.from('three\n'))
    expect(response.events().at(-1)).toEqual([
      'line',
      { seq: 3, source: 'stderr', sessionId: null, text: 'three' },
    ])
    expect(response.ended).toBe(false)
  })

  test('resumes after `after` on the same channel, and replays everything for another', () => {
    channel.engineStderr(Buffer.from('1\n2\n3\n'))
    const resumed = open(projectQuery(`&channel=${channel.id}&after=2`)).response
    expect(resumed.events().map(([name, data]) => [name, (data as { seq?: number }).seq])).toEqual([
      ['hello', undefined],
      ['line', 3],
    ])
    const other = open(projectQuery('&channel=an-earlier-opening&after=2')).response
    expect(other.events().filter(([name]) => name === 'line')).toHaveLength(3)
  })

  test('ends the stream when the project closes', async () => {
    const { response } = open(projectQuery())
    await channel.close()
    expect(response.events().at(-1)).toEqual(['end', { reason: 'closed' }])
    expect(response.ended).toBe(true)
  })

  test('writes a heartbeat comment every 15 seconds until the client goes away', () => {
    vi.useFakeTimers()
    const { request, response } = open(projectQuery())
    vi.advanceTimersByTime(15_000)
    expect(response.body.endsWith(': heartbeat\n\n')).toBe(true)
    const written = response.chunks.length
    // The heartbeat is the only timer the stream holds: it is cleared, not just quiet.
    expect(vi.getTimerCount()).toBe(1)
    request.emit('close')
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(response.chunks).toHaveLength(written)
  })

  test('sends nothing more to a client that went away', () => {
    const { request, response } = open(projectQuery())
    request.emit('close')
    channel.engineStderr(Buffer.from('unseen\n'))
    expect(response.body).not.toContain('unseen')
  })

  test('stops when the response closes, or when the request had closed before dispatch', () => {
    const first = open(projectQuery())
    first.response.emit('close')
    channel.engineStderr(Buffer.from('unseen\n'))
    expect(first.response.body).not.toContain('unseen')

    vi.useFakeTimers()
    const clear = vi.spyOn(globalThis, 'clearInterval')
    const request = new FakeRequest(`/api/engine-logs/stream?${projectQuery()}`)
    request.destroyed = true
    const response = new FakeResponse()
    handleEngineLogStream(request, response, hub, HEADERS)
    const written = response.chunks.length
    channel.engineStderr(Buffer.from('later\n'))
    vi.advanceTimersByTime(60_000)
    expect(response.chunks).toHaveLength(written)
    expect(response.body).not.toContain('later')
    expect(clear).not.toHaveBeenCalledWith(undefined)
  })

  test('a write to a socket that is already gone does not throw out of the subscriber', () => {
    vi.useFakeTimers()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { response } = open(projectQuery())
    response.failWrites = true
    expect(() => channel.engineStderr(Buffer.from('lost\n'))).not.toThrow()
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow()
    // The failed write dropped the subscription: later events are not offered again.
    response.failWrites = false
    channel.engineStderr(Buffer.from('later\n'))
    expect(response.body).not.toContain('later')
    expect(error).not.toHaveBeenCalled()
  })
})

class FakePostRequest implements AppendRequest {
  constructor(
    readonly url: string,
    private readonly body: string,
    readonly method = 'POST',
  ) {}
  async *[Symbol.asyncIterator]() {
    yield Buffer.from(this.body)
  }
}

describe('isEngineLogAppendRequest', () => {
  test('recognises the route only', () => {
    expect(isEngineLogAppendRequest(ENGINE_LOG_APPEND_PATH)).toBe(true)
    expect(isEngineLogAppendRequest('/api/engine-logs/stream')).toBe(false)
  })
})

describe('handleEngineLogAppend', () => {
  const projectId = () => `project-${encodeURIComponent(projectPath)}`
  const bodyFor = (project: string, extra: object = {}) =>
    JSON.stringify({ project, level: 'WARN', logger: 'enso.gui.Widgets', message: 'm', ...extra })

  test('adds the formatted lines to the open project and answers 204', async () => {
    const response = new FakeResponse()
    const events: string[] = []
    channel.subscribe({
      event: (e) => e.type === 'line' && events.push(e.text),
      end: () => {},
    })
    await handleEngineLogAppend(
      new FakePostRequest(ENGINE_LOG_APPEND_PATH, bodyFor(projectId())),
      response,
      hub,
      {},
      () => new Date('2026-11-18T10:00:00.000Z'),
    )
    expect(response.status).toBe(204)
    expect(events).toEqual(['[WARN] [2026-11-18T10:00:00.000Z] [enso.gui.Widgets] m'])
  })

  test('refuses a bad body, a closed project, GET and an oversized body', async () => {
    const bad = new FakeResponse()
    await handleEngineLogAppend(new FakePostRequest(ENGINE_LOG_APPEND_PATH, '{'), bad, hub, {})
    expect(bad.status).toBe(400)
    const noProject = new FakeResponse()
    await handleEngineLogAppend(
      new FakePostRequest(ENGINE_LOG_APPEND_PATH, bodyFor('not-a-project-id')),
      noProject,
      hub,
      {},
    )
    expect(noProject.status).toBe(400)
    const closed = new FakeResponse()
    await handleEngineLogAppend(
      new FakePostRequest(ENGINE_LOG_APPEND_PATH, bodyFor('project-%2Fnowhere')),
      closed,
      hub,
      {},
    )
    expect(closed.status).toBe(404)
    const get = new FakeResponse()
    await handleEngineLogAppend(
      new FakePostRequest(ENGINE_LOG_APPEND_PATH, '', 'GET'),
      get,
      hub,
      {},
    )
    expect(get.status).toBe(405)
    const big = new FakeResponse()
    await handleEngineLogAppend(
      new FakePostRequest(
        ENGINE_LOG_APPEND_PATH,
        bodyFor(projectId(), { message: 'x'.repeat(70_000) }),
      ),
      big,
      hub,
      {},
    )
    expect(big.status).toBe(413)
  })
})

describe('handleEngineLogAppend aborts', () => {
  test('a body that fails mid-read ends the response instead of rejecting', async () => {
    const request: AppendRequest = {
      method: 'POST',
      async *[Symbol.asyncIterator]() {
        yield Buffer.from('{')
        throw new Error('aborted')
      },
    }
    const response = new FakeResponse()
    await expect(handleEngineLogAppend(request, response, hub, {})).resolves.toBeUndefined()
    expect(response.ended).toBe(true)
  })

  test('an oversized body in several chunks is answered 413 once', async () => {
    const request: AppendRequest = {
      method: 'POST',
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 5; i++) yield Buffer.alloc(20_000, 'x')
      },
    }
    const response = new FakeResponse()
    await handleEngineLogAppend(request, response, hub, {})
    expect(response.status).toBe(413)
    expect(response.headers.Connection).toBe('close')
  })

  test('an endless oversized body is drained only up to a bound, then the request is ended', async () => {
    const chunk = 16 * 1024
    let sent = 0
    let ended = false
    const request: AppendRequest = {
      method: 'POST',
      async *[Symbol.asyncIterator]() {
        try {
          for (;;) {
            sent += chunk
            yield Buffer.alloc(chunk, 'x')
          }
        } finally {
          // `break` in the handler's `for await` returns the iterator: a real request is destroyed.
          ended = true
        }
      },
    }
    const response = new FakeResponse()
    await handleEngineLogAppend(request, response, hub, {})
    expect(response.status).toBe(413)
    expect(ended).toBe(true)
    expect(sent).toBeGreaterThan(MAX_APPEND_BYTES + MAX_APPEND_DRAIN_BYTES)
    expect(sent).toBeLessThanOrEqual(MAX_APPEND_BYTES + MAX_APPEND_DRAIN_BYTES + 2 * chunk)
  })

  test('a body a little over the limit is drained whole, so the 413 can go out', async () => {
    let ended = false
    let finished = false
    const request: AppendRequest = {
      method: 'POST',
      async *[Symbol.asyncIterator]() {
        try {
          for (let i = 0; i < 10; i++) yield Buffer.alloc(16 * 1024, 'x')
          finished = true
        } finally {
          ended = true
        }
      },
    }
    const response = new FakeResponse()
    await handleEngineLogAppend(request, response, hub, {})
    expect(response.status).toBe(413)
    expect([finished, ended]).toEqual([true, true])
  })
})

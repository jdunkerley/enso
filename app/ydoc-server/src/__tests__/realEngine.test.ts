/**
 * @file Files that other programs change while they are open, with a real engine, the real Node ydoc
 * host and real sockets. Runs only with `ENSO_TEST_ENGINE`, the root of a built engine package (the
 * directory with `bin/enso`), for example:
 *
 *     ENSO_TEST_ENGINE=$PWD/built-distribution/enso-engine-0.0.0-dev-linux-amd64/enso-0.0.0-dev \
 *       corepack pnpm --filter ydoc-server exec vitest run src/__tests__/realEngine.test.ts
 */
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import { createServer } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { readSyncMessage, writeSyncStep1, writeUpdate } from 'y-protocols/sync'
import * as Ast from 'ydoc-shared/ast'
import { answerChanges } from 'ydoc-shared/changesSeen'
import { splitFileContents } from 'ydoc-shared/ensoFile'
import { createModuleFlusher } from 'ydoc-shared/moduleFlusher'
import { DistributedProject } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { LanguageServerSession } from '../languageServerSession'
import { NodeYdocHost } from '../nodeHost'

const ENGINE = process.env.ENSO_TEST_ENGINE
/** Longer than the engine's auto-save delay (6 s). */
const SAVED_MS = 9_000
const START_MS = 180_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

/** Syncs `doc` with the document at `url`, as the GUI's `y-websocket` provider does. */
class DocClient {
  readonly socket: WebSocket
  constructor(url: string, doc: Y.Doc) {
    this.socket = new WebSocket(url)
    this.socket.binaryType = 'arraybuffer'
    const send = (write: (encoder: encoding.Encoder) => void) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      write(encoder)
      if (this.socket.readyState === WebSocket.OPEN)
        this.socket.send(encoding.toUint8Array(encoder))
    }
    this.socket.on('open', () => send((encoder) => writeSyncStep1(encoder, doc)))
    this.socket.on('message', (data: ArrayBuffer) => {
      const decoder = decoding.createDecoder(new Uint8Array(data))
      if (decoding.readVarUint(decoder) !== 0) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      readSyncMessage(decoder, encoder, doc, this)
      if (encoding.length(encoder) > 1) this.socket.send(encoding.toUint8Array(encoder))
    })
    this.socket.on('error', (error) => console.error('GUI socket:', error))
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== this) send((encoder) => writeUpdate(encoder, update))
    })
  }
}

describe.runIf(ENGINE)('with a real engine, a file that another program changes', () => {
  // Made in `beforeAll`: this body runs even when the suite is skipped.
  let directory: string
  let root: string
  let src: string
  const token = crypto.randomBytes(16).toString('hex')
  const host = new NodeYdocHost()
  let engine: ChildProcess
  let rpcPort: number
  let ydocPort: number
  /** What the program printed. */
  let output = ''
  let contextToShow: string
  let rpc: WebSocket

  const file = (name: string) => path.join(src, `${name}.enso`)
  /** Without a difference between line ends. */
  const codeOnDisk = (name = 'Main') =>
    splitFileContents(fs.readFileSync(file(name), 'utf8').replaceAll('\r\n', '\n')).code
  const program = (...lines: string[]) =>
    `from Standard.Base import all\n\nmain =\n${lines.map((line) => `    ${line}\n`).join('')}`

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'enso-outside-change-'))
    root = path.join(directory, 'Outside')
    src = path.join(root, 'src')
    fs.mkdirSync(src, { recursive: true })
    fs.writeFileSync(
      path.join(root, 'package.yaml'),
      'name: Outside\nnamespace: local\nversion: 0.0.1\nedition: 0.0.0-dev\nprefer-local-libraries: true\n',
    )
    fs.writeFileSync(file('Main'), program('a = 1', 'IO.println "run 0"'))
    rpcPort = await freePort()
    ydocPort = await freePort()
    const log = fs.openSync(path.join(directory, 'engine.log'), 'w')
    engine = spawn(
      path.join(ENGINE!, 'bin', process.platform === 'win32' ? 'enso.bat' : 'enso'),
      [
        '--server',
        '--root-id',
        crypto.randomUUID(),
        '--path',
        root,
        '--interface',
        '127.0.0.1',
        '--rpc-port',
        String(rpcPort),
      ],
      {
        cwd: directory,
        // The engine stops when its input ends.
        stdio: ['pipe', log, log],
        shell: process.platform === 'win32',
        env: {
          ...process.env,
          LANGUAGE_SERVER_CHANNEL_TOKEN: token,
          ENSO_DATA_DIRECTORY: path.join(directory, 'data'),
          ENSO_LOG_DIRECTORY: path.join(directory, 'log'),
        },
      },
    )
    await host.listen({
      host: '127.0.0.1',
      port: ydocPort,
      languageServer: { host: '127.0.0.1', port: rpcPort, token },
      token,
    })
    await execute()
  }, START_MS)

  afterAll(async () => {
    rpc?.close()
    await host.closeAll()
    engine?.kill()
    if (process.env.ENSO_TEST_KEEP) console.info(directory)
    else fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  /** Run the program and collect what it prints, as the GUI's own session with the engine does. */
  async function execute() {
    let id = 0
    const connect = () =>
      new Promise<(method: string, params: object) => Promise<unknown>>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${rpcPort}/channel/json?token=${token}`)
        const answers = new Map<number, (message: any) => void>()
        socket.on('error', reject)
        socket.on('close', () => reject(new Error('closed')))
        socket.on('message', (raw) => {
          const message = JSON.parse(raw.toString())
          if (message.id != null) answers.get(message.id)?.(message)
          else if (message.method === 'io/standardOutputAppended') output += message.params.output
        })
        socket.on('open', async () => {
          const request = (method: string, params: object) =>
            new Promise<unknown>((resolve, reject) => {
              const request = ++id
              answers.set(request, (message) =>
                message.error ? reject(new Error(message.error.message)) : resolve(message.result),
              )
              socket.send(JSON.stringify({ jsonrpc: '2.0', id: request, method, params }))
            })
          rpc = socket
          request('session/initProtocolConnection', { clientId: crypto.randomUUID() }).then(
            () => resolve(request),
            reject,
          )
        })
      })
    // The server answers its port before it is ready.
    let request: Awaited<ReturnType<typeof connect>> | undefined
    while (request == null) {
      request = await connect().catch(() => undefined)
      if (request == null) await sleep(500)
    }
    await request('io/redirectStandardOutput', {})
    const contextId = crypto.randomUUID()
    await request('executionContext/create', { contextId })
    const module = 'local.Outside.Main'
    await request('executionContext/push', {
      contextId,
      stackItem: {
        type: 'ExplicitCall',
        methodPointer: { module, definedOnType: module, name: 'main' },
        positionalArgumentsExpressions: [],
      },
    })
    contextToShow = contextId
  }

  /**
   * Show a visualisation of an expression, as the GUI does: the engine does not finish an execution
   * before one is attached (Note [The Driver Attaches Before The Execution Completes] in
   * `project-manager-shim`).
   */
  async function visualize(expressionId: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${rpcPort}/channel/vis-control?token=${token}`)
    const data = new WebSocket(`ws://127.0.0.1:${rpcPort}/channel/vis-data?token=${token}`)
    await Promise.all(
      [socket, data].map((it) => new Promise((resolve) => it.once('open', resolve))),
    )
    const module = 'Standard.Visualization.Preprocessor'
    socket.send(
      JSON.stringify({
        kind: 'attach',
        requestId: crypto.randomUUID(),
        visualizationId: crypto.randomUUID(),
        contextId: contextToShow,
        nodeExternalId: expressionId,
        request: {
          visualizationModule: module,
          expression: { module, definedOnType: module, name: 'default_preprocessor' },
          positionalArgumentsExpressions: [],
        },
      }),
    )
    return () => {
      socket.close()
      data.close()
    }
  }

  let gui: Awaited<ReturnType<typeof openInGui>> | undefined

  afterEach(async () => {
    await gui?.close()
    gui = undefined
  })

  /** Open the project in a GUI. The text of a module is what a person sees, and edits. */
  async function openInGui() {
    const session = `gui-${crypto.randomUUID()}`
    const url = (doc: string) =>
      `ws://127.0.0.1:${ydocPort}/project/${doc}?ls=${session}&token=${token}`
    const index = new Y.Doc()
    const clients = [new DocClient(url('index'), index)]
    const project = new DistributedProject(index)
    const modules = new Map<string, Y.Doc>()
    const names = fs.readdirSync(src)
    await vi.waitFor(() => expect([...project.modules.keys()].sort()).toEqual(names.sort()), {
      timeout: 30_000,
    })
    for (const name of names) {
      const doc = project.modules.get(name)!
      doc.load()
      // As the GUI's module store does, which so repairs a tree that a merge broke.
      new Ast.MutableModule(doc).observe(() => {})
      answerChanges(doc)
      clients.push(new DocClient(url(doc.guid), doc))
      modules.set(name.replace('.enso', ''), doc)
    }
    const text = (name = 'Main') => new Ast.MutableModule(modules.get(name)!).root()?.code()
    await vi.waitFor(
      () => {
        for (const name of modules.keys()) expect(text(name)).toBe(codeOnDisk(name))
      },
      { timeout: 30_000 },
    )
    const expression = (code: string) => {
      let found: Ast.MutableAst | undefined
      const module = new Ast.MutableModule(modules.get('Main')!)
      Ast.visitRecursive(module.root()!, (ast) => {
        if (ast.code() === code) found = module.getVersion(ast)
      })
      return found!
    }
    const flusher = createModuleFlusher(index, () => modules.values())
    return {
      text,
      setText: (code: string) => new Ast.MutableModule(modules.get('Main')!).syncToCode(code),
      /** Type `line` above the last line of the module. */
      type: (line: string, name = 'Main') => {
        const code = text(name)!
        const lines = code.split('\n')
        lines.splice(code.endsWith('\n') ? -2 : -1, 0, `    ${line}`)
        new Ast.MutableModule(modules.get(name)!).syncToCode(lines.join('\n'))
      },
      /** The id that the engine knows the expression with this code by. */
      expressionId: (code: string) => expression(code).externalId,
      /** Move the node with this expression. */
      move: (code: string, x: number) => {
        const node = expression(code)
        node.module.getVersion(node).setNodeMetadata({ position: { x, y: 0 } })
      },
      positionOf: (code: string) => expression(code).nodeMetadata.get('position')?.x,
      saveVersion: () => flusher.flush(),
      close: async () => {
        flusher.close()
        for (const { socket } of clients) socket.close()
        await vi.waitFor(() => expect(LanguageServerSession.sessions.has(session)).toBe(false), {
          timeout: 10_000,
        })
        // The Language Server saves as it closes the files.
        await sleep(1_500)
      },
    }
  }

  async function open(...lines: string[]) {
    fs.writeFileSync(file('Main'), program(...lines))
    gui = await openInGui()
    return gui
  }

  /** Another program changes a file, and keeps the rest of it. */
  const changeOutside = (from: string, to: string, name = 'Main') =>
    fs.writeFileSync(file(name), fs.readFileSync(file(name), 'utf8').replace(from, to))

  const LAST = 'IO.println "end"'

  /** Runs git in the project, which is no repository before. */
  const gitIn =
    (autocrlf: string) =>
    (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=test',
          '-c',
          'user.email=test@localhost',
          '-c',
          `core.autocrlf=${autocrlf}`,
          ...args,
        ],
        { cwd: root, stdio: 'pipe' },
      )

  /** What of `lines` is in the file, for the report. */
  const report = (what: string, lines: string[], code = codeOnDisk()) =>
    console.info(
      `RESULT ${what}: ${lines.map((line) => `${line}=${code.includes(line) ? 'kept' : 'LOST'}`).join(', ')}`,
    )

  test('typed, changed outside, typed again, waited, closed', { timeout: 60_000 }, async () => {
    const { type, text, close } = await open('a = 1', LAST)
    type('typed1 = 1')
    await sleep(300)
    changeOutside('    a = 1\n', '    a = 1\n    outside1 = 1\n')
    await sleep(1_500)
    type('typed2 = 2')
    await sleep(SAVED_MS)
    report('waited', ['typed1', 'outside1', 'typed2'])
    const shown = text()
    await close()
    report('closed', ['typed1', 'outside1', 'typed2'])
    const expected = program('a = 1', 'outside1 = 1', 'typed1 = 1', 'typed2 = 2', LAST)
    expect(codeOnDisk()).toBe(expected)
    expect(shown).toBe(expected)
  })

  test('changed outside, typed again and closed at once', { timeout: 60_000 }, async () => {
    const { type, close } = await open('a = 1', LAST)
    type('typed1 = 1')
    await sleep(300)
    changeOutside('    a = 1\n', '    a = 1\n    outside1 = 1\n')
    type('typed2 = 2')
    await sleep(50)
    await close()
    report('closed at once', ['typed1', 'outside1', 'typed2'])
    expect(codeOnDisk()).toBe(program('a = 1', 'outside1 = 1', 'typed1 = 1', 'typed2 = 2', LAST))
  })

  test('changed outside while a person types on', { timeout: 60_000 }, async () => {
    const { type, text } = await open('a = 1', LAST)
    const typed: string[] = []
    for (let i = 0; i < 30; i++) {
      typed.push(`typed${i}x`)
      type(`typed${i}x = ${i}`)
      if (i === 8) changeOutside('    a = 1\n', '    a = 1\n    outside1 = 1\n')
      if (i === 18)
        changeOutside(
          'from Standard.Base import all\n',
          'from Standard.Base import all\n\noutside2 = 2\n',
        )
      await sleep(70)
    }
    await sleep(SAVED_MS)
    report('typed on', [...typed, 'outside1', 'outside2'])
    const code = codeOnDisk()
    for (const line of [...typed, 'outside1', 'outside2'])
      expect(code.split(`${line} =`), line).toHaveLength(2)
    expect(text()).toBe(code)
  })

  test('changed outside, and a version saved', { timeout: 60_000 }, async () => {
    const { type, saveVersion } = await open('a = 1', LAST)
    type('typed1 = 1')
    await sleep(300)
    changeOutside('    a = 1\n', '    a = 1\n    outside1 = 1\n')
    const first = await saveVersion()
    report(`version saved (${first.kind})`, ['typed1', 'outside1'])
    expect(codeOnDisk()).toContain('outside1 = 1')
    await sleep(1_000)
    expect(await saveVersion()).toEqual({ kind: 'flushed' })
    report('version saved again', ['typed1', 'outside1'])
    expect(codeOnDisk()).toBe(program('a = 1', 'outside1 = 1', 'typed1 = 1', LAST))
  })

  test('changed outside, and the program runs the new code', { timeout: 90_000 }, async () => {
    const { text, expressionId } = await open('a = 1', 'b = 2', LAST)
    const stopShowing = await visualize(expressionId('1'))
    const prints = (what: string) =>
      vi
        .waitFor(() => expect(output).toContain(what), { timeout: 30_000, interval: 100 })
        .then(
          () => true,
          () => false,
        )
    expect(await prints('end')).toBe(true)
    changeOutside(LAST, 'IO.println "changed outside"')
    const printed = await prints('changed outside')
    stopShowing()
    console.info(
      `RESULT shown and run: GUI ${text()!.includes('changed outside') ? 'shows' : 'does NOT show'} it, program ${printed ? 'runs' : 'does NOT run'} it`,
    )
    expect(text()).toBe(program('a = 1', 'b = 2', 'IO.println "changed outside"'))
    expect(printed).toBe(true)
  })

  test('touched without a change', { timeout: 60_000 }, async () => {
    const { type, text } = await open('a = 1', LAST)
    type('typed1 = 1')
    await sleep(300)
    fs.utimesSync(file('Main'), new Date(), new Date(Date.now() + 2_000))
    await sleep(1_000)
    type('typed2 = 2')
    await sleep(SAVED_MS)
    report('touched', ['typed1', 'typed2'])
    const expected = program('a = 1', 'typed1 = 1', 'typed2 = 2', LAST)
    expect(text()).toBe(expected)
    expect(codeOnDisk()).toBe(expected)
  })

  test('deleted, typed on, and made again', { timeout: 60_000 }, async () => {
    const { type, text } = await open('a = 1', LAST)
    const contents = fs.readFileSync(file('Main'), 'utf8')
    fs.rmSync(file('Main'))
    await sleep(500)
    type('typed1 = 1')
    await sleep(500)
    expect(text()).toContain('typed1 = 1')
    fs.writeFileSync(file('Main'), contents.replace('    a = 1\n', '    a = 1\n    outside1 = 1\n'))
    await sleep(SAVED_MS)
    report('deleted and made again', ['typed1', 'outside1'])
    expect(codeOnDisk()).toBe(program('a = 1', 'outside1 = 1', 'typed1 = 1', LAST))
  })

  test('replaced by a file without metadata or a last newline', { timeout: 60_000 }, async () => {
    const { type, text } = await open('a = 1', LAST)
    type('typed1 = 1')
    await sleep(SAVED_MS)
    fs.writeFileSync(file('Main'), program('a = 1', 'outside1 = 1', LAST).trimEnd())
    await sleep(1_500)
    // `text` has no last newline then: it is typed inside of the last line but one.
    type('typed2 = 2')
    await sleep(SAVED_MS)
    report('no metadata, no last newline', ['outside1', 'typed2'])
    expect(codeOnDisk()).toBe(program('a = 1', 'outside1 = 1', 'typed2 = 2', LAST).trimEnd())
    expect(text()).toBe(codeOnDisk())
  })

  test('emptied, and typed on', { timeout: 60_000 }, async () => {
    const { text, setText } = await open('a = 1', LAST)
    fs.writeFileSync(file('Main'), '')
    await vi.waitFor(() => expect(text()).toBe(''), { timeout: 5_000 })
    setText(program('typed1 = 1', LAST))
    await sleep(SAVED_MS)
    report('emptied', ['typed1'])
    expect(codeOnDisk()).toBe(program('typed1 = 1', LAST))
  })

  test('a checkout with Windows line ends', { timeout: 90_000 }, async () => {
    const { type, text, move, positionOf } = await open('a = 11', 'b = 22', LAST)
    move('22', 700)
    await sleep(SAVED_MS)
    const git = gitIn('true')
    git('init', '-q')
    git('checkout', '-q', '-b', 'windows')
    git('add', 'src/Main.enso')
    git('commit', '-q', '-m', 'mine')
    git('checkout', '-q', '-b', 'windows-other')
    changeOutside('    a = 11\n', '    a = 11\n    branch = 7\n')
    git('commit', '-q', '-a', '-m', 'other')
    git('checkout', '-q', 'windows')
    await sleep(1_500)
    type('typed1 = 1')
    await sleep(300)
    git('checkout', '-q', 'windows-other')
    await sleep(1_500)
    type('typed2 = 2')
    await sleep(SAVED_MS)
    report('Windows line ends', ['typed1', 'branch = 7', 'typed2'])
    const contents = fs.readFileSync(file('Main'), 'utf8')
    console.info(
      `RESULT Windows line ends: position ${positionOf('22') === 700 ? 'kept' : 'LOST'}, ` +
        `line ends ${/[^\r]\n/.test(contents) ? 'CHANGED' : 'kept'}`,
    )
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true })
    expect(codeOnDisk()).toBe(
      program('a = 11', 'branch = 7', 'b = 22', 'typed1 = 1', 'typed2 = 2', LAST),
    )
    expect(text()).toBe(codeOnDisk())
    expect(positionOf('22')).toBe(700)
    expect(contents).toMatch(/\r\n/)
    expect(contents).not.toMatch(/[^\r]\n/)
  })

  test('a `git checkout` that changes several files', { timeout: 90_000 }, async () => {
    const names = ['Main', 'Lib', 'Other']
    const library = (...lines: string[]) =>
      `from Standard.Base import all\n\nwork =\n${lines.map((line) => `    ${line}\n`).join('')}`
    const contents = (extra: string[]) => {
      fs.writeFileSync(file('Main'), program('a = 1', ...extra, LAST))
      for (const name of names.slice(1))
        fs.writeFileSync(file(name), library('a = 1', ...extra, `"${name}"`))
    }
    const git = gitIn('false')
    git('init', '-q')
    git('checkout', '-q', '-b', 'other')
    contents(['branch = 7'])
    git('add', 'src')
    git('commit', '-q', '-m', 'other')
    git('checkout', '-q', '-b', 'mine')
    contents([])
    gui = await openInGui()
    // The branch that the project is on has what the IDE writes: the metadata.
    for (const name of names) gui.type('first = 0', name)
    await sleep(SAVED_MS)
    git('commit', '-q', '-a', '-m', 'mine')

    // The open files have an edit each that is not saved yet, so git does not see it.
    for (const name of names) gui.type('typed1 = 1', name)
    await sleep(300)
    git('checkout', '-q', 'other')
    await sleep(1_500)
    for (const name of names) gui.type('typed2 = 2', name)
    await sleep(SAVED_MS)
    for (const name of names)
      report(`git checkout, ${name}`, ['typed1', 'branch = 7', 'typed2'], codeOnDisk(name))
    expect(codeOnDisk('Main')).toBe(
      program('a = 1', 'branch = 7', 'typed1 = 1', 'typed2 = 2', LAST),
    )
    for (const name of names.slice(1))
      expect(codeOnDisk(name)).toBe(
        library('a = 1', 'branch = 7', 'typed1 = 1', 'typed2 = 2', `"${name}"`),
      )
    for (const name of names) expect(gui.text(name)).toBe(codeOnDisk(name))
  })
})

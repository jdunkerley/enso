/**
 * @file The runner pipes an opened project's engine stderr: every chunk still reaches this
 * process's stderr, and the project's `EngineLogSink` sees each start, each chunk and the close.
 * The engine is a fake `enso`: a Node script that answers the health check, writes to stderr and
 * crashes when a `<project>.crash` file appears.
 */
import { ChildProcessHandle } from 'enso-common/src/utilities/childProcess'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { allowForRealIo } from '../../__tests__/timeBudget.js'
import { EnsoRunner, type EngineLogSink } from '../ensoRunner.js'
import { Path } from '../types.js'
import { fakeLauncherCommand } from './fakeLauncher.js'
import { ENGINE_STDERR_PORT } from './testPorts.js'

allowForRealIo()

const FAKE_ENSO = `
import * as fs from 'node:fs'
import * as childProcess from 'node:child_process'
import * as http from 'node:http'
const args = process.argv.slice(2)
const value = (flag) => args[args.indexOf(flag) + 1]
const project = value('--path')
const server = http.createServer((_request, response) => response.end('ok'))
server.listen(Number(value('--rpc-port')), '127.0.0.1')
const startsFile = project + '.starts'
const starts = (fs.existsSync(startsFile) ? Number(fs.readFileSync(startsFile, 'utf8')) : 0) + 1
fs.writeFileSync(startsFile, String(starts))
if (fs.existsSync(project + '.noisy')) {
  // Far more than a pipe holds: a write blocks (and so does everything after it) until it is read.
  const filler = 'x'.repeat(1023) + '\\n'
  for (let i = 0; i < 2048; i += 1) process.stderr.write(filler)
}
process.stderr.write('engine ' + starts + ' started\\n')
const stop = () => process.exit(0)
process.stdin.on('data', stop)
process.stdin.on('end', stop)
const crash = setInterval(() => {
  if (fs.existsSync(project + '.crash')) {
    fs.rmSync(project + '.crash')
    clearInterval(crash)
    process.stderr.write('crashing now\\n')
    if (fs.existsSync(project + '.late')) {
      // A grandchild holding the stderr pipe: the engine exits before its last output is read.
      const code = 'setTimeout(() => process.stderr.write("late output" + String.fromCharCode(10)), 400)'
      childProcess
        .spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, detached: true })
        .unref()
    }
    process.exit(3)
  }
}, 20)
`

let root: string
let runner: EnsoRunner

/** Write the fake executable: a `.bat` on Windows (as the runner expects), a script elsewhere. */
async function fakeEnso(directory: string): Promise<Path> {
  const script = path.join(directory, 'fake-enso.mjs')
  await fs.writeFile(script, FAKE_ENSO)
  if (process.platform === 'win32') {
    const launcher = path.join(directory, 'enso.bat')
    await fs.writeFile(launcher, `@"${process.execPath}" "${script}" %*\r\n`)
    return Path(launcher)
  }
  const launcher = path.join(directory, 'enso')
  await fs.writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  await fs.chmod(launcher, 0o755)
  return Path(launcher)
}

function recordingSink() {
  const calls: string[] = []
  const chunks: string[] = []
  const sink: EngineLogSink = {
    engineStarted: () => void calls.push('started'),
    engineStderr: (chunk) => {
      calls.push('stderr')
      chunks.push(chunk.toString('utf8'))
    },
    projectClosed: () => void calls.push('closed'),
  }
  return { sink, calls, stderr: () => chunks.join('').replaceAll('\r\n', '\n') }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'engine-stderr-'))
  runner = new EnsoRunner(await fakeEnso(root), {
    engineCommand: fakeLauncherCommand,
    firstPort: ENGINE_STDERR_PORT,
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

test("the engine's stderr reaches the sink and this process's stderr, start by start", async () => {
  const written: string[] = []
  // `as T` (not `as unknown as T`): `write` is overloaded, and this is its first overload's shape.
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    written.push(Buffer.from(chunk).toString('utf8'))
    return true
  }) as typeof process.stderr.write)
  const { sink, calls, stderr } = recordingSink()
  const project = Path(path.join(root, 'Project'))
  try {
    await runner.openProject(project, 'id', undefined, undefined, sink)
    await vi.waitFor(() => expect(stderr()).toContain('engine 1 started\n'), { timeout: 15_000 })
    expect(calls[0]).toBe('started')

    await fs.writeFile(`${project}.crash`, '')
    await vi.waitFor(() => expect(stderr()).toContain('engine 2 started\n'), { timeout: 15_000 })
    expect(stderr()).toContain('crashing now\n')
    expect(calls.filter((call) => call === 'started')).toHaveLength(2)
    expect(written.join('')).toContain('engine 1 started')
    expect(written.join('')).toContain('crashing now')

    // A close whose graceful shutdown throws still tells the sink, so no tailer is left polling.
    // (Checked here rather than in a test of its own: every fake engine started in parallel with
    // other test files can race them for a port.) The shutdown's wait for the exit is the one
    // `waitForExit` call made from here on; the fake engine still exits, on the newline written
    // to its stdin.
    vi.spyOn(ChildProcessHandle.prototype, 'waitForExit').mockRejectedValueOnce(
      new Error('shutdown failed'),
    )
    await expect(runner.closeProject(project)).rejects.toThrow('shutdown failed')
    expect(calls.at(-1)).toBe('closed')
  } finally {
    // Always stop the fake engine, by the runner's own handle on it, and wait for it to exit.
    vi.restoreAllMocks()
    await runner.closeProject(project)
  }
  expect(calls.at(-1)).toBe('closed')
}, 45_000)

test("an engine's last output, still in the pipe when it exits, comes before the next start", async () => {
  vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as typeof process.stderr.write)
  const events: string[] = []
  const sink: EngineLogSink = {
    engineStarted: () => void events.push('started'),
    engineStderr: (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line) events.push(line)
    },
    projectClosed: () => void events.push('closed'),
  }
  const project = Path(path.join(root, 'Project'))
  try {
    await runner.openProject(project, 'id', undefined, undefined, sink)
    await vi.waitFor(() => expect(events).toContain('engine 1 started'), { timeout: 15_000 })
    await fs.writeFile(`${project}.late`, '')
    await fs.writeFile(`${project}.crash`, '')
    await vi.waitFor(() => expect(events).toContain('engine 2 started'), { timeout: 15_000 })
    expect(events).toEqual([
      'started',
      'engine 1 started',
      'crashing now',
      'late output',
      'started',
      'engine 2 started',
    ])
  } finally {
    vi.restoreAllMocks()
    await runner.closeProject(project)
  }
}, 45_000)

test('a runner given no sink still reads the engine stderr, so a chatty engine is not blocked', async () => {
  let echoed = 0
  let last = ''
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    echoed += chunk.length
    last = Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write)
  const project = Path(path.join(root, 'Project'))
  await fs.writeFile(`${project}.noisy`, '')
  try {
    // The engine writes 2 MB to stderr before it is up; unread, its first write past the pipe's
    // buffer would block it and the health check would never pass.
    await runner.openProject(project, 'id')
    await vi.waitFor(() => expect(last).toContain('engine 1 started'), { timeout: 15_000 })
    expect(echoed).toBeGreaterThan(2048 * 1024)
  } finally {
    vi.restoreAllMocks()
    await runner.closeProject(project)
  }
}, 45_000)

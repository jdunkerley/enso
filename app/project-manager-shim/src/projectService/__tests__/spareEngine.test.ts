/** @file `SpareEngine` with a fake `enso`: start, ready, take, stop, failure, and the line. */
import type { ChildProcess } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { killTree } from '../../childProcess/killTree.js'
import {
  SPARE_KILLED_EXIT_LIMIT_MS,
  SpareEngine,
  spareNotice,
  spawnKey,
  standbyLine,
  type SpareEngineOptions,
  type SpareSpawn,
} from '../spareEngine.js'
import { fakeSpareEnso, isAlive, spareEvents } from './fakeSpareEngine.js'

// The real one, unless a test replaces a call.
vi.mock('../../childProcess/killTree.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../childProcess/killTree.js')>()
  return { killTree: vi.fn(original.killTree) }
})

/**
 * How long to wait for what a real process does (start, log, exit). A wait returns as soon as its
 * condition holds, so the budget costs nothing when all is well: it only bounds a genuine hang. It
 * is long because the suite shares a CI runner with the whole package.
 */
const WAIT_MS = 45_000
// The budget of a whole test and of its cleanup: the waits above, with room to spare.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
/** A bounded stop's own limits, out of the way: `taskkill` alone takes seconds on a busy machine. */
const PATIENT_KILL = { treeKillLimitMs: WAIT_MS, killedExitLimitMs: WAIT_MS }

let root: string
let log: string
let launcher: string
const engines: SpareEngine[] = []

function spawnOf(key: string, env: Record<string, string> = {}): SpareSpawn {
  const args = ['--jvm', '--standby', '--log-level', 'info']
  const [command, commandArgs] =
    launcher.endsWith('.bat') ? ['cmd.exe', ['/c', launcher, ...args]] : [launcher, args]
  return { key, command, args: commandArgs, env: { ...process.env, SPARE_LOG: log, ...env } }
}

function spare(options: SpareEngineOptions = {}): SpareEngine {
  const created = new SpareEngine({ log: () => {}, ...options })
  engines.push(created)
  return created
}

/**
 * The pid of the fake engine that logged the `count`th `start`: the engine itself, which on Windows
 * is a child of the `cmd.exe` whose pid `SpareEngine.pid` reports.
 */
async function fakePid(count: number): Promise<number> {
  return vi.waitFor(
    async () => {
      const starts = (await spareEvents(log)).filter((e) => e.event === 'start')
      expect(starts).toHaveLength(count)
      return starts[count - 1]!.pid
    },
    { timeout: WAIT_MS },
  )
}

/** Wait until the fake engine `pid` has logged `stdin-closed` and is gone. */
async function closedByStdin(pid: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const events = await spareEvents(log)
      expect(events.some((e) => e.event === 'stdin-closed' && e.pid === pid)).toBe(true)
      expect(isAlive(pid)).toBe(false)
    },
    { timeout: WAIT_MS },
  )
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'spare-engine-'))
  log = path.join(root, 'spare.log')
  // Once, before anything runs it: see `fakeSpareEnso`.
  launcher = await fakeSpareEnso(root)
})

afterEach(async () => {
  await Promise.all(engines.splice(0).map((created) => created.stop('test over', { waitMs: 5000 })))
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

test('the key is stable, and changes with any input', () => {
  const inputs = {
    mode: 'jvm' as const,
    args: ['--log-level', 'info'],
    jvmOptions: [],
    env: { A: '1', B: '2' },
  }
  expect(spawnKey(inputs)).toMatch(/^[0-9a-f]{64}$/)
  expect(spawnKey({ ...inputs, env: { B: '2', A: '1' } })).toBe(spawnKey(inputs))
  expect(spawnKey({ ...inputs, args: ['--log-level', 'trace'] })).not.toBe(spawnKey(inputs))
  expect(spawnKey({ ...inputs, jvmOptions: ['-XX:AOTCache=a'] })).not.toBe(spawnKey(inputs))
  expect(spawnKey({ ...inputs, env: { A: '1', B: '3' } })).not.toBe(spawnKey(inputs))
})

test('the line is one line of JSON', () => {
  const line = standbyLine(['--path', 'C:\\A "B"'], { ENSO_LOCAL_PROJECT_ID: 'k' })
  expect(line.endsWith('\n')).toBe(true)
  expect(line.slice(0, -1)).not.toContain('\n')
  expect(JSON.parse(line)).toEqual({
    args: ['--path', 'C:\\A "B"'],
    env: { ENSO_LOCAL_PROJECT_ID: 'k' },
  })
})

test('a spare starts in the temporary directory, warms up, and is taken by its key', async () => {
  const engine = spare()
  engine.start(spawnOf('k1'))
  expect(engine.state).toBe('warming')
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const [start] = await spareEvents(log)
  expect(start?.args).toEqual(['--jvm', '--standby', '--log-level', 'info'])
  expect(await fs.realpath(start!.cwd!)).toBe(await fs.realpath(os.tmpdir()))
  const result = engine.take('k1')
  expect(result.kind).toBe('taken')
  expect(engine.state).toBe('none')
  if (result.kind === 'taken') {
    expect(result.spare.readyAfterMs).toBeGreaterThanOrEqual(0)
    expect(spareNotice(result, result.spare.startedAt + 3000)).toMatch(/pre-started spare used/)
    result.spare.child.stdin?.end()
  }
})

test('a wall clock that steps back does not make the warm-up time negative', async () => {
  const wallClock = Date.now.bind(Date)
  let step = 0
  // Before the spare is made, which takes hold of the clock.
  const stepped = vi.spyOn(Date, 'now').mockImplementation(() => wallClock() + step)
  onTestFinished(() => stepped.mockRestore())
  const engine = spare()
  engine.start(spawnOf('k1'))
  step = -3_600_000
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const result = engine.take('k1')
  expect(result.kind).toBe('taken')
  if (result.kind === 'taken') {
    expect(result.spare.readyAfterMs).toBeGreaterThanOrEqual(0)
    result.spare.child.stdin?.end()
  }
})

test('a spare still warming up is taken as it is', async () => {
  const engine = spare()
  engine.start(spawnOf('k1', { READY_DELAY_MS: '60000' }))
  const pid = await fakePid(1)
  const result = engine.take('k1')
  expect(result.kind).toBe('taken')
  if (result.kind === 'taken') {
    expect(result.spare.readyAfterMs).toBeUndefined()
    expect(spareNotice(result, result.spare.startedAt + 1500)).toBe(
      'Engine: pre-started spare used (started 1.5 s before the open, still warming up)',
    )
    result.spare.child.stderr?.resume()
    result.spare.child.stdin?.end()
  }
  await closedByStdin(pid)
})

test('the ready line is found when it arrives in two chunks, and only once complete', async () => {
  const lines: string[] = []
  const engine = spare({ log: (line) => lines.push(line) })
  engine.start(spawnOf('k1', { READY_SPLIT: '1' }))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const ready = lines.filter((line) => line.startsWith('ready after '))
  expect(ready).toHaveLength(1)
  expect(ready[0]).toMatch(/\(42 ms from its own start\)$/)
})

test('a spare with another key is stopped, not taken', async () => {
  const engine = spare()
  engine.start(spawnOf('k1'))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const pid = await fakePid(1)
  const result = engine.take('k2')
  expect(result).toEqual({ kind: 'none', reason: 'the spare was started with other settings' })
  expect(spareNotice(result, Date.now())).toBe(
    'Engine: no pre-started spare (the spare was started with other settings)',
  )
  expect(engine.state).toBe('none')
  await closedByStdin(pid)
})

test('starting again with the same key keeps the running spare; a new key replaces it', async () => {
  const engine = spare()
  engine.start(spawnOf('k1'))
  const first = engine.pid!
  engine.start(spawnOf('k1'))
  expect(engine.pid).toBe(first)
  // Replaced before its process ran, the first spare would log no start at all.
  const firstFake = await fakePid(1)
  engine.start(spawnOf('k2'))
  expect(engine.pid).not.toBe(first)
  expect(engine.state).toBe('warming')
  await fakePid(2)
  await closedByStdin(firstFake)
})

test('a spare that dies is dropped, and its key is not started again until the failure is cleared', async () => {
  const engine = spare()
  engine.start(spawnOf('k1', { SPARE_DIES: '1' }))
  await vi.waitFor(() => expect(engine.state).toBe('none'), { timeout: WAIT_MS })
  expect(engine.take('k1')).toEqual({ kind: 'none', reason: 'the last spare failed' })
  engine.start(spawnOf('k1', { SPARE_DIES: '1' }))
  expect(engine.state).toBe('none')
  expect((await spareEvents(log)).filter((e) => e.event === 'start')).toHaveLength(1)
  // Another key starts, and does not clear the first one's failure.
  engine.start(spawnOf('k2'))
  expect(engine.state).toBe('warming')
  expect(engine.take('k1').kind).toBe('none')
  engine.start(spawnOf('k1'))
  expect(engine.state).toBe('none')
  engine.clearFailure()
  engine.start(spawnOf('k1'))
  expect(engine.state).toBe('warming')
})

test('a spare that has exited is not taken', async () => {
  const engine = spare()
  engine.start(spawnOf('k1'))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  process.kill(await fakePid(1))
  await vi.waitFor(() => expect(engine.state).toBe('none'), { timeout: WAIT_MS })
  expect(engine.take('k1')).toEqual({ kind: 'none', reason: 'the last spare failed' })
})

test('an executable that cannot be started is a failure, reported after spawn returns', async () => {
  const engine = spare()
  const missing = { ...spawnOf('k1'), command: path.join(root, 'no-such-enso'), args: [] }
  engine.start(missing)
  await vi.waitFor(() => expect(engine.state).toBe('none'), { timeout: WAIT_MS })
  expect(engine.take('k1')).toEqual({ kind: 'none', reason: 'the last spare failed' })
  engine.start(missing)
  expect(engine.state).toBe('none')
})

test('stop closes the spare', async () => {
  const engine = spare()
  engine.start(spawnOf('k1'))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const pid = await fakePid(1)
  engine.stop('quitting')
  expect(engine.state).toBe('none')
  await closedByStdin(pid)
})

test('a stopped spare that does not exit is killed after the grace period, with its children', async () => {
  const engine = spare({ stopGraceMs: 300 })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const launcher = engine.pid!
  const pid = await fakePid(1)
  engine.stop('quitting')
  await vi.waitFor(
    () => {
      expect(isAlive(pid)).toBe(false)
      expect(isAlive(launcher)).toBe(false)
    },
    { timeout: WAIT_MS },
  )
  expect((await spareEvents(log)).some((e) => e.event === 'stdin-closed')).toBe(false)
})

test('stop settles once the spare has exited', async () => {
  const engine = spare()
  engine.start(spawnOf('k1'))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const pid = await fakePid(1)
  const stopped = engine.stop('quitting')
  expect(engine.alive).toBe(true)
  await stopped
  expect(engine.alive).toBe(false)
  await closedByStdin(pid)
})

test('a bounded stop kills a spare that does not exit in time, and settles on its exit', async () => {
  // The grace period of a plain stop is far longer than the test.
  const engine = spare({ stopGraceMs: 60_000, ...PATIENT_KILL })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  await vi.waitFor(() => expect(engine.state).toBe('ready'), { timeout: WAIT_MS })
  const launcher = engine.pid!
  const pid = await fakePid(1)
  await engine.stop('quitting', { waitMs: 300 })
  expect(engine.alive).toBe(false)
  expect(isAlive(launcher)).toBe(false)
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: WAIT_MS })
})

test('a bounded stop also waits for a spare stopped earlier that is still exiting', async () => {
  const engine = spare({ stopGraceMs: 60_000, ...PATIENT_KILL })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  const first = await fakePid(1)
  // Replacing it stops it; it ignores its stdin, so it is still exiting.
  engine.start(spawnOf('k2', { SPARE_IGNORES_STDIN: '1' }))
  const second = await fakePid(2)
  expect(engine.alive).toBe(true)
  await engine.stop('quitting', { waitMs: 300 })
  expect(engine.alive).toBe(false)
  await vi.waitFor(
    () => {
      expect(isAlive(first)).toBe(false)
      expect(isAlive(second)).toBe(false)
    },
    { timeout: WAIT_MS },
  )
})

test('a bounded stop waits for a slow tree kill (#1025)', async () => {
  const real = vi.mocked(killTree).getMockImplementation()!
  vi.mocked(killTree).mockImplementationOnce(async (...args) => {
    // Longer than the wait for the exit of a killed spare, which must not have begun yet.
    await new Promise((resolve) => setTimeout(resolve, SPARE_KILLED_EXIT_LIMIT_MS + 500))
    await real(...args)
  })
  const engine = spare({ stopGraceMs: 60_000, treeKillLimitMs: WAIT_MS })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  const pid = await fakePid(1)
  await engine.stop('quitting', { waitMs: 50 })
  expect(engine.alive).toBe(false)
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: WAIT_MS })
})

test('a bounded stop ends a spare itself when the kill of its tree does not finish', async () => {
  vi.mocked(killTree).mockImplementationOnce(() => new Promise(() => {}))
  const engine = spare({ stopGraceMs: 60_000, treeKillLimitMs: 50, killedExitLimitMs: WAIT_MS })
  // Started as the real engine is, with no `cmd.exe` in between: its process is the spare itself.
  const script = path.join(root, 'fake-enso.mjs')
  const direct = spawnOf('k1', { SPARE_IGNORES_STDIN: '1' })
  engine.start({ ...direct, command: process.execPath, args: [script, '--standby'] })
  const pid = await fakePid(1)
  expect(engine.pid).toBe(pid)
  await engine.stop('quitting', { waitMs: 50 })
  expect(engine.alive).toBe(false)
  expect(isAlive(pid)).toBe(false)
})

test('two bounded stops at once kill a spare once, and the grace timer not at all', async () => {
  vi.mocked(killTree).mockClear()
  const lines: string[] = []
  const log = (line: string) => lines.push(line)
  const engine = spare({ log, stopGraceMs: 200, ...PATIENT_KILL })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  const pid = await fakePid(1)
  // As a quit does: a `before-quit` listener stops the spare, and so does what holds the quit.
  await Promise.all([
    engine.stop('quitting', { waitMs: 500 }),
    engine.stop('quitting', { waitMs: 500 }),
  ])
  expect(engine.alive).toBe(false)
  expect(killTree).toHaveBeenCalledOnce()
  expect(lines.filter((line) => line.endsWith('killed'))).toEqual([
    expect.stringMatching(/still running 500 ms after its stop: killed$/),
  ])
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: WAIT_MS })
})

test('a bounded stop waits for a kill in progress, also when the spare itself has exited', async () => {
  const real = vi.mocked(killTree).getMockImplementation()!
  let finishKill = () => {}
  const finished = new Promise<void>((resolve) => (finishKill = resolve))
  // The engine is gone, and the kill of its tree still has work to do.
  vi.mocked(killTree).mockImplementationOnce(async (...args) => {
    await real(...args)
    await finished
  })
  const engine = spare({ stopGraceMs: 100, ...PATIENT_KILL })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  const pid = await fakePid(1)
  // Replaced, so that only the grace period's kill is under way.
  engine.start(spawnOf('k2'))
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: WAIT_MS })
  let settled = false
  const stopped = engine.stop('quitting', { waitMs: WAIT_MS }).then(() => (settled = true))
  // The second spare exits by itself: only the first one's kill is left.
  await closedByStdin(await fakePid(2))
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(settled).toBe(false)
  expect(engine.alive).toBe(true)
  finishKill()
  await stopped
  expect(engine.alive).toBe(false)
})

test('a bounded stop joins the kill that the grace period has begun', async () => {
  const real = vi.mocked(killTree).getMockImplementation()!
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  vi.mocked(killTree).mockClear()
  vi.mocked(killTree).mockImplementationOnce(async (...args) => {
    await released
    await real(...args)
  })
  const engine = spare({ stopGraceMs: 50, ...PATIENT_KILL })
  engine.start(spawnOf('k1', { SPARE_IGNORES_STDIN: '1' }))
  await fakePid(1)
  void engine.stop('its settings changed')
  await vi.waitFor(() => expect(killTree).toHaveBeenCalledOnce(), { timeout: WAIT_MS })
  const stopped = engine.stop('quitting', { waitMs: 0 })
  setTimeout(release, 100)
  await stopped
  expect(engine.alive).toBe(false)
  expect(killTree).toHaveBeenCalledOnce()
})

test('a kill that fails does not count as the exit of a spare', async () => {
  let child!: ChildProcess
  const eperm = () => child.emit('error', new Error('kill EPERM'))
  vi.mocked(killTree).mockImplementationOnce(async (killed) => {
    child = killed
    // `ChildProcess.kill` reports a failure other than "no such process" as an 'error' event.
    vi.spyOn(child, 'kill').mockImplementationOnce(() => !eperm())
  })
  const engine = spare({ stopGraceMs: 60_000, killedExitLimitMs: 100 })
  const direct = spawnOf('k1', { SPARE_IGNORES_STDIN: '1' })
  const args = [path.join(root, 'fake-enso.mjs'), '--standby']
  engine.start({ ...direct, command: process.execPath, args })
  const pid = await fakePid(1)
  await engine.stop('quitting', { waitMs: 0 })
  expect(child.kill).toHaveBeenCalledOnce()
  expect(isAlive(pid)).toBe(true)
  expect(engine.alive).toBe(true)
  child.kill('SIGKILL')
  await vi.waitFor(() => expect(engine.alive).toBe(false), { timeout: WAIT_MS })
})

test('stopping a spare that could not be started settles', async () => {
  const engine = spare({ stopGraceMs: 60_000 })
  engine.start({ ...spawnOf('k1'), command: path.join(root, 'no-such-enso'), args: [] })
  await engine.stop('quitting')
  expect(engine.alive).toBe(false)
})

test("with no spare running, the notice gives the service's reason, or nothing when spares are off", () => {
  const engine = spare()
  const result = engine.take('k1')
  expect(result).toEqual({ kind: 'none', reason: 'no spare was running', idle: true })
  expect(spareNotice(result, Date.now())).toBe(
    'Engine: no pre-started spare (no spare was running)',
  )
  expect(spareNotice(result, Date.now(), 'a project is open')).toBe(
    'Engine: no pre-started spare (a project is open)',
  )
  expect(spareNotice(result, Date.now(), null)).toBeUndefined()
  // A reason of the take's own wins.
  expect(spareNotice({ kind: 'none', reason: 'the last spare failed' }, Date.now(), null)).toBe(
    'Engine: no pre-started spare (the last spare failed)',
  )
})

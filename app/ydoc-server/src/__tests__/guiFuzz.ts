/**
 * @file A person and another program change one file at the same time, at random, with a simulated
 * clock: the session is the real one, the Language Server is {@link textServer}, and the GUI gets the
 * server's changes late. Every line is written once, so the lines that must be in the file are known.
 */
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { vi } from 'vitest'
import { readSyncMessage, writeSyncStep1, writeUpdate } from 'y-protocols/sync'
import * as Ast from 'ydoc-shared/ast'
import { answerChanges } from 'ydoc-shared/changesSeen'
import { splitFileContents } from 'ydoc-shared/ensoFile'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { moduleState } from 'ydoc-shared/ydocControl'
import * as Y from 'yjs'
import { withUnixLineEnds } from '../outsideChange'
import { YjsConnection, type WSSharedDoc, type YjsSocket } from '../ydoc'
import { seedCrypto, seededRandom } from './seededRandom'
import { openWithGui } from './sessionTestKit'
import { textServer } from './textServer'

export interface FuzzOptions {
  /** The longest that a change takes to the GUI, and an edit to the server, in ms. */
  maxDown?: number
  maxUp?: number
  /** The mean time between two steps, in ms. */
  pace?: number
  /** Changes take now longer, now shorter. */
  jitter?: boolean
  /** Versions are saved in between. */
  flush?: boolean
  /** Answers of the Language Server are held back at times. */
  hold?: boolean
  /** The Language Server refuses edits at times. */
  refuse?: boolean
  /** The GUI loses its connection at times. */
  reconnect?: boolean
  /**
   * The GUI and the server are on the two ends of a socket, as they really are: when it opens, each
   * asks the other for what it missed, which takes a round trip.
   */
  hasSocket?: boolean
  /** How long it takes to apply an update, in ms. */
  cost?: number
  /** The session ends with the last edit, instead of after everything has settled. */
  endAtOnce?: boolean
  /** The GUI does not say which changes it has. */
  isSilent?: boolean
  /** Another GUI is open, too. It gets every change at once and says so, and nobody types in it. */
  isWatched?: boolean
  /** The server starts again at times, when all is saved. */
  restart?: boolean
  /** Of a long module. */
  methods?: number
  linesInMethod?: number
}

/** A time that the simulated clock starts at. */
const START = 1_800_000_000_000
const INDENT = '    '
/** The first names of lines: of the module as it was opened, of the person, of the other program. */
const isDeletable = (line: string) => /^[mgo]\d/.test(line)

let sessions = 0

const syncMessage = (write: (encoder: encoding.Encoder) => void) =>
  encoding.encode((encoder) => {
    encoding.writeVarUint(encoder, 0)
    write(encoder)
  })

/** Take in a message about `doc`. What is to be sent back, if anything. */
function answerSyncMessage(doc: Y.Doc, message: Uint8Array, origin: unknown) {
  const decoder = decoding.createDecoder(message)
  // The others are of who is there.
  if (decoding.readVarUint(decoder) !== 0) return
  const reply = syncMessage((encoder) => readSyncMessage(decoder, encoder, doc, origin))
  return reply.length > 1 ? reply : undefined
}

/** The server's end of a socket. */
class FakeSocket implements YjsSocket {
  binaryType = 'arraybuffer' as const
  readyState: YjsSocket['readyState'] = WebSocket.OPEN
  private readonly listeners: [event: string, listener: (...args: any[]) => void][] = []
  constructor(readonly send: (message: Uint8Array) => void) {}
  on(event: string, listener: (...args: any[]) => void): this {
    this.listeners.push([event, listener])
    return this
  }
  private emit(event: string, ...args: unknown[]) {
    for (const [of, listener] of this.listeners) if (of === event) listener(...args)
  }
  receive(message: Uint8Array) {
    this.emit('message', message)
  }
  ping() {
    this.emit('pong')
  }
  close() {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }
}

/** A GUI in which nobody types, which gets every change at once and says so. */
function openWatcher(wsDoc: WSSharedDoc) {
  // As its connection does.
  wsDoc.clients.add('watcher')
  const doc = new Y.Doc({ guid: wsDoc.doc.guid })
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(wsDoc.doc))
  new Ast.MutableModule(doc).observe(() => {})
  wsDoc.doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'watcher') Y.applyUpdate(doc, update, 'server')
  })
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'server') Y.applyUpdate(wsDoc.doc, update, 'watcher')
  })
  answerChanges(doc)
}

/** What went wrong with this seed. */
export async function fuzz(seed: number, options: FuzzOptions = {}): Promise<string[]> {
  seedCrypto(seed * 7919 + 13)
  const random = seededRandom(seed)
  const below = (end: number) => Math.floor(random() * end)
  const chance = (probability: number) => random() < probability
  const pick = <T>(items: readonly T[]): T => items[below(items.length)]!
  vi.useFakeTimers({ now: START })
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const { cost = 0 } = options
  const applyUpdate = Ast.MutableModule.prototype.applyUpdate
  if (cost > 0)
    vi.spyOn(Ast.MutableModule.prototype, 'applyUpdate').mockImplementation(function (
      this: Ast.MutableModule,
      update,
      origin,
    ) {
      vi.setSystemTime(Date.now() + cost)
      return applyUpdate.call(this, update, origin)
    })
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const problems: string[] = []
  /** The lines that must be in the file at the end. */
  const alive = new Set<string>()
  /** The first words of lines that each side changed or removed. Of one that both did, all is open. */
  const touched = { person: new Set<string>(), outside: new Set<string>() }
  const nameOf = (line: string) => line.trim().split(' ')[0]!
  const isOpenQuestion = (line: string) =>
    touched.person.has(nameOf(line)) && touched.outside.has(nameOf(line))
  const record = (before: string, after: string, side?: keyof typeof touched) => {
    const [linesBefore, linesAfter] = [before, after].map((text) => new Set(text.split('\n')))
    for (const line of linesBefore!)
      if (!linesAfter!.has(line)) {
        alive.delete(line)
        if (side) touched[side].add(nameOf(line))
      }
    for (const line of linesAfter!)
      if (line.trim() && !linesBefore!.has(line)) {
        alive.add(line)
        // Put back by an undo, maybe.
        if (side === 'person') touched.person.add(nameOf(line))
      }
  }
  let serial = 0
  const methods = options.methods ?? 1 + below(3)
  const code = Array.from({ length: methods }, (_, m) => {
    const lines = Array.from(
      { length: options.linesInMethod ?? 2 + below(chance(0.2) ? 30 : 6) },
      (_, i) => `${INDENT}m${m}x${i} = ${i}\n`,
    )
    return `method${m} =\n${lines.join('')}${INDENT}end${m}\n`
  }).join('\n')
  record('', code)

  const ls = textServer(code)
  const { isSilent = false } = options
  const url = `ws://fuzz-${sessions++}`
  const openModule = async () => {
    const opening = openWithGui(url, ls, undefined, { isSilent })
    let isOpen = false
    void opening.then(() => (isOpen = true))
    while (!isOpen) await pass(25)
    const { session, flushModules, answers } = await opening
    await pass(500)
    const serverDoc = session.model.modules.get('Main.enso')!
    // The GUI.
    const doc = new Y.Doc({ guid: serverDoc.guid })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(serverDoc))
    const module = new Ast.MutableModule(doc)
    module.observe(() => {})
    const undoManager = new NodesUndoManager(doc.getMap('nodes'))
    undoManager.addTrackedOrigin('local:userAction')
    return { session, flushModules, answers, serverDoc, doc, module, undoManager }
  }
  let { session, flushModules, answers, serverDoc, doc, module, undoManager } = await openModule()
  const shown = () => module.root()!.code()
  const maxDown = options.maxDown ?? pick([0, 30, 300, 1500, 4000])
  const down = chance(0.3) ? maxDown : below(maxDown + 1)
  const up = chance(0.5) ? 0 : below((options.maxUp ?? 400) + 1)
  /** Whether what is sent in quick succession arrives at once. */
  const isBatched = down > 0 && chance(0.3)
  /** Counts the connections: what was sent on an earlier one does not arrive. */
  let connection = 0
  let isConnected = true
  const connect = (delay: () => number, receive: (update: Uint8Array) => void) => {
    let sent: Uint8Array[] = []
    let last = 0
    return {
      send: (update: Uint8Array) => {
        if (!isConnected) return
        sent.push(update)
        const sentOn = connection
        const at = (last = Math.max(last, Date.now() + delay()))
        const arrive = () => {
          if (sentOn !== connection) return
          for (const update of sent.splice(0, isBatched ? sent.length : 1)) receive(update)
        }
        if (at === Date.now()) arrive()
        else setTimeout(arrive, at - Date.now())
      },
      drop: () => (sent = []),
      flush: () => {
        for (const update of sent.splice(0)) receive(update)
      },
    }
  }
  let socket: FakeSocket | undefined
  const toGui = connect(
    () => (options.jitter ? below(down + 1) : down),
    (message) => {
      if (!options.hasSocket) Y.applyUpdate(doc, message, 'server')
      else {
        const reply = answerSyncMessage(doc, message, 'server')
        if (reply) toServer.send(reply)
      }
    },
  )
  const toServer = connect(
    () => up,
    (message) =>
      options.hasSocket ? socket!.receive(message) : Y.applyUpdate(serverDoc, message, 'gui'),
  )
  /** As `y-websocket` does it in the GUI. */
  const openSocket = () => {
    socket = new FakeSocket((message) => toGui.send(message))
    new YjsConnection(socket, session.getYDoc(serverDoc.guid)!, 'gui')
    toServer.send(syncMessage((encoder) => writeSyncStep1(encoder, doc)))
  }
  /** Connect the GUI's document with the server's. */
  const link = () => {
    if (options.hasSocket) openSocket()
    else
      serverDoc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== 'gui') toGui.send(update)
      })
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'server') return
      toServer.send(
        options.hasSocket ? syncMessage((encoder) => writeUpdate(encoder, update)) : update,
      )
    })
    if (!isSilent) answerChanges(doc)
    if (options.isWatched) openWatcher(session.getYDoc(serverDoc.guid)!)
  }
  link()
  const close = async () => {
    let isReleased = false
    void session.release().then(() => (isReleased = true))
    await pass(5_000)
    if (!isReleased) problems.push('the session does not end')
  }
  const restart = async () => {
    // What becomes of an edit that is not saved is up to the GUI (`carryOver.ts` there).
    ls.touch()
    await pass(20_000)
    if (shown() !== ls.code()) problems.push('not saved before the server starts again')
    checkFlushes()
    toGui.drop()
    toServer.drop()
    await close()
    ;({ session, flushModules, answers, serverDoc, doc, module, undoManager } = await openModule())
    link()
  }
  const disconnect = () => {
    isConnected = false
    connection += 1
    toGui.drop()
    toServer.drop()
    socket?.close()
  }
  const reconnect = () => {
    if (options.hasSocket) {
      isConnected = true
      openSocket()
      return
    }
    const missing = Y.encodeStateAsUpdate(serverDoc, Y.encodeStateVector(doc))
    const missed = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(serverDoc))
    // The GUI's repair of the merged tree comes after what the server missed.
    const repairs: Uint8Array[] = []
    const onRepair = (update: Uint8Array, origin: unknown) => {
      if (origin !== 'server') repairs.push(update)
    }
    doc.on('update', onRepair)
    Y.applyUpdate(doc, missing, 'server')
    doc.off('update', onRepair)
    // The server answers these with changes of its own.
    isConnected = true
    for (const update of [missed, ...repairs]) Y.applyUpdate(serverDoc, update, 'gui')
  }

  // The person.
  const linesOf = (text: string) =>
    text
      .split('\n')
      .filter((line) => line.startsWith(INDENT))
      .map((line) => line.trim())
  const insertAbove = (text: string, line: string, added: string[]) =>
    text.replace(`${INDENT}${line}\n`, [...added, line].map((it) => `${INDENT}${it}\n`).join(''))
  let focus = 'end0'
  let typing: { line: string; rest: string } | undefined
  const act = (change: () => void) => {
    const before = shown()
    change()
    record(before, shown(), 'person')
  }
  const write = (text: string) =>
    act(() => {
      const edit = module.edit()
      edit.getVersion(module.root()!).syncToCode(text)
      module.applyEdit(edit, 'local:userAction')
    })
  const chooseFocus = (text: string, elsewhere: number) => {
    if (!linesOf(text).includes(focus) || chance(elsewhere)) focus = pick(linesOf(text))
  }
  const typeOn = () => {
    const text = shown()
    if (!typing) {
      chooseFocus(text, 0.2)
      const id = serial++
      typing = { line: `g${id}`, rest: pick([` = ${id}`, ` = foo ${id} b`, ` = ${id} + a.b`]) }
      write(insertAbove(text, focus, [typing.line]))
      return
    }
    const { line, rest } = typing
    typing = undefined
    // Another change can have taken the line away for a moment.
    if (!text.includes(`${INDENT}${line}\n`)) return
    const count = 1 + (chance(0.2) ? below(3) : 0)
    const next = line + rest.slice(0, count)
    write(text.replace(`${INDENT}${line}\n`, `${INDENT}${next}\n`))
    if (rest.length > count && !chance(0.03)) typing = { line: next, rest: rest.slice(count) }
  }
  const moveNode = () => {
    const edit = module.edit()
    const nodes: Ast.MutableAst[] = []
    Ast.visitRecursive(edit.root()!, (ast) => {
      if (ast instanceof Ast.MutableAssignment) nodes.push(ast)
    })
    if (nodes.length === 0) return
    pick(nodes).setNodeMetadata({ position: { x: below(10_000), y: 0 } })
    module.applyEdit(edit, 'local:userAction')
  }
  const editSomething = () => {
    const text = shown()
    const action = random()
    const own = linesOf(text).filter(isDeletable)
    if (typing || action < 0.35) typeOn()
    else if (action < 0.6) {
      chooseFocus(text, 0.3)
      const count = 1 + (chance(0.2) ? below(4) : 0)
      const ids = Array.from({ length: count }, () => serial++)
      write(
        insertAbove(
          text,
          focus,
          ids.map((id) => `g${id} = ${id}`),
        ),
      )
    } else if (own.length === 0) return
    else if (action < 0.7) write(text.replace(`${INDENT}${pick(own)}\n`, ''))
    else if (action < 0.8) {
      const line = pick(own)
      const changed = `${line.split(' ')[0]} = edited${serial++}`
      write(text.replace(`${INDENT}${line}\n`, `${INDENT}${changed}\n`))
    } else if (action < 0.87) moveNode()
    else {
      // What an undo is to do with a line that is on its way to the GUI is open.
      const isAllShown = [...alive].every((line) => text.includes(`${line}\n`))
      if (isAllShown) act(() => (chance(0.6) ? undoManager.undo() : undoManager.redo()))
    }
    if (chance(0.3)) undoManager.stopCapturing()
  }

  // The other program.
  const changeOutside = () => {
    const contents = withUnixLineEnds(ls.state.disk)
    const { code } = splitFileContents(contents)
    let text = code
    for (let i = 1 + (chance(0.3) ? below(3) : 0); i > 0; i--) {
      const lines = linesOf(text)
      const id = serial++
      const line = pick(lines.filter(isDeletable))
      const action = random()
      if (action < 0.7 || line == null) {
        const above = chance(0.6) && lines.includes(focus) ? focus : pick(lines)
        const count = 1 + (chance(0.2) ? below(5) : 0)
        const added = Array.from({ length: count }, (_, i) => `o${id}x${i} = ${i}`)
        text = insertAbove(text, above, added)
      } else
        text = text.replace(
          `${INDENT}${line}\n`,
          action < 0.85 ? '' : `${INDENT}${line.split(' ')[0]} = outside${id}\n`,
        )
    }
    record(code, text, 'outside')
    const change = chance(0.25) ? ls.changeOutsideUnseen : ls.changeOutside
    change(text + contents.slice(code.length))
  }

  const flushes = new Map<string, string[]>()
  const checkFlushes = () => {
    for (const answer of answers.splice(0) as { id: string; ok: boolean }[]) {
      const lines = flushes.get(answer.id)!
      const written = new Set(ls.code().split('\n'))
      if (answer.ok)
        for (const line of lines)
          if (alive.has(line) && !written.has(line) && !isOpenQuestion(line))
            problems.push(`saved without ${line.trim()} (${answer.id})`)
    }
  }
  const flush = (id: string) => {
    flushes.set(
      id,
      shown()
        .split('\n')
        .filter((line) => /^\s+g/.test(line)),
    )
    flushModules(id, { [serverDoc.guid]: moduleState(doc) })
  }

  const steps = 15 + below(options.linesInMethod ? 25 : 50)
  const pace = options.pace ?? pick([10, 60, 200, 500])
  let disturbedFor = 0
  let awayFor = 0
  try {
    for (let i = 0; i < steps; i++) {
      if (chance(0.18)) changeOutside()
      if (chance(0.85)) editSomething()
      if (disturbedFor > 0 && --disturbedFor === 0) {
        ls.state.refuseEdits = false
        ls.release()
      } else if (disturbedFor === 0 && chance(0.06)) {
        if (options.refuse) ls.state.refuseEdits = true
        if (options.hold) ls.state[chance(0.6) ? 'holdEdits' : 'holdReads'] = true
        disturbedFor = 1 + below(5)
      }
      if (awayFor > 0 && --awayFor === 0) reconnect()
      else if (options.reconnect && isConnected && chance(0.06)) {
        disconnect()
        awayFor = 1 + below(6)
      }
      if (options.flush && isConnected && chance(0.08)) flush(`version ${i}`)
      if (options.restart && chance(0.06)) await restart()
      await pass(chance(0.2) ? 0 : below(pace * 2))
      checkFlushes()
    }
    ls.state.refuseEdits = false
    ls.release()
    if (!isConnected) reconnect()
    if (options.endAtOnce) toServer.flush()
    else {
      await pass(20_000)
      checkFlushes()
      flush('last')
      await pass(5_000)
      if (!answers.some((answer) => (answer as { ok: boolean }).ok))
        problems.push(`last version not saved: ${JSON.stringify(answers)}`)
      checkFlushes()
      await pass(15_000)
      if (shown() !== ls.code()) problems.push('the GUI shows another text')
    }
    for (const [warning, error] of warnings.mock.calls)
      if (String(warning).startsWith('Cannot tell what the GUI has')) problems.push(`${error}`)
    await close()

    const written = ls
      .code()
      .split('\n')
      .filter((line) => line.trim())
    for (const line of alive)
      if (!written.includes(line) && !isOpenQuestion(line)) problems.push(`lost: ${line.trim()}`)
    for (const line of new Set(written)) {
      if (isOpenQuestion(line)) continue
      if (!alive.has(line)) problems.push(`not to be there: ${line.trim()}`)
      if (written.filter((other) => other === line).length > 1)
        problems.push(`there twice: ${line.trim()}`)
    }
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
  return problems
}

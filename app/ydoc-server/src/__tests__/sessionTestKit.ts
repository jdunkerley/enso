/** @file What the tests of a {@link LanguageServerSession} share: a GUI for it to serve. */
import { expect, vi } from 'vitest'
import { YjsChannel as Channel, type YjsChannelServer } from 'ydoc-channel'
import * as Ast from 'ydoc-shared/ast'
import { answerChanges, CHANGES_SEEN_ORIGIN } from 'ydoc-shared/changesSeen'
import { combineFileParts, splitFileContents, type EnsoFileParts } from 'ydoc-shared/ensoFile'
import {
  encodeControlMessage,
  moduleState,
  parseControlMessage,
  YDOC_CONTROL_CHANNEL,
  type ModuleState,
} from 'ydoc-shared/ydocControl'
import * as Y from 'yjs'
import { LanguageServerSession } from '../languageServerSession'
import { mergeOutsideChange, withUnixLineEnds } from '../outsideChange'
import type { JavaByteBufferClass } from '../YjsBinaryChannel'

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

export const PROJECT_ROOT = '00000000-0000-0000-0000-0000000000aa'

export const noChannels: YjsChannelServer<any> = { onConnect: () => {} }

/** `text` with one edit of the Language Server protocol. */
export function applyTextEdit(
  text: string,
  range: { start: LsPosition; end: LsPosition },
  replacement: string,
) {
  const lineStarts = [0, ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1)]
  const offset = ({ line, character }: LsPosition) => lineStarts[line]! + character
  return text.slice(0, offset(range.start)) + replacement + text.slice(offset(range.end))
}
interface LsPosition {
  line: number
  character: number
}

/** The merge of whole files, as `OutsideChange.merge` in the Language Server does it. */
export function mergeFiles(base: string, disk: string, buffer: string, maxPairs?: number): string {
  const [baseParts, diskParts, ours] = [base, disk, buffer].map((text) =>
    splitFileContents(withUnixLineEnds(text)),
  ) as [EnsoFileParts, EnsoFileParts, EnsoFileParts]
  const isMetadataOurs =
    ours.idMapJson !== baseParts.idMapJson || ours.metadataJson !== baseParts.metadataJson
  return combineFileParts({
    ...(isMetadataOurs ? ours : diskParts),
    code: mergeOutsideChange(baseParts.code, diskParts.code, ours.code, maxPairs),
  })
}

/**
 * A GUI: a copy of each module doc (with the same guid, as a subdoc has), whose updates the test
 * delivers when it chooses. Like the real one, it repairs a tree that the server's changes broke, and
 * it says which of these changes it has unless it `isSilent`.
 */
export async function openWithGui(
  url: string,
  ls: { readonly server: YjsChannelServer },
  names: readonly string[] = ['Main.enso'],
  { isSilent = false }: { readonly isSilent?: boolean } = {},
) {
  const session = LanguageServerSession.get(
    url,
    ls.server,
    noChannels,
    noChannels,
    {} as JavaByteBufferClass,
  )
  const undelivered: [Y.Doc, Uint8Array][] = []
  const repairs: [Y.Doc, Uint8Array][] = []
  const guiDocs = new Map<string, Y.Doc>()
  for (const name of names) {
    await vi.waitFor(() => expect(session.model.modules.get(name)).toBeDefined())
    const serverDoc = session.model.modules.get(name)!
    await vi.waitFor(() => expect(new Ast.MutableModule(serverDoc).root()).toBeDefined())
    const guiDoc = new Y.Doc({ guid: serverDoc.guid })
    Y.applyUpdate(guiDoc, Y.encodeStateAsUpdate(serverDoc))
    new Ast.MutableModule(guiDoc).observe(() => {})
    guiDoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'treeRepair' || origin === CHANGES_SEEN_ORIGIN)
        repairs.push([serverDoc, update])
      else if (origin !== 'server') undelivered.push([serverDoc, update])
    })
    session.getYDoc(serverDoc.guid)!.clients.add('gui')
    if (!isSilent) answerChanges(guiDoc)
    guiDocs.set(name, guiDoc)
  }
  /** What the GUI sends by itself when it got a change: also that it has it. */
  const deliverRepairs = () => {
    for (const [serverDoc, update] of repairs.splice(0)) Y.applyUpdate(serverDoc, update, 'gui')
  }
  deliverRepairs()
  const deliver = () => {
    deliverRepairs()
    for (const [serverDoc, update] of undelivered.splice(0)) Y.applyUpdate(serverDoc, update, 'gui')
  }
  // Made on the first request: two subscribers on one local doc would both consume a message
  // (the wire-contract test brings its own).
  let control: Channel<string> | undefined
  const answers: unknown[] = []
  const flushModules = (id: string, modules: Record<string, ModuleState>) => {
    if (control == null) {
      control = new Channel<string>(session.indexDoc.doc, YDOC_CONTROL_CHANNEL)
      control.subscribe((raw) => answers.push(parseControlMessage(raw)))
    }
    control.send(encodeControlMessage({ type: 'flush', id, modules }))
  }
  const flush = (id: string) =>
    flushModules(
      id,
      Object.fromEntries(Array.from(guiDocs.values(), (doc) => [doc.guid, moduleState(doc)])),
    )
  const guiDoc = guiDocs.get(names[0]!)!
  return { session, guiDoc, guiDocs, deliver, deliverRepairs, flush, flushModules, answers }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

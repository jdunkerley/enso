/** @file A stand-in for the Language Server that treats the text of a file as the real one does. */
import type { YjsChannel, YjsChannelServer } from 'ydoc-channel'
import { splitFileContents } from 'ydoc-shared/ensoFile'
import { computeTextChecksum } from 'ydoc-shared/languageServer'
import { withUnixLineEnds } from '../outsideChange'
import { applyTextEdit, mergeFiles, PROJECT_ROOT } from './sessionTestKit'

const PATH = { rootId: PROJECT_ROOT, segments: ['src', 'Main.enso'] }

/**
 * Stands in for the Language Server with one module, and treats its text as the real one does
 * (`CollaborativeBuffer.scala`): `file/read` answers from the open buffer, an edit must name the
 * buffer's version, edits are saved after a delay and on closing, nothing is written over a file that
 * was changed outside, and such a change is merged into the buffer a moment after it was made.
 */
export function textServer(content: string) {
  const SETTLE_MS = 20
  const state = {
    disk: content,
    autoSaveMs: 150,
    /** The file's time: every write moves it, and so does a touch. */
    time: 0,
    /** Answers to edits are held back while set. */
    holdEdits: false,
    /** Answers to `file/read` are held back while set. They have the contents of when it was asked. */
    holdReads: false,
    /** Every edit is refused while set, not for its version. */
    refuseEdits: false,
  }
  let buffer: string | undefined
  /** What the server last read or wrote. */
  let known = withUnixLineEnds(content)
  let autoSave: ReturnType<typeof setTimeout> | undefined
  let settling: ReturnType<typeof setTimeout> | undefined
  const held: (() => void)[] = []
  const waitingReads: (() => void)[] = []
  const rejected: string[] = []
  let editsReceived = 0
  let channel: YjsChannel<string> | undefined
  const notify = (method: string, params: object) =>
    channel?.send(JSON.stringify({ jsonrpc: '2.0', method, params }))

  /** The file, as the server compares it and gives it to clients. */
  const onDisk = () => withUnixLineEnds(state.disk)
  /** Keeps the line ends that the file has. */
  const write = (text: string) => {
    const isWindows = /\r\n/.test(state.disk) && !/[^\r]\n/.test(state.disk)
    known = text
    state.disk = isWindows ? text.replaceAll('\n', '\r\n') : text
    state.time += 1
  }
  const takeIn = () => {
    clearTimeout(settling)
    settling = undefined
    if (buffer != null && onDisk() !== known) {
      buffer = mergeFiles(known, state.disk, buffer)
      known = onDisk()
      notify('text/fileModifiedOnDisk', { path: PATH })
      if (buffer !== known) scheduleAutoSave()
    }
    for (const answer of waitingReads.splice(0)) answer()
  }
  const save = () => {
    autoSave = undefined
    if (buffer == null) return
    if (onDisk() !== known) return takeIn()
    write(buffer)
    notify('text/autoSave', { path: PATH })
  }
  const scheduleAutoSave = () => {
    clearTimeout(autoSave)
    autoSave = setTimeout(save, state.autoSaveMs)
  }
  const settle = () => {
    clearTimeout(settling)
    settling = setTimeout(takeIn, SETTLE_MS)
  }
  const watcherEvent = () => {
    notify('file/event', { path: PATH, kind: 'Modified' })
    settle()
  }

  const handle = (method: string, params: any): { result: unknown } | { error: object } => {
    switch (method) {
      case 'session/initProtocolConnection':
        return { result: { contentRoots: [{ type: 'Project', id: PROJECT_ROOT }] } }
      case 'file/list':
        return {
          result: {
            paths: [
              {
                type: 'File',
                name: 'Main.enso',
                path: { rootId: PROJECT_ROOT, segments: ['src'] },
              },
            ],
          },
        }
      case 'text/openFile':
        if (buffer == null) buffer = known = onDisk()
        return {
          result: {
            writeCapability: { method: 'text/canEdit', registerOptions: { path: PATH } },
            content: buffer,
            currentVersion: computeTextChecksum(buffer),
          },
        }
      case 'file/info': {
        const time = `2026-12-31T10:00:${String(state.time).padStart(2, '0')}Z`
        return {
          result: {
            attributes: {
              creationTime: time,
              lastAccessTime: time,
              lastModifiedTime: time,
              kind: { type: 'File', name: 'Main.enso', path: PATH },
              byteSize: state.disk.length,
            },
          },
        }
      }
      case 'file/read':
        return { result: { contents: buffer ?? state.disk } }
      case 'text/applyEdit': {
        const { oldVersion, newVersion, edits } = params.edit
        editsReceived += 1
        if (buffer == null) return { error: { code: 3001, message: 'File not opened' } }
        if (state.refuseEdits) {
          rejected.push(newVersion)
          return { error: { code: 3002, message: 'Refused' } }
        }
        if (oldVersion !== computeTextChecksum(buffer)) {
          rejected.push(newVersion)
          return { error: { code: 3003, message: 'Invalid version' } }
        }
        let text = buffer
        for (const edit of edits) text = applyTextEdit(text, edit.range, edit.text)
        if (computeTextChecksum(text) !== newVersion)
          return { error: { code: 3002, message: 'The edit does not give the version it names' } }
        buffer = text
        scheduleAutoSave()
        return { result: null }
      }
      case 'text/save':
        if (params.currentVersion !== computeTextChecksum(buffer!))
          return { error: { code: 3003, message: 'Invalid version' } }
        if (onDisk() !== known) {
          settle()
          return { error: { code: 3005, message: 'File modified on disk' } }
        }
        clearTimeout(autoSave)
        write(buffer!)
        return { result: null }
      case 'text/closeFile':
        if (autoSave != null) {
          if (onDisk() !== known) takeIn()
          clearTimeout(autoSave)
          autoSave = undefined
          write(buffer!)
        }
        clearTimeout(settling)
        settling = undefined
        buffer = undefined
        return { result: null }
      default:
        return { result: null }
    }
  }

  const server: YjsChannelServer = {
    onConnect: (untyped) => {
      const connected = untyped as YjsChannel<string>
      connected.subscribe((raw) => {
        const message = JSON.parse(raw)
        if (typeof message.method !== 'string' || message.id == null) return
        channel = connected
        const answer = () => {
          const body = handle(message.method, message.params)
          const reply = () =>
            connected.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body }))
          const isHeld =
            (message.method === 'text/applyEdit' && state.holdEdits) ||
            (message.method === 'file/read' && state.holdReads)
          if (isHeld) held.push(reply)
          else reply()
        }
        // A client is not given the old text while newer is about to be read.
        if (message.method === 'file/read' && settling != null) waitingReads.push(answer)
        else queueMicrotask(answer)
      })
    },
  }
  return {
    server,
    state,
    rejected,
    editsReceived: () => editsReceived,
    code: () => splitFileContents(state.disk).code,
    /** Another program writes the file. */
    changeOutside: (text: string) => {
      state.disk = text
      state.time += 1
      watcherEvent()
    },
    /** Another program writes the file, and the watcher is late. */
    changeOutsideUnseen: (text: string) => {
      state.disk = text
      state.time += 1
    },
    touch: () => {
      state.time += 1
      watcherEvent()
    },
    takeInNow: takeIn,
    held: () => held.length,
    release: () => {
      state.holdEdits = state.holdReads = false
      for (const reply of held.splice(0)) reply()
    },
  }
}

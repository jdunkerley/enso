import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'
import {
  messageYjsSyncStep1,
  messageYjsSyncStep2,
  messageYjsUpdate,
  readSyncMessage,
  writeSyncStep1,
  writeUpdate,
} from 'y-protocols/sync'
import * as Y from 'yjs'

import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { ObservableV2 } from 'lib0/observable'
import type { YjsChannelServer } from 'ydoc-channel'
import { YjsBinaryChannel, type JavaByteBuffer, type JavaByteBufferClass } from './YjsBinaryChannel'
import { LanguageServerSession } from './languageServerSession'

const pingTimeout = 30000

const messageSync = 0
const messageAwareness = 1

interface AwarenessUpdate {
  added: number[]
  updated: number[]
  removed: number[]
}

type ConnectionId = YjsConnection | string

/** A Yjs document that is shared over multiple websocket connections. */
export class WSSharedDoc {
  doc: Y.Doc
  /**
   * Maps from connection id to set of controlled user ids.
   * Delete all user ids from awareness when this conn is closed.
   */
  conns: Map<ConnectionId, Set<number>>
  awareness: Awareness
  /** Every client that was ever connected (see {@link clientOf}). */
  readonly clients = new Set<unknown>()

  /** Create a {@link WSSharedDoc}. */
  constructor(gc = true) {
    this.doc = new Y.Doc({ gc })
    // this.name = name
    this.conns = new Map()

    this.awareness = new Awareness(this.doc)
    this.awareness.setLocalState(null)

    this.awareness.on(
      'update',
      ({ added, updated, removed }: AwarenessUpdate, conn: ConnectionId | null) => {
        const changedClients = added.concat(updated, removed)
        if (conn !== null) {
          const connControlledIDs = this.conns.get(conn)
          if (connControlledIDs !== undefined) {
            for (const clientID of added) connControlledIDs.add(clientID)
            for (const clientID of removed) connControlledIDs.delete(clientID)
          }
        }
        // broadcast awareness update
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, messageAwareness)
        const update = encodeAwarenessUpdate(this.awareness, changedClients)
        encoding.writeVarUint8Array(encoder, update)
        this.broadcast(encoding.toUint8Array(encoder))
      },
    )
    this.doc.on('update', (update, origin) => this.updateHandler(update, origin))
  }

  /** Which client made an update with this origin: the same one after it connected again. */
  clientOf(origin: unknown): unknown {
    return origin instanceof YjsConnection ? origin.client : origin
  }

  /** Send a message to all connected clients. */
  broadcast(message: Uint8Array): void {
    for (const conn of this.conns.keys()) if (conn instanceof YjsConnection) conn.send(message)
  }

  /** Process an update event from the YDoc document. */
  updateHandler(update: Uint8Array, origin: unknown): void {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageSync)
    writeUpdate(encoder, update)
    const message = encoding.toUint8Array(encoder)
    for (const conn of this.conns.keys())
      if (conn instanceof YjsConnection && conn !== origin) conn.sendUpdate(message)
  }
}

/**
 * Handle servicing incoming WebSocket connection listening for given document updates.
 * @param ws The newly connected WebSocket requesting Yjs document synchronization
 * @param lsUrl Address of the language server to connect to. Each unique language server address
 * will be assigned its own `DistributedProject` instance with a unique namespace of Yjs documents.
 * @param docName The name of the document to synchronize. When the document name is `index`, the
 * document is considered to be the root document of the `DistributedProject` data model.
 */
export function setupGatewayClient(
  ws: YjsSocket,
  lsUrl: string | undefined | null,
  dataUrl: string | undefined | null,
  docName: string,
  byteBuffer: JavaByteBufferClass,
  jsonChannelServer: YjsChannelServer,
  // Unlike `jsonChannelServer`, this is passed straight to `YjsBinaryChannel.acquire`, which requires
  // a `YjsChannelServer<JavaByteBuffer>` — leaving this defaulted to `unknown` was a latent type
  // hole that only surfaced once `tsconfig.node.json` started type-checking this file (#141).
  binaryChannelServer: YjsChannelServer<JavaByteBuffer>,
  visControlChannelServer: YjsChannelServer<string>,
  visDataChannelServer: YjsChannelServer<JavaByteBuffer>,
): void {
  console.log(
    `Setting up Gateway Client: docName=${docName}, lsUrl=${lsUrl ?? 'none'}, dataUrl=${dataUrl ?? 'none'}`,
  )
  // Only the index document exists before a session does. A module document asked for with no
  // session (a stale reconnect that outran the GUI's index reconnect) is refused before building
  // one, which would open two sockets to the Language Server only to be torn down.
  if (lsUrl && docName !== 'index' && !LanguageServerSession.sessions.has(lsUrl)) {
    console.error(`Document '${docName}' not found: no session for the language server.`)
    ws.close()
    return
  }
  const lsSession = getSessionForUrl(
    lsUrl,
    jsonChannelServer,
    visControlChannelServer,
    visDataChannelServer,
    byteBuffer,
  )
  const wsDoc = getSessionDoc(lsSession, docName)
  if (!wsDoc) {
    ws.close()
    // `getSessionForUrl` retained the session for this connection; with no connection to release
    // it on close, an unreleased session would never be disposed. Under the Node ydoc host, which
    // outlives its engines, such a session kept its Language Server client and later took the
    // modules' write capabilities from the session the GUI uses (#593).
    void lsSession.release().catch((error) => console.error('Session release failed.\n', error))
    return
  }

  // The GUI opens its data channel on the index doc but passes `data` on every doc's socket (index
  // and modules alike), so all of them share the index doc's channel, each holding a reference to
  // it. It closes when the last of them does: closing it on any one close left the others, and any
  // later connection, with a dead channel whose requests were never answered (#396).
  const dataSocket =
    dataUrl ?
      YjsBinaryChannel.acquire(lsSession.indexDoc.doc, dataUrl, binaryChannelServer, byteBuffer)
    : undefined

  // Note [A Lost Channel Ends The Session] in `languageServerSession.ts`.
  // The handler goes with this connection: a long-lived channel must not collect one per socket.
  const stopWatchingData = dataSocket?.channel.onClose(() => {
    if (!dataSocket.channel.releasedByAll) lsSession.channelLost()
  })

  // Each GUI has a data channel of its own, which it asks for again when it connects again.
  const connection = new YjsConnection(ws, wsDoc, dataUrl ?? undefined)
  connection.once('close', async () => {
    try {
      stopWatchingData?.()
      dataSocket?.release()
      await lsSession.release()
    } catch (error) {
      console.error('Session release failed.\n', error)
    }
  })
}

function getSessionForUrl(
  lsUrl: string | undefined | null,
  jsonChannelServer: YjsChannelServer,
  visControlServer: YjsChannelServer<string>,
  visDataServer: YjsChannelServer<JavaByteBuffer>,
  byteBufferClass: JavaByteBufferClass,
) {
  let lsSession: LanguageServerSession
  if (lsUrl) {
    lsSession = LanguageServerSession.get(
      lsUrl,
      jsonChannelServer,
      visControlServer,
      visDataServer,
      byteBufferClass,
    )
  } else {
    const anySession = LanguageServerSession.sessions.values().next().value
    if (LanguageServerSession.sessions.size === 1 && anySession) {
      lsSession = anySession
    } else {
      throw `There are too many sessions: ${Array.from(LanguageServerSession.sessions.keys())} - specify one via ?ls=... parameter!`
    }
  }
  return lsSession
}

function getSessionDoc(lsSession: LanguageServerSession, docName: string) {
  const wsDoc = lsSession.getYDoc(docName)
  if (wsDoc == null) {
    console.error(`Document '${docName}' not found in language server session.`)
  }
  return wsDoc
}

/** Subset of WebSocket that can be mocked */
export interface YjsSocket {
  binaryType: 'arraybuffer' | 'nodebuffer' | 'fragments'
  readonly readyState:
    | typeof WebSocket.CONNECTING
    | typeof WebSocket.OPEN
    | typeof WebSocket.CLOSING
    | typeof WebSocket.CLOSED
  on(event: 'close', listener: (code: number, reason: Buffer) => void): this
  on(event: 'message', listener: (data: ArrayBuffer | Buffer, isBinary: boolean) => void): this
  on(event: 'ping' | 'pong', listener: (data: Buffer) => void): this
  send(data: Uint8Array): void
  ping(): void
  close(): void
}

/**
 * Connection that synchronizes state of given shared doc using specified websocket.
 */
export class YjsConnection extends ObservableV2<{ close(): void }> {
  /* Note [Updates Wait Until Both Sides Have Caught Up]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * When a connection opens, each side sends what it has (sync step 1), and the other answers with
   * all that is missing (sync step 2). An update made meanwhile is in that answer. Sent by itself, it
   * would arrive before what was missed while there was no connection, and Yjs takes in what it can
   * of it: the other side has a part of a later change then, without the ones before it. For a
   * module that means text put together from both, and answers to changes that the GUI does not have
   * (Note [The GUI Says Which Changes It Has] in `ydoc-shared/src/changesSeen.ts`).
   *
   * So no update is sent to a client before its step 1 was answered, and none is taken from it before
   * its step 2 has come: `y-websocket` sends them as soon as the socket is open.
   */
  private isClientStateKnown = false
  private hasMissing = false

  ws: YjsSocket
  wsDoc: WSSharedDoc
  /** The client at the other end: its name, or this connection if it did not give any. */
  readonly client: unknown
  /** Create new connection between specified websocket and document */
  constructor(ws: YjsSocket, wsDoc: WSSharedDoc, client?: string) {
    super()
    this.ws = ws
    this.wsDoc = wsDoc
    this.client = client ?? this
    wsDoc.clients.add(this.client)
    const isLoaded = wsDoc.conns.size > 0
    wsDoc.conns.set(this, new Set())
    ws.on('message', (message: ArrayBuffer | Buffer) =>
      this.messageListener(new Uint8Array(message)),
    )
    ws.on('close', () => this.close())
    if (!isLoaded) wsDoc.doc.load()
    this.initPing()
    this.sendSyncMessage()
  }

  private initPing() {
    // Check if connection is still alive
    let pongReceived = true
    const pingInterval = setInterval(() => {
      if (!pongReceived) {
        if (this.wsDoc.conns.has(this)) this.close()
        clearInterval(pingInterval)
      } else if (this.wsDoc.conns.has(this)) {
        pongReceived = false
        try {
          this.ws.ping()
        } catch (error) {
          console.error('Error sending ping:', error)
          this.close()
          clearInterval(pingInterval)
        }
      }
    }, pingTimeout)
    this.ws.on('close', () => clearInterval(pingInterval))
    this.ws.on('pong', () => (pongReceived = true))
  }

  private sendSyncMessage() {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageSync)
    writeSyncStep1(encoder, this.wsDoc.doc)
    this.send(encoding.toUint8Array(encoder))
    const awarenessStates = this.wsDoc.awareness.getStates()
    if (awarenessStates.size > 0) {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageAwareness)
      encoding.writeVarUint8Array(
        encoder,
        encodeAwarenessUpdate(this.wsDoc.awareness, Array.from(awarenessStates.keys())),
      )
      this.send(encoding.toUint8Array(encoder))
    }
  }

  /** Send a message with an update, unless the client still gets it with all that it is missing. */
  sendUpdate(message: Uint8Array): void {
    if (this.isClientStateKnown) this.send(message)
  }

  /** Send raw message over websocket. */
  send(message: Uint8Array): void {
    if (this.ws.readyState !== WebSocket.CONNECTING && this.ws.readyState !== WebSocket.OPEN) {
      this.close()
    }
    try {
      this.ws.send(message)
    } catch {
      this.close()
    }
  }

  private messageListener(message: Uint8Array) {
    try {
      const encoder = encoding.createEncoder()
      const decoder = decoding.createDecoder(message)
      const messageType = decoding.readVarUint(decoder)
      switch (messageType) {
        case messageSync: {
          const step = decoding.peekVarUint(decoder)
          if (step === messageYjsSyncStep2) this.hasMissing = true
          else if (step === messageYjsUpdate && !this.hasMissing) break
          encoding.writeVarUint(encoder, messageSync)
          readSyncMessage(decoder, encoder, this.wsDoc.doc, this)
          // If the `encoder` only contains the type of reply message and no
          // message, there is no need to send the message. When `encoder` only
          // contains the type of reply, its length is 1.
          if (encoding.length(encoder) > 1) {
            this.send(encoding.toUint8Array(encoder))
          }
          if (step === messageYjsSyncStep1) this.isClientStateKnown = true
          break
        }
        case messageAwareness: {
          const update = decoding.readVarUint8Array(decoder)
          applyAwarenessUpdate(this.wsDoc.awareness, update, this)
          break
        }
      }
    } catch (error) {
      console.error(error)
      // @ts-expect-error Emit a custom event.
      this.wsDoc.doc.emit('error', [error])
    }
  }

  private close() {
    const controlledIds = this.wsDoc.conns.get(this)
    this.wsDoc.conns.delete(this)
    if (controlledIds != null) {
      removeAwarenessStates(this.wsDoc.awareness, Array.from(controlledIds), null)
    }
    this.ws.close()
    this.emit('close', [])
    if (this.wsDoc.conns.size === 0) {
      // @ts-expect-error Emit a custom event.
      this.wsDoc.doc.emit('unload', [])
    }
  }
}

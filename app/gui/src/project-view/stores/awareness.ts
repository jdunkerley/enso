import { Vec2 } from '@/util/data/vec2'
import { reactive } from 'vue'
import { Awareness as YjsAwareness } from 'y-protocols/awareness'
import { takeEditClientId } from 'ydoc-shared/clientIds'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

// === Public types ===

export type FileName = string

export interface UploadingFile {
  sizePercentage: number
  method: ExternalId
  position: Vec2
}

// === Awareness wrapper ===

/** A thin wrapper around `Awareness` from `yjs`, providing helper methods for Enso IDE-specific state. */
export class Awareness {
  public internal: YjsAwareness
  private uploadingFiles: Map<ClientId, Uploads>

  /** The presence in a project, by its index doc: every document in it gets the client id of that. */
  constructor(doc: Y.Doc) {
    // Before anything uses the id: a module's document would change it at the first edit, and is
    // looked up in the presence by its id.
    takeEditClientId(doc)
    this.internal = new YjsAwareness(doc)
    this.internal.setLocalState(initialState())
    this.uploadingFiles = reactive(new Map())

    this.internal.on('update', (updates: AwarenessUpdates) => {
      updates.removed.forEach((id) => this.uploadingFiles.delete(id))
      for (const id of [...updates.added, ...updates.updated]) {
        const uploads = this.internal.getStates().get(id)?.uploads
        if (uploads) {
          this.uploadingFiles.set(id, structuredClone(uploads))
        }
      }
    })
  }

  /** TODO: Add docs */
  public addOrUpdateUpload(name: FileName, file: UploadingFile) {
    this.withUploads((uploads) => {
      uploads[name] = file
    })
  }

  /** TODO: Add docs */
  public removeUpload(name: FileName) {
    this.withUploads((uploads) => {
      delete uploads[name]
    })
  }

  /** TODO: Add docs */
  public allUploads(): Iterable<[FileName, UploadingFile]> {
    return [...this.uploadingFiles.values()].flatMap((uploads) => [...Object.entries(uploads)])
  }

  private withUploads(f: (uploads: Uploads) => void) {
    const state = this.internal.getLocalState() as State
    f(state.uploads)
    this.internal.setLocalState(state)
  }
}

// === Private types ===

type ClientId = number

interface State {
  uploads: Uploads
}

type Uploads = Record<FileName, UploadingFile>

const initialState: () => State = () => ({ uploads: {} })

interface AwarenessUpdates {
  added: ClientId[]
  removed: ClientId[]
  updated: ClientId[]
}

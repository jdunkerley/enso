/**
 * @file The last saved position of each node of a method, for a node whose position is removed.
 *
 * When two clients write a node's position at the same moment and one of them undoes,
 * `Y.UndoManager` deletes its own value and cannot restore the one before it. Ours can
 * (`NodesUndoManager`), but not that of an older version that edits the project too. The node then stays
 * where it was. Nothing is written by the undo: a write off the undo stack would make later undo or
 * redo steps of that position do nothing (#1003). The next layout edit of the user who undid saves
 * the place (`saveLostPlaces` in `graph.ts`). Other clients only draw the node there: their edit
 * could not end that user's redo, and would spoil it.
 */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import type { DeepReadonly, NodePositionMetadata } from 'ydoc-shared/ast'

/** A `position` as the metadata holds it. */
export type SavedPosition = DeepReadonly<NodePositionMetadata>

/** The size that the user gave a node, which is saved in its position. */
export type GivenSize = Pick<SavedPosition, 'h' | 'w'>
export const givenSize = (saved: GivenSize | undefined) => ({ h: saved?.h, w: saved?.w })

interface LastPlace {
  position: SavedPosition
  /** The node was first placed by this position, after it was in the graph without one. */
  isFirst: boolean
  /** The position is gone from the metadata: by an undo or redo of this client, or not. */
  lost?: 'here' | 'elsewhere' | undefined
  /** The place saved again after a loss: undoing the edit that saved it leads back there. */
  savedAgain?: SavedPosition | undefined
}

/** See the file comment. */
export class LastPlaces {
  private readonly places = new Map<NodeId, LastPlace>()

  /** The node is in the graph with this position. */
  found(id: NodeId, position: SavedPosition) {
    this.places.set(id, { ...this.places.get(id), position, isFirst: false, lost: undefined })
  }

  /** The node, which is in the graph, gets this position. */
  arrived(id: NodeId, position: SavedPosition) {
    const last = this.places.get(id)
    this.places.set(id, { ...last, position, isFirst: last == null, lost: undefined })
  }

  /**
   * The position is gone. Returns the place to go back to, if that is not the last one: `undefined`
   * leaves the node where it is.
   */
  removed(id: NodeId, byOwnUndo: boolean): SavedPosition | undefined {
    const last = this.places.get(id)
    if (!last) return
    if (last.isFirst) {
      // Its first placing is undone: it has no place, as before.
      this.places.delete(id)
      return
    }
    last.lost = byOwnUndo ? 'here' : 'elsewhere'
    if (!byOwnUndo || !last.savedAgain) return
    last.position = last.savedAgain
    return last.position
  }

  /** The node is in a function frame now: what was its place in the method is none. */
  forget(id: NodeId) {
    this.places.delete(id)
  }

  /** The last position of the node, if it is gone from the metadata. */
  lost(id: NodeId): SavedPosition | undefined {
    const last = this.places.get(id)
    return last?.lost ? last.position : undefined
  }

  /** The positions that are for this client to save again. */
  *toSave(): IterableIterator<[NodeId, SavedPosition]> {
    for (const [id, { lost, position }] of this.places) if (lost === 'here') yield [id, position]
  }

  /** The node's last position is being saved again. */
  saving(id: NodeId) {
    const last = this.places.get(id)
    if (last) last.savedAgain = last.position
  }
}

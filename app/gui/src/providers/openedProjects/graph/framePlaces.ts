/**
 * @file The places in their frames of lines that left them, for when they come back.
 *
 * A line that is dedented out of a function frame gets a place in the method. It is written over its
 * place in the frame, and not on the undo stack: it is no edit of the user. Undoing the dedent
 * brings the line back, but not its place (#1028). So this client remembers it, and gives it back as
 * long as the line still has the position it was given then.
 */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import type { SavedPosition } from '$/providers/openedProjects/graph/lastPlaces'
import { reactive } from 'vue'

/** See the file comment. */
export class FramePlaces {
  private readonly replaced = new Map<NodeId, { place: SavedPosition; by: SavedPosition }>()
  /** The places that lines got back, and that are not saved yet. */
  readonly toSave: Map<NodeId, SavedPosition> = reactive(new Map())

  /** The line, which was in a frame at `place`, is placed in the method. */
  replace(id: NodeId, place: SavedPosition, by: SavedPosition) {
    this.replaced.set(id, { place, by })
  }

  /** The saved position of a line that is in a frame now, `position` being what the metadata has. */
  positionOf(id: NodeId, position: SavedPosition | undefined): SavedPosition | undefined {
    const last = this.replaced.get(id)
    if (!last) return position
    this.replaced.delete(id)
    if (position?.inFrame || position?.x !== last.by.x || position.y !== last.by.y) return position
    // It may have been resized meanwhile.
    const { h: _, ...place } = last.place
    const back = position.h != null ? { ...place, h: position.h } : place
    this.toSave.set(id, back)
    return back
  }
}

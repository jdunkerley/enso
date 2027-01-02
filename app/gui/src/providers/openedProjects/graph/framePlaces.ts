/**
 * @file The places in their frames of lines that left them, for when they come back.
 *
 * A line that is dedented out of a function frame gets a place in the method. It is written over its
 * place in the frame, and not on the undo stack: it is no edit of the user. Undoing the dedent
 * brings the line back, but not its place (#1028). So this client remembers it, and gives it back if
 * the line returns to that frame and was not moved in between, by anyone.
 */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { givenSize, type SavedPosition } from '$/providers/openedProjects/graph/lastPlaces'
import { reactive } from 'vue'
import { normalizePosition } from 'ydoc-shared/ast'

/** Of so many lines at most: the ones that left their frames last. */
const MAX_LINES = 100

interface LeftLine {
  /** The host of the frame that the line left. */
  host: NodeId
  /** Its place there, and the position that was written over it, once one was. */
  replaced?: { place: SavedPosition; by: SavedPosition }
}

const isSamePlace = (a: SavedPosition | undefined, b: SavedPosition) =>
  a != null && !a.inFrame && a.x === b.x && a.y === b.y

/** See the file comment. */
export class FramePlaces {
  /** In the order in which they left. */
  private readonly lines = new Map<NodeId, LeftLine>()
  /** The places that lines got back, and that are not saved yet. */
  readonly toSave: Map<NodeId, SavedPosition> = reactive(new Map())

  /** The line is not in the frame of `host` any more, but in the method. */
  left(id: NodeId, host: NodeId) {
    this.lines.delete(id)
    this.lines.set(id, { host })
    if (this.lines.size > MAX_LINES) for (const [oldest] of this.lines) return this.forget(oldest)
  }

  private forget(id: NodeId) {
    this.lines.delete(id)
  }

  /** The line, whose saved position is `place`, a place in a frame, is given one in the method. */
  replace(id: NodeId, place: SavedPosition, by: SavedPosition) {
    const line = this.lines.get(id)
    if (line) line.replaced = { place, by }
  }

  /** The saved position of the line changed: if that moved it, its place in the frame is no more. */
  changed(id: NodeId, position: SavedPosition | undefined) {
    const replaced = this.lines.get(id)?.replaced
    if (replaced && !isSamePlace(position, replaced.by)) this.forget(id)
  }

  /**
   * The saved position of a line that is in the frame of `host` now, `position` being what the
   * metadata has.
   */
  positionIn(
    host: NodeId,
    id: NodeId,
    position: SavedPosition | undefined,
  ): SavedPosition | undefined {
    const line = this.lines.get(id)
    this.forget(id)
    if (line?.host !== host || !line.replaced || !isSamePlace(position, line.replaced.by))
      return position
    // It may have been resized meanwhile.
    const back = normalizePosition({ ...line.replaced.place, ...givenSize(position) })
    this.toSave.set(id, back)
    return back
  }
}

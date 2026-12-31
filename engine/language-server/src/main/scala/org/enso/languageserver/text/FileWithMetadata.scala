package org.enso.languageserver.text

import java.io.File
import java.util.UUID
import scala.concurrent.duration.Deadline

/** A file with what is known of its contents on disk. All contents have the line
  * ends of a buffer (see [[LineEnds]]).
  *
  * @param file the underlying file
  * @param contentsOnDisk the contents that the file had when the language server
  * last read or wrote it, `None` if it did not exist
  * @param openWrites the writes that were not answered yet. The file may get a
  * part of any of them, or all, at any time
  * @param failedWrites the contents of the writes that failed, or ended too late,
  * since the file was last looked at or written. The file may have a part of any
  * of them
  */
case class FileWithMetadata(
  file: File,
  contentsOnDisk: Option[String] = None,
  openWrites: Vector[OpenWrite]  = Vector.empty,
  failedWrites: Set[String]      = Set.empty
) {

  /** Whether these contents of the file are the language server's own, and not
    * those of another program.
    *
    * The start of what an open or a failed write writes is taken for its own, too.
    * Should another program have cut the file off just there, the next save puts
    * back what it removed: nothing that anyone wrote is lost.
    */
  def isKnown(contents: Option[String]): Boolean =
    contents == contentsOnDisk ||
    contents.map(FileWithMetadata.withoutCut).exists { start =>
      openWrites.exists(_.contents.startsWith(start)) ||
      failedWrites.exists(_.startsWith(start))
    }
}

object FileWithMetadata {

  /** The start of a text without what is left of a character, or of a line end,
    * that was cut in two. A part of a character is read as U+FFFD.
    */
  private def withoutCut(start: String): String = {
    val end = start.lastIndexWhere(_ != '\uFFFD') + 1
    start.take(end).stripSuffix("\r")
  }
}

/** A write of a file that has not been answered yet.
  *
  * @param id the id of the request
  * @param contents what is written
  * @param startedAt when it was asked for
  * @param isGivenUp whether a later write was started. Should this one still end,
  * it put old text into the file
  */
case class OpenWrite(
  id: UUID,
  contents: String,
  startedAt: Deadline,
  isGivenUp: Boolean = false
)

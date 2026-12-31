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
  * @param openWrite a write that has not ended as far as is known, or that
  * failed. The file may have a part of its contents
  */
case class FileWithMetadata(
  file: File,
  contentsOnDisk: Option[String] = None,
  openWrite: Option[OpenWrite]   = None
) {

  /** Whether these contents of the file are the language server's own, and not
    * those of another program.
    *
    * The start of what an open write writes is taken for its own, too. Should
    * another program have cut the file off just there, the next save puts back
    * what it removed: nothing that anyone wrote is lost.
    */
  def isKnown(contents: Option[String]): Boolean =
    contents == contentsOnDisk ||
    contents.exists(it =>
      openWrite.exists(_.contents.startsWith(it.stripSuffix("\r")))
    )
}

/** A write of a file.
  *
  * @param id the id of the request
  * @param contents what is written
  * @param startedAt when it was asked for
  * @param isUnderWay whether it has not been answered
  */
case class OpenWrite(
  id: UUID,
  contents: String,
  startedAt: Deadline,
  isUnderWay: Boolean = true
)

package org.enso.languageserver.text

import java.io.File

/** A file with what is known of its contents on disk.
  *
  * @param file the underlying file
  * @param contentsOnDisk the contents that the file had when the language server
  * last read or wrote it, `None` if it did not exist
  * @param unconfirmedWrite the contents of a write that is under way, or of one
  * whose outcome is not known. The file may have a part of them
  */
case class FileWithMetadata(
  file: File,
  contentsOnDisk: Option[String]   = None,
  unconfirmedWrite: Option[String] = None
) {

  /** Whether these contents of the file are the language server's own, and not
    * those of another program.
    */
  def isKnown(contents: Option[String]): Boolean =
    contents == contentsOnDisk ||
    contents.exists(it => unconfirmedWrite.exists(_.startsWith(it)))
}

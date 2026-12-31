package org.enso.languageserver.text

import java.io.File
import org.enso.text.{ContentBasedVersioning, ContentVersion}
import org.enso.text.buffer.Rope
import org.enso.text.editing.model.Position
import org.enso.text.editing.model.Range

/** A buffer state representation.
  *
  * @param fileWithMetadata the file linked to the buffer.
  * @param contents the contents of the buffer.
  * @param inMemory determines if the buffer is in-memory
  * @param version the current version of the buffer contents.
  */
case class Buffer(
  fileWithMetadata: FileWithMetadata,
  contents: Rope,
  inMemory: Boolean,
  version: ContentVersion
) {

  /** Returns a range covering the whole buffer. */
  lazy val fullRange: Range = {
    val lines = contents.lines.length
    Range(
      Position(0, 0),
      Position(lines - 1, contents.lines.drop(lines - 1).characters.length)
    )
  }

  /** Create a buffer with new contents.
    *
    * @param newContents the new contents of the buffer
    * @param inMemory determines if the buffer is in-memory
    * @return the buffer with new provided contents
    */
  def withContents(
    newContents: Rope,
    inMemory: Boolean = inMemory
  )(implicit versionCalculator: ContentBasedVersioning): Buffer =
    copy(
      contents = newContents,
      version  = versionCalculator.evalVersion(newContents.toString),
      inMemory = inMemory
    )

  /** Create a buffer whose file has these contents on disk.
    *
    * @param contentsOnDisk the contents that were read or written
    */
  def withContentsOnDisk(contentsOnDisk: String): Buffer =
    copy(fileWithMetadata =
      fileWithMetadata.copy(
        contentsOnDisk   = Some(contentsOnDisk),
        unconfirmedWrite = None
      )
    )

  /** Create a buffer whose contents are being written to its file. */
  def withWriteStarted: Buffer =
    copy(fileWithMetadata =
      fileWithMetadata.copy(unconfirmedWrite = Some(contents.toString))
    )

  /** Whether the file does not have the contents of the buffer. */
  def hasUnsavedEdits: Boolean =
    !fileWithMetadata.contentsOnDisk.contains(contents.toString)
}

object Buffer {

  /** Creates a new buffer with a freshly generated version.
    *
    * @param file the file linked to the buffer.
    * @param contents the contents of this buffer.
    * @param inMemory determines if the buffer is in-memory
    * @param versionCalculator a digest calculator for content based versioning.
    * @return a new buffer instance.
    */
  def apply(
    file: File,
    contents: String,
    inMemory: Boolean
  )(implicit versionCalculator: ContentBasedVersioning): Buffer =
    Buffer(
      FileWithMetadata(file),
      Rope(contents),
      inMemory,
      versionCalculator.evalVersion(contents)
    )
}

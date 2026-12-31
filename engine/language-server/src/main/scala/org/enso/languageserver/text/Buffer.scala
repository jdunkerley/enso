package org.enso.languageserver.text

import org.enso.languageserver.filemanager.FileSystemFailure
import java.io.File
import org.enso.text.{ContentBasedVersioning, ContentVersion}
import org.enso.text.buffer.Rope
import org.enso.text.editing.model.Position
import org.enso.text.editing.model.Range

import java.util.UUID
import scala.concurrent.duration.Deadline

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
        contentsOnDisk = Some(contentsOnDisk),
        failedWrites   = Set.empty
      )
    )

  /** Create a buffer whose contents are being written to its file. */
  def withWriteStarted(id: UUID): Buffer = {
    val write = OpenWrite(id, contents.toString, Deadline.now)
    copy(fileWithMetadata =
      fileWithMetadata.copy(openWrites =
        fileWithMetadata.openWrites.map(_.copy(isGivenUp = true)) :+ write
      )
    )
  }

  /** Create a buffer one of whose open writes was answered.
    *
    * @param id the id of the write
    * @param result a failure, or whether the file was written
    */
  def withWriteAnswered(
    id: UUID,
    result: Either[FileSystemFailure, Boolean]
  ): Buffer = {
    val (answered, open) = fileWithMetadata.openWrites.partition(_.id == id)
    val file             = fileWithMetadata.copy(openWrites = open)
    copy(fileWithMetadata = answered.headOption.fold(file) { write =>
      result match {
        case Right(false) => file
        case Right(true) if !write.isGivenUp =>
          file.copy(
            contentsOnDisk = Some(write.contents),
            failedWrites   = Set.empty
          )
        // A part of it may have been written, or all, before a later write or
        // after it.
        case _ => file.copy(failedWrites = file.failedWrites + write.contents)
      }
    })
  }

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

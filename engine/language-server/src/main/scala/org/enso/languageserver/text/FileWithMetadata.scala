package org.enso.languageserver.text

import java.io.File
import java.time.OffsetDateTime

/** A file with extra info.
  *
  * @param file the underlying file
  * @param isModifiedOnDisk is the file modified on disk
  * @param isEditedAfterModifiedOnDisk was the buffer edited after the file was
  * found to be modified on disk
  * @param lastModifiedTime the last known modified time on disk
  */
case class FileWithMetadata(
  file: File,
  isModifiedOnDisk: Boolean                = false,
  isEditedAfterModifiedOnDisk: Boolean     = false,
  lastModifiedTime: Option[OffsetDateTime] = None
)

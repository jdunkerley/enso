package org.enso.interpreter.instrument.execution

import org.enso.interpreter.instrument.execution.model.PendingEdit
import org.enso.text.editing.model.IdMap

import java.io.File

trait PendingEdits {

  /** Enqueue pending file edits.
    *
    * @param file the edited file
    * @param edits the list of file edits
    */
  def enqueue(file: File, edits: Seq[PendingEdit]): Unit

  /** The pending file edits, which stay in the queue.
    *
    * @param file the edited file
    * @return the list of pending edits
    */
  def peek(file: File): Seq[PendingEdit]

  /** Dequeue pending file edits.
    *
    * @param file the edited file
    * @return the list of pending edits
    */
  def dequeue(file: File): Seq[PendingEdit]

  /** Update the IdMap of the file.
    *
    * It has all the ids of the file, where they are after the edits made so far,
    * so nothing of an earlier one is kept: an old position of an id would by now
    * be that of another expression.
    *
    * @param file the edited file
    * @param idMap the new updated IdMap
    */
  def updateIdMap(file: File, idMap: IdMap): Unit

  /** Consume the idMap of the file.
    *
    * @param file the edited file
    * @return the IdMap of the file
    */
  def removeIdMap(file: File): Option[IdMap]

  /** List files with pending edits.
    *
    * @return the list of files with pending edits
    */
  def files: Seq[File]
}

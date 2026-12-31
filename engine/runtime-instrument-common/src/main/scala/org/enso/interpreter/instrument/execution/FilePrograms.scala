package org.enso.interpreter.instrument.execution

import org.enso.compiler.core.ProgramText

import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** What the edits of a file are compared with, to tell whether they need an
  * execution (Note [A Comment Runs Nothing] in EditFileCmd).
  */
final class FilePrograms {

  /** The last text of each file that was looked at. The next edit is made to
    * it, and need not parse it again.
    */
  private val last = new ConcurrentHashMap[File, ProgramText]()

  /** The texts a file had when its code was changed without asking for an
    * execution, since the last execution that an edit of the file asked for.
    * What the client sees can be of any of them.
    */
  private val leftWithoutRun =
    new ConcurrentHashMap[File, List[ProgramText]]()

  /** The files whose values are of another program than the one an execution
    * was asked for.
    */
  private val withOldValues = ConcurrentHashMap.newKeySet[File]()

  /** The program of a text of a file. */
  def programOf(file: File, text: String): ProgramText =
    last.compute(
      file,
      (_, known) =>
        if (known != null && known.text == text) known
        else new ProgramText(text)
    )

  /** Notes that the code of a file changes and nobody asks for an execution.
    *
    * @param file the file
    * @param before the text it had
    */
  def changedWithoutRun(file: File, before: ProgramText): Unit = {
    val _ = leftWithoutRun.merge(
      file,
      List(before),
      (known, added) =>
        if (known.exists(_.text == before.text)) known else known ++ added
    )
  }

  /** Notes that an execution of the file is asked for.
    *
    * @param file the file
    * @param before the text it had before the edit that asks
    */
  def runAskedFor(file: File, before: Option[ProgramText]): Unit = {
    if (!before.forall(hasOnlyRun(file, _))) withOldValues.add(file)
    val _ = leftWithoutRun.remove(file)
  }

  /** Whether the values of an earlier execution may not be used for the one
    * asked for: no edit has said which of them the code left without an
    * execution makes old. True once, for the compilation before the execution.
    */
  def takeOldValues(file: File): Boolean = withOldValues.remove(file)

  /** Whether the client can have seen no other program of a file than this. */
  def hasOnlyRun(file: File, program: ProgramText): Boolean =
    leftWithoutRun
      .getOrDefault(file, List())
      .forall(program.isSameProgram(_))

  /** Forgets the text of a file that is closed. */
  def close(file: File): Unit = {
    val _ = last.remove(file)
  }
}

package org.enso.interpreter.instrument.command

import org.enso.compiler.core.ProgramText
import org.enso.interpreter.instrument.execution.RuntimeContext

import java.io.File
import scala.jdk.OptionConverters.RichOptional

private object ReplacedText {

  /* Note [Replacing A Text That A Compilation Waits For]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Opening or closing a file gives its module another text, which must not
   * happen under a running compilation: hence the read compilation lock. The
   * lock is fair, so taking it used to wait for every compilation that was asked
   * for before, too. But since a comment no longer stops the program (Note [A
   * Comment Runs Nothing] in EditFileCmd), its compilation can wait for as long
   * as the program runs, and the close or open behind it would hold up the
   * thread that takes in all edits. So these commands go ahead of the
   * compilations that only wait.
   *
   * Such a compilation then finds the new text. The edits and ids that were
   * still to be applied belong to the old one: they are dropped, or they would
   * be applied to a text that they were not made for.
   */

  /** Drops what was still to be applied to the text that a file has. To be
    * called with the pending edits lock.
    */
  def dropEdits(file: File)(implicit ctx: RuntimeContext): Unit = {
    val dropped = ctx.state.pendingEdits.dequeue(file)
    ctx.state.pendingEdits.removeIdMap(file)
    val before = ctx.executionService.getContext
      .getModuleForFile(file)
      .toScala
      .flatMap(module => Option(module.getLiteralSource))
      .map(source => new ProgramText(source.toString))
    ctx.state.programs.textReplaced(file, before, dropped)
  }
}

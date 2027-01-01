package org.enso.interpreter.instrument.execution.model

import org.enso.polyglot.runtime.Runtime.Api.ExpressionId
import org.enso.text.editing.model.TextEdit

sealed trait PendingEdit {
  def edit:    TextEdit
  def execute: Boolean

  /** Whether the program is another one after the edit; if not, the edit needs
    * no execution (Note [A Comment Runs Nothing] in EditFileCmd).
    */
  def changesProgram: Boolean
}
object PendingEdit {

  /** The edit that was not applied.
    *
    * @param edit a diff describing changes made to a file
    * @param execute whether to execute the program after applying the edit
    * @param changesProgram whether the program is another one after the edit
    */
  case class ApplyEdit(
    edit: TextEdit,
    execute: Boolean,
    changesProgram: Boolean = true
  ) extends PendingEdit

  case class SetExpressionValue(edit: TextEdit, id: ExpressionId, value: String)
      extends PendingEdit {

    /** @inheritdoc */
    override val execute: Boolean = true

    /** @inheritdoc */
    override val changesProgram: Boolean = true
  }

}

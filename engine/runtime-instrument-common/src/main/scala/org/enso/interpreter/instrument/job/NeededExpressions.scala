package org.enso.interpreter.instrument.job

import org.enso.compiler.core.IR
import org.enso.compiler.pass.analyse.DependencyInfo
import org.enso.interpreter.instrument.InstrumentFrame
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import java.util.UUID
import scala.collection.mutable

/** What a run evaluates that is asked for some expressions alone (Note [A
  * Stopped Node Waits To Be Asked For] in StoppedExpressions).
  *
  * @param nodes the statements
  * @param parts the expressions in them, themselves included
  */
final private[job] case class NeededExpressions(
  nodes: Set[ExpressionId],
  parts: Set[ExpressionId]
) {
  def ++(that: NeededExpressions): NeededExpressions =
    NeededExpressions(nodes ++ that.nodes, parts ++ that.parts)
}

private[job] object NeededExpressions {

  /** Finds the statements of the shown function that some expressions are in, all
    * that these need, and what the calls that lead to the function need in its
    * callers. To be called under the compilation lock.
    *
    * @param stack the frames, that of the shown function first
    * @return none if the function has none of the expressions
    */
  def find(stack: List[InstrumentFrame], expressions: Set[ExpressionId])(
    implicit ctx: RuntimeContext
  ): Option[NeededExpressions] = {
    val ofCallers = stack.tails
      .collect {
        case InstrumentFrame(Api.StackItem.LocalCall(call), _, _) :: callers =>
          inFrame(callers, Set(call))
      }
      .flatten
      .toList
    inFrame(stack, expressions).map(ofCallers.foldLeft(_)(_ ++ _))
  }

  /** Those of the function in the top frame. */
  private def inFrame(
    stack: List[InstrumentFrame],
    expressions: Set[ExpressionId]
  )(implicit ctx: RuntimeContext): Option[NeededExpressions] =
    StoppedExpressions
      .shownBody(stack)
      .map { case (module, statements) =>
        val dependencies = DependencyInfo.find(module).dependencies
        val all          = statements.map(new Statement(_))
        val needed       = mutable.LinkedHashSet[Statement]()
        val left = mutable.Queue
          .from(all.filter(_.parts.exists(expressions.contains)))
        while (left.nonEmpty) {
          val statement = left.dequeue()
          if (needed.add(statement)) {
            val uses = statement.expressions.flatMap(part =>
              dependencies
                .get(
                  new DependencyInfo.Type.Static(part.getId, part.getExternalId)
                )
                .fold(Set[UUID]())(_.collect {
                  case dependency: DependencyInfo.Type.Static => dependency.id
                }.toSet)
            )
            left ++= all.filter(other => uses.exists(other.ids))
          }
        }
        NeededExpressions(
          needed.flatMap(_.node).toSet,
          needed.flatMap(_.parts).toSet
        )
      }
      .filter(_.parts.nonEmpty)

  /** A statement, with all that is in it: the lines of a lambda need not be used
    * by its value.
    */
  final private class Statement(ir: IR) {
    val expressions: List[IR]      = ir.preorder().toList
    val ids: Set[UUID]             = expressions.map(_.getId).toSet
    val parts: Set[ExpressionId]   = expressions.flatMap(_.getExternalId).toSet
    val node: Option[ExpressionId] = StoppedExpressions.nodeOf(ir)
  }
}

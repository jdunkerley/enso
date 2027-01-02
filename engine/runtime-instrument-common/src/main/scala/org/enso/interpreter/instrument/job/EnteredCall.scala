package org.enso.interpreter.instrument.job

import org.enso.compiler.core.ir.expression.Application
import org.enso.compiler.refactoring.IRUtils
import org.enso.interpreter.instrument.{
  CacheInvalidation,
  InstrumentFrame,
  RuntimeCache
}
import org.enso.interpreter.instrument.command.RecomputeContextCmd
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters.RichOptional

/** The call that an entered function was last run with.
  *
  * @param arguments the expressions of its arguments
  * @param invalidations how many invalidations the cache of the caller had had
  */
final case class EnteredCall(arguments: Set[ExpressionId], invalidations: Long)

private[job] object EnteredCall {

  /* Note [A Frame Keeps The Values Of One Call]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The values that the frame of an entered function keeps are of the arguments
   * that it was run with. Nothing in the function depends on its callers, so an
   * edit of an argument, or of what it uses, invalidated nothing of it: the next
   * run computed some nodes with the new argument from others of the old one, and
   * those that were not computed again kept the old values.
   *
   * So when a frame is entered the arguments are compared with those of the last
   * time: they have changed if they are other expressions, or if one of them was
   * invalidated since. Then the frame loses all its values. What the arguments are
   * is not compared: an edit of the function itself has its caller make the call
   * again, and that can give arguments that are other objects, of the same value.
   */

  /** An entered function is going to be run: its frame loses the values that are of
    * other arguments.
    *
    * @param call the call in the caller
    * @param caller the cache of the caller's frame
    * @param frame the frame that is entered
    * @param isShown whether it is that of the shown function
    * @return whether the arguments have changed
    */
  def enter(
    contextId: Api.ContextId,
    call: ExpressionId,
    caller: RuntimeCache,
    frame: InstrumentFrame,
    isShown: Boolean
  )(implicit ctx: RuntimeContext): Boolean =
    argumentsOf(call).exists { arguments =>
      val last = ctx.contextManager.enteredCall(contextId, frame.cache)
      ctx.contextManager.enters(
        contextId,
        frame.cache,
        EnteredCall(arguments, caller.runQuery[Long](null, _.invalidations()))
      )
      val hasChanged = last.exists(last =>
        arguments != last.arguments || caller.runQuery[Boolean](
          null,
          cache =>
            arguments.exists(cache.isInvalidatedSince(_, last.invalidations))
        )
      )
      if (hasChanged) {
        // as a rule what has invalidated the arguments has done so with the frame
        val lost = frame.cache.runQuery[Set[ExpressionId]](
          null,
          cache =>
            cache
              .findUUIDs(false, true)
              .asScala
              .filter(id => cache.get(id) != null)
              .toSet
        )
        if (lost.nonEmpty) {
          CacheInvalidation.invalidateAll(List(frame))
          if (isShown)
            RecomputeContextCmd.sendPendingUpdates(
              List(frame),
              contextId,
              Seq(
                CacheInvalidation(
                  CacheInvalidation.StackSelector.All,
                  CacheInvalidation.Command.InvalidateKeys(
                    lost,
                    "the arguments of the entered function have changed"
                  )
                )
              )
            )
        }
      }
      hasChanged
    }

  private def argumentsOf(call: ExpressionId)(implicit
    ctx: RuntimeContext
  ): Option[Set[ExpressionId]] =
    for {
      module <- ctx.executionService.getContext
        .findModuleByExpressionId(call)
        .toScala
      ir   <- Option(module.getIr)
      node <- IRUtils.findByExternalId(ir, call)
      arguments <- node match {
        case application: Application.Prefix => Some(application.arguments)
        case _                               => None
      }
    } yield arguments
      .flatMap(_.preorder())
      .flatMap(_.getExternalId)
      .toSet
}

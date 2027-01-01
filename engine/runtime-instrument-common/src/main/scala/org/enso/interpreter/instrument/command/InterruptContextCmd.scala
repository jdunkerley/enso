package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.RequestId

import java.util.concurrent.atomic.AtomicLong
import scala.concurrent.{ExecutionContext, Future}

/** A command that forces an interruption of the current execution.
  *
  * @param maybeRequestId an option with request id
  * @param request a request for a service
  */
class InterruptContextCmd(
  maybeRequestId: Option[RequestId],
  request: Api.InterruptContextRequest
) extends AsynchronousCommand(maybeRequestId) {

  /** Numbered on creation, in the order the requests arrive (Note [A Node Is
    * Run Once In Its Own Environment] in ExpressionExecutionState).
    */
  private val number = InterruptContextCmd.arrived.incrementAndGet()

  /** @inheritdoc */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (doesContextExist) {
      Future {
        // in this order: what starts in between sees the one or the other
        ctx.contextManager.interrupt(request.contextId, number)
        ctx.executionService.getContext.getThreadManager.interruptThreads()
        reply(Api.InterruptContextResponse(request.contextId))
      }
    } else {
      replyWithContextNotExistError()
    }

  private def doesContextExist(implicit ctx: RuntimeContext): Boolean = {
    ctx.contextManager.contains(request.contextId)
  }

  private def replyWithContextNotExistError()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    Future {
      reply(Api.ContextNotExistError(request.contextId))
    }
}

object InterruptContextCmd {

  private val arrived = new AtomicLong()

  /** How many interrupts have arrived so far, of all contexts. */
  def arrivedSoFar: Long = arrived.get()
}

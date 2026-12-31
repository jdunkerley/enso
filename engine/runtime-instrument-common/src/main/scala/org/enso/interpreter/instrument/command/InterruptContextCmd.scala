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

  /** Numbered on creation, in the order the requests arrive (Note [A Stop
    * Reaches What Has Not Started] in ExecuteJob).
    */
  private val number = InterruptContextCmd.arrived.incrementAndGet()

  /** @inheritdoc */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (doesContextExist) {
      Future {
        // first what has not started, then what runs: a program that starts in
        // between looks for the Stop once it can be interrupted
        ctx.contextManager.stop(request.contextId, number)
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

  /** How many Stops have arrived so far. */
  def stopsSoFar: Long = arrived.get()
}

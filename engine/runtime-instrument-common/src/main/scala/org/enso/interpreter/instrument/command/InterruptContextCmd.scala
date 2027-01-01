package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.RequestId

import java.util.concurrent.atomic.AtomicLong
import scala.concurrent.{ExecutionContext, Future}

/** A command that stops what the context runs, and what with effects waits.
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
        // in this order: what starts in between sees the one or the other, as it
        // looks for the interrupt once it can be interrupted
        val isRunning =
          ctx.contextManager.interrupt(request.contextId, number)
        ctx.executionService.getContext.getThreadManager
          .interruptTasksOf(request.contextId)
        reply(Api.InterruptContextResponse(request.contextId))
        if (!isRunning)
          notify(Api.ExecutionEnded(request.contextId, wasStopped = true))
      }
    } else {
      replyWithContextNotExistError()
    }

  /* Note [A Stop Ends When The Run Has Ended]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The response says that the interrupt was made known. The program ends at its
   * next safepoint, and a call of Java or of a database has none before its end.
   * Every run sends `ExecutionStarted` when it begins. `ExecutionEnded` comes when
   * nothing of the context runs any more, with all updates sent, and tells of all
   * Stops that came in between. That can be later than the end of the run: a job
   * that is given up ends at once, and its guest code goes on (#996). If another
   * run begins by then, one `ExecutionEnded` is for both, and if that code was
   * stopped, the run waits for its end. If nothing runs, the Stop sends it itself. Nothing that
   * was asked for before the Stop evaluates a stopped node after that (Note [A
   * Stopped Node Waits To Be Asked For] in StoppedExpressions).
   *
   * It is not the response, since the client waits for that for some seconds
   * only, and not `ExecutionComplete`, which a run that is skipped does not send.
   */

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

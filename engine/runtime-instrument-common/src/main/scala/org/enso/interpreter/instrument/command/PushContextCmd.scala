package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.execution.{Executable, RuntimeContext}
import org.enso.interpreter.instrument.job.{EnsureCompiledJob, ExecuteJob}
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.RequestId

import scala.concurrent.{ExecutionContext, Future}

/** A command that pushes an item onto a stack.
  *
  * @param maybeRequestId an option with request id
  * @param request a request for a service
  */
class PushContextCmd(
  maybeRequestId: Option[RequestId],
  request: Api.PushContextRequest
) extends AsynchronousCommand(maybeRequestId) {

  /** @inheritdoc */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (doesContextExist) {
      pushItemOntoStack() flatMap (scheduleExecutionIfNeeded(_))
    } else {
      replyWithContextNotExistError()
    }

  private def doesContextExist(implicit ctx: RuntimeContext): Boolean = {
    ctx.contextManager.contains(request.contextId)
  }

  private def replyWithContextNotExistError()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] = {
    Future {
      reply(Api.ContextNotExistError(request.contextId))
    }
  }

  private def pushItemOntoStack()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Boolean] =
    Future {
      val stack = ctx.contextManager.getStack(request.contextId)
      val isAccepted = request.stackItem match {
        case _: Api.StackItem.ExplicitCall => stack.isEmpty
        case _: Api.StackItem.LocalCall    => stack.nonEmpty
      }
      if (isAccepted) {
        // only now: a refused push asks for no execution in place of an
        // aborted one, and what waits for that one would never be answered
        ctx.jobControlPlane.abortJobs(request.contextId, "push context", false)
        ctx.contextManager.push(request.contextId, request.stackItem)
        reply(Api.PushContextResponse(request.contextId))
      } else {
        reply(Api.InvalidStackItemError(request.contextId))
      }
      isAccepted
    }

  private def scheduleExecutionIfNeeded(pushed: Boolean)(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] = {
    if (pushed) {
      val stack      = ctx.contextManager.getStack(request.contextId)
      val executable = Executable(request.contextId, stack)
      for {
        _ <- Future(ctx.jobProcessor.run(EnsureCompiledJob(executable.stack)))
        _ <-
          if (request.execute)
            ctx.jobProcessor.run(ExecuteJob.apply(executable, "push context"))
          else Future.successful(())
      } yield ()
    } else {
      Future.successful(())
    }
  }

}

package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.CallSampleParams
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.job.{EnsureCompiledJob, ExecuteJob}
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.RequestId

import scala.concurrent.{ExecutionContext, Future}

/** A command that replaces the selected calls of a context (function
  * frames) and, if a selection was added or changed, runs the context again.
  * The hosts of the changed selections are invalidated by that run, when it
  * starts (`ProgramExecutionSupport`), not here.
  *
  * @param maybeRequestId an option with request id
  * @param request a request for a service
  */
class SetCallSamplesCmd(
  maybeRequestId: Option[RequestId],
  request: Api.SetCallSamplesRequest
) extends AsynchronousCommand(maybeRequestId) {

  // the language server stamps the order the requests arrived in (Note
  // [Call Sample Requests Keep Their Arrival Order] in SetCallSamplesHandler);
  // otherwise commands are made in the order the requests reach the runtime.
  // They may run in another order, so the manager applies them by this one
  private val order =
    if (request.order > 0) request.order
    else SetCallSamplesCmd.nextOrder.incrementAndGet()

  /** @inheritdoc */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (!ctx.contextManager.contains(request.contextId)) {
      Future {
        reply(Api.ContextNotExistError(request.contextId))
      }
    } else {
      SetCallSamplesCmd.invalid(request) match {
        case Some(error) =>
          // the whole request is refused; the selections stay as they were
          Future(reply(error))
        case None =>
          setSamples() flatMap (scheduleExecutionIfNeeded(_))
      }
    }

  private def setSamples()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Boolean] =
    Future {
      ctx.locking.withReadContextLock(
        ctx.locking.getOrCreateContextLock(request.contextId),
        this.getClass,
        () => {
          val params = CallSampleParams(
            request.revision,
            request.selections.map(s => s.expressionId -> s.call).toMap
          )
          ctx.contextManager.setCallSamples(
            request.contextId,
            params,
            order
          ) match {
            case None =>
              // the context was destroyed since it was looked up
              reply(Api.ContextNotExistError(request.contextId))
              false
            case Some(changed) =>
              val runs =
                changed && ctx.contextManager
                  .getStack(request.contextId)
                  .nonEmpty
              if (runs) {
                ctx.jobControlPlane.abortJobs(
                  request.contextId,
                  "set call samples",
                  false
                )
              }
              reply(Api.SetCallSamplesResponse(request.contextId))
              runs
          }
        }
      )
    }

  private def scheduleExecutionIfNeeded(runs: Boolean)(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (runs) {
      val stack = ctx.contextManager.getStack(request.contextId)
      for {
        _ <- ctx.jobProcessor.run(EnsureCompiledJob(stack))
        _ <- ctx.jobProcessor.run(
          new ExecuteJob(
            request.contextId,
            stack.toList,
            None,
            "set call samples"
          )
        )
      } yield ()
    } else {
      Future.successful(())
    }
}

object SetCallSamplesCmd {

  private val nextOrder = new java.util.concurrent.atomic.AtomicLong()

  /** The error that refuses a request, if it is invalid: a call below 1, or a
    * lambda selected twice.
    *
    * @param request the request
    * @return the error, if any
    */
  def invalid(
    request: Api.SetCallSamplesRequest
  ): Option[Api.InvalidCallSampleError] = {
    val belowOne = request.selections.find(_.call < 1).map { s =>
      Api.InvalidCallSampleError(
        request.contextId,
        s.expressionId,
        s"call ${s.call} is below 1"
      )
    }
    lazy val twice = request.selections
      .groupBy(_.expressionId)
      .collectFirst {
        case (id, selections) if selections.size > 1 =>
          Api.InvalidCallSampleError(
            request.contextId,
            id,
            "the lambda is selected more than once"
          )
      }
    belowOne.orElse(twice)
  }
}

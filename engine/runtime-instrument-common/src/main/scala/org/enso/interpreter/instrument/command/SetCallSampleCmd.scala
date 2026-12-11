package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.CacheInvalidation
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.job.{
  EnsureCompiledJob,
  ExecuteJob,
  ProgramExecutionSupport
}
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.RequestId

import scala.concurrent.{ExecutionContext, Future}

/** A command that selects which call of a lambda is sampled (or clears the
  * selection) and runs the context again from the expression holding the
  * lambda.
  *
  * @param maybeRequestId an option with request id
  * @param request a request for a service
  */
class SetCallSampleCmd(
  maybeRequestId: Option[RequestId],
  request: Api.SetCallSampleRequest
) extends AsynchronousCommand(maybeRequestId) {

  /** @inheritdoc */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (!ctx.contextManager.contains(request.contextId)) {
      Future {
        reply(Api.ContextNotExistError(request.contextId))
      }
    } else if (request.call.exists(_ < 1)) {
      // calls are numbered from 1; the selection is left as it was
      Future {
        reply(
          Api.InvalidCallSampleError(request.contextId, request.call.get)
        )
      }
    } else {
      setSample() flatMap (scheduleExecutionIfNeeded(_))
    }

  private def setSample()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Boolean] =
    Future {
      ctx.locking.withReadContextLock(
        ctx.locking.getOrCreateContextLock(request.contextId),
        this.getClass,
        () => {
          val stored = ctx.contextManager.setCallSample(
            request.contextId,
            request.expressionId,
            request.call
          )
          if (!stored) {
            // the context was destroyed since it was looked up
            reply(Api.ContextNotExistError(request.contextId))
            false
          } else {
            ctx.jobControlPlane.abortJobs(
              request.contextId,
              "set call sample",
              false
            )
            val stack = ctx.contextManager.getStack(request.contextId)
            if (stack.nonEmpty) {
              ctx.state.executionHooks.add(
                SetCallSampleCmd.InvalidateHost(
                  request.contextId,
                  request.expressionId
                )
              )
            }
            reply(Api.SetCallSampleResponse(request.contextId))
            stack.nonEmpty
          }
        }
      )
    }

  private def scheduleExecutionIfNeeded(isStackNonEmpty: Boolean)(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (isStackNonEmpty) {
      val stack = ctx.contextManager.getStack(request.contextId)
      for {
        _ <- ctx.jobProcessor.run(EnsureCompiledJob(stack))
        _ <- ctx.jobProcessor.run(
          new ExecuteJob(
            request.contextId,
            stack.toList,
            None,
            "set call sample"
          )
        )
      } yield ()
    } else {
      Future.successful(())
    }
}

object SetCallSampleCmd {

  /** Invalidates the cached values of the expressions that depend on the
    * lambda, so that the expression holding it runs again.
    */
  sealed private case class InvalidateHost(
    contextId: Api.ContextId,
    lambdaId: Api.ExpressionId
  )(implicit ctx: RuntimeContext)
      extends Runnable {

    override def run(): Unit = {
      val stack = ctx.contextManager.getStack(contextId)
      val invalidationCommands: Seq[CacheInvalidation] =
        ctx.locking.withWriteCompilationLock(
          classOf[SetCallSampleCmd],
          () => {
            val commands = RecomputeContextCmd.invalidateDependent(lambdaId)
            CacheInvalidation.runAll(stack, commands)
            // Note [The Sampled Call's Values Are Kept] in ExecutionCallbacks:
            // they are the previous call's; no pending update is sent for them
            CacheInvalidation.runAll(
              stack,
              Seq(
                CacheInvalidation(
                  CacheInvalidation.StackSelector.Top,
                  CacheInvalidation.Command.InvalidateKeys(
                    ProgramExecutionSupport.sampledBodyIds(lambdaId),
                    "a new call is sampled"
                  )
                )
              )
            )
            commands
          }
        )
      RecomputeContextCmd.sendPendingUpdates(
        stack,
        contextId,
        invalidationCommands
      )
    }
  }
}

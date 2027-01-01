package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.execution.model.PendingEdit
import org.enso.interpreter.instrument.job.{EnsureCompiledJob, ExecuteJob}
import org.enso.polyglot.runtime.Runtime.Api

import scala.concurrent.{ExecutionContext, Future}

/** A command that performs expression update.
  *
  * @param request a request for the update
  */
class SetExpressionValueCmd(request: Api.SetExpressionValueNotification)
    extends AsynchronousCommand(None) {

  /** Executes a request.
    *
    * @param ctx contains suppliers of services to perform a request
    */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] = {
    ctx.locking.withFileLock(
      request.path,
      this.getClass,
      () =>
        ctx.locking.withPendingEditsLock(
          this.getClass,
          () => {
            val pendingApplyEdits =
              request.edits.map(
                PendingEdit.SetExpressionValue(
                  _,
                  request.expressionId,
                  request.expressionValue
                )
              )
            ctx.state.pendingEdits.enqueue(request.path, pendingApplyEdits)
            ctx.contextManager.resumeAll(interruptsBefore)
            ctx.jobControlPlane.abortAllJobs(
              "set expression value for expression " + request.expressionId
            )
            // the run must not overtake the compilation: it would show the old
            // value (Note [Every Attach Ends In An Outcome Or A Run] in
            // CallSamplesOfRun)
            ctx.jobProcessor
              .run(new EnsureCompiledJob(Seq(request.path)))
              .foreach(_ => executeJobs.foreach(ctx.jobProcessor.run))
            Future.successful(())
          }
        )
    )
  }

  private def executeJobs(implicit
    ctx: RuntimeContext
  ): Iterable[ExecuteJob] = {
    ctx.contextManager.getAllContexts
      .collect {
        case (contextId, stack) if stack.nonEmpty =>
          ExecuteJob.apply(contextId, stack.toList, "set expression cmd")
      }
  }

}

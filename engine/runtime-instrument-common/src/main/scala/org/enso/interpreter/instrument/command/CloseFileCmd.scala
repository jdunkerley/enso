package org.enso.interpreter.instrument.command

import org.enso.compiler.core.ProgramText
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api

import scala.concurrent.ExecutionContext
import scala.jdk.OptionConverters.RichOptional

/** A command that closes a file.
  *
  * @param request a request for a service
  */
class CloseFileCmd(request: Api.CloseFileNotification)
    extends SynchronousCommand(None) {

  override def executeSynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Unit = {
    ctx.locking.withReadCompilationLock(
      this.getClass,
      () =>
        ctx.locking.withFileLock(
          request.path,
          this.getClass,
          () =>
            ctx.locking.withPendingEditsLock(
              this.getClass,
              () => {
                ctx.state.pendingEdits.dequeue(request.path)
                // the text goes back to that of the file; Note [A Comment Runs
                // Nothing] in EditFileCmd
                ctx.executionService.getContext
                  .getModuleForFile(request.path)
                  .toScala
                  .flatMap(module => Option(module.getLiteralSource))
                  .foreach { before =>
                    ctx.state.programs.changedWithoutRun(
                      request.path,
                      new ProgramText(before.toString)
                    )
                  }
                ctx.state.programs.close(request.path)
                ctx.executionService.resetModuleSources(request.path)
              }
            )
        )
    )
  }

}

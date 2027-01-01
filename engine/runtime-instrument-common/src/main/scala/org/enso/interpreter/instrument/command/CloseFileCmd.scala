package org.enso.interpreter.instrument.command

import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api

import scala.concurrent.ExecutionContext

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
    ctx.locking.withReadCompilationLockAheadOfWaiting(
      this.getClass,
      () =>
        ctx.locking.withFileLock(
          request.path,
          this.getClass,
          () =>
            ctx.locking.withPendingEditsLock(
              this.getClass,
              () => {
                // the text goes back to that of the file
                ReplacedText.dropEdits(request.path)
                ctx.state.programs.close(request.path)
                ctx.executionService.resetModuleSources(request.path)
              }
            )
        )
    )
  }

}

package org.enso.interpreter.instrument.delays

import org.enso.interpreter.instrument.command.EditFileCmd
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.job.EnsureCompiledJob
import org.enso.polyglot.runtime.Runtime.Api

import scala.concurrent.ExecutionContext

class SlowEditFileCmd(request: Api.EditFileNotification, delay: Boolean)
    extends EditFileCmd(request) {

  override def executeSynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Unit = {
    if (delay) {
      try {
        Thread.sleep(2000)
      } catch {
        case _: InterruptedException =>
      }
    }
    super.executeSynchronously(ctx, ec)
  }

  override protected def compileJob(
    whenCompiled: () => Unit
  ): EnsureCompiledJob =
    new SlowEnsureCompiledJob(Seq(request.path), whenCompiled)
}

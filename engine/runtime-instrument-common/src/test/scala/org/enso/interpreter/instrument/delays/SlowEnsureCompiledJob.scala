package org.enso.interpreter.instrument.delays

import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.job.EnsureCompiledJob
import org.enso.interpreter.instrument.job.EnsureCompiledJob.CompilationStatus

import java.io.File

class SlowEnsureCompiledJob(
  files: Iterable[File],
  whenCompiled: () => Unit
) extends EnsureCompiledJob(files, whenCompiled = whenCompiled) {

  override def runImpl(implicit ctx: RuntimeContext): CompilationStatus = {
    Thread.sleep(1000)
    super.runImpl(ctx)
  }

}

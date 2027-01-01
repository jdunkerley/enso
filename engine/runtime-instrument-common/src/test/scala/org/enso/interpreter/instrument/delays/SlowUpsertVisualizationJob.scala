package org.enso.interpreter.instrument.delays

import org.enso.interpreter.instrument.execution.{Executable, RuntimeContext}
import org.enso.interpreter.instrument.job.UpsertVisualizationJob
import org.enso.polyglot.runtime.Runtime.Api

import scala.annotation.unused

class SlowUpsertVisualizationJob(
  @unused requestId: Option[Api.RequestId],
  visualizationId: Api.VisualizationId,
  expressionId: Api.ExpressionId,
  config: Api.VisualizationConfiguration,
  order: Long,
  delay: Boolean
) extends UpsertVisualizationJob(
      requestId,
      visualizationId,
      expressionId,
      config,
      order
    ) {

  override def runImpl(implicit ctx: RuntimeContext): Option[Executable] = {
    if (delay) {
      Thread.sleep(1000)
    }

    super.runImpl(ctx)
  }
}

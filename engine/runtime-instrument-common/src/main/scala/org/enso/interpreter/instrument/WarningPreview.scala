package org.enso.interpreter.instrument

import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.job.VisualizationResult

import java.nio.charset.StandardCharsets

object WarningPreview {

  private[this] val METHOD = ".to_display_text"

  /** Execute preview of the provided warning value.
    *
    * @param value the warning value
    * @param ctx the runtime context
    * @return the string representation of the warning
    */
  def execute(
    value: AnyRef
  )(implicit ctx: RuntimeContext): String = {
    val textExtensions =
      ctx.executionService.getContext.getBuiltins.textExtensions.getDefinitionScope.getModule
    val method =
      ctx.executionService
        .evaluateExpression(textExtensions, METHOD, "warning preview")
        .await()
    val preview = ctx.executionService.callFunction(method, value).await()
    new String(
      VisualizationResult.visualizationResultToBytes(preview),
      StandardCharsets.UTF_8
    )
  }

}

package org.enso.interpreter.instrument.job

import org.enso.compiler.suggestions.{
  ExportsBuilder,
  ModuleExportsDiff,
  SuggestionBuilder,
  SuggestionDiff
}
import org.enso.interpreter.instrument.execution.ModuleIndexing.Changes
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.runtime.Module
import org.enso.polyglot.ModuleExports
import org.enso.polyglot.data.Tree
import org.enso.polyglot.runtime.Runtime.Api
import org.slf4j.LoggerFactory

import scala.jdk.OptionConverters.RichOptional

/** Tells the client how the suggestions of a module have changed since it was
  * last told. See Note [An Analysis Goes From What Was Sent To What Is There]
  * in `ModuleIndexing`.
  */
final class AnalyzeModuleJob(module: Module)
    extends BackgroundJob[Unit](AnalyzeModuleJob.Priority) {

  /** @inheritdoc */
  override def runImpl(implicit ctx: RuntimeContext): Unit =
    AnalyzeModuleJob.analyzeModule(module)

  override def toString: String =
    s"${getClass.getSimpleName}(${module.getName}, ...)"
}

object AnalyzeModuleJob {
  private def logger: org.slf4j.Logger =
    LoggerFactory.getLogger(getClass)

  def apply(module: Module): AnalyzeModuleJob = new AnalyzeModuleJob(module)

  private val Priority = 10

  private val exportsBuilder = new ExportsBuilder

  @scala.annotation.tailrec
  private def analyzeModule(module: Module)(implicit
    ctx: RuntimeContext
  ): Unit =
    if (ctx.executionService.getContext.isProjectSuggestionsEnabled) {
      ctx.state.suggestions.findChanges(module).toScala match {
        case None =>
          logger.trace("Nothing new in module {}", module.getName)
        case Some(changes) =>
          val update = analyze(module, changes)
          if (ctx.state.suggestions.markAsSent(module, changes)) {
            sendModuleUpdate(update)
          } else {
            logger.trace(
              "Another analysis of module {} came first. Starting again.",
              module.getName
            )
            analyzeModule(module)
          }
      }
    }

  private def analyze(module: Module, changes: Changes)(implicit
    ctx: RuntimeContext
  ): Api.SuggestionsDatabaseModuleUpdateNotification = {
    logger.trace("Analyzing module {}", module.getName)
    val moduleName = module.getName
    val compiler   = ctx.executionService.getContext.getCompiler
    val types      = Module.findTypeHierarchy(compiler.context)
    val compiled   = changes.compiled
    val newSuggestions = SuggestionBuilder(compiled.source, types, compiler)
      .build(moduleName, compiled.ir)
    val newExports = exportsBuilder.build(moduleName, compiled.ir)
    val (actions, prevSuggestions, prevExports) =
      Option(changes.sent) match {
        case None =>
          (
            Vector(Api.SuggestionsDatabaseAction.Clean(moduleName.toString)),
            Tree.empty,
            ModuleExports(moduleName.toString, Set())
          )
        case Some(sent) =>
          (
            Vector(),
            SuggestionBuilder(sent.source, types, compiler)
              .build(moduleName, sent.ir),
            exportsBuilder.build(moduleName, sent.ir)
          )
      }
    Api.SuggestionsDatabaseModuleUpdateNotification(
      module  = moduleName.toString,
      actions = actions,
      exports = ModuleExportsDiff.compute(prevExports, newExports),
      updates = SuggestionDiff.compute(prevSuggestions, newSuggestions)
    )
  }

  /** Send notification about module updates.
    *
    * @param payload the module update
    * @param ctx the runtime context
    */
  private def sendModuleUpdate(
    payload: Api.SuggestionsDatabaseModuleUpdateNotification
  )(implicit ctx: RuntimeContext): Unit =
    if (
      payload.actions.nonEmpty ||
      payload.exports.nonEmpty ||
      !payload.updates.isEmpty
    ) {
      ctx.endpoint.sendToClient(Api.Response(payload))
    }
}

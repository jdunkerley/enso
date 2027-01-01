package org.enso.interpreter.instrument.job

import org.slf4j.LoggerFactory
import org.enso.compiler.Implicits.AsMetadata
import org.enso.compiler.core.ir.Expression
import org.enso.compiler.core.ir.Function
import org.enso.compiler.core.ir.Name
import org.enso.compiler.core.ir.module.scope.{definition, Definition}
import org.enso.compiler.refactoring.IRUtils
import org.enso.compiler.pass.analyse.CachePreferenceAnalysis
import org.enso.compiler.pass.analyse.DependencyInfo
import org.enso.interpreter.instrument.execution.{Executable, RuntimeContext}
import org.enso.interpreter.instrument.job.UpsertVisualizationJob.{
  EvaluationFailed,
  EvaluationResult,
  ModuleNotFound,
  RequiresCompilation
}
import org.enso.interpreter.instrument.{
  CacheInvalidation,
  InstrumentFrame,
  OneshotExpression,
  RuntimeCache,
  UnevaluatedVisualization,
  Visualization
}
import org.enso.interpreter.runtime.Module
import org.enso.interpreter.runtime.control.ThreadInterruptedException
import org.enso.pkg.QualifiedName
import org.enso.polyglot.runtime.Runtime.Api

import java.util.UUID
import scala.annotation.unused
import scala.concurrent.ExecutionException
import scala.jdk.OptionConverters.RichOptional
import scala.util.Try

/** A job that upserts a visualization.
  *
  * @param requestId maybe a request id
  * @param visualizationId an identifier of visualization
  * @param expressionId an identifier of expression
  * @param config a visualization config
  * @param requestOrder the number of the attach or modify request, from
  *                     `VisualizationHolder.nextRequestOrder`
  */
class UpsertVisualizationJob(
  @unused requestId: Option[Api.RequestId],
  val visualizationId: Api.VisualizationId,
  val expressionId: Api.ExpressionId,
  config: Api.VisualizationConfiguration,
  val requestOrder: Long
) extends Job[Option[Executable]](
      List(config.executionContextId),
      false,
      false,
      true
    )
    with UniqueJob[Option[Executable]] {

  /** @inheritdoc */
  override def equalsTo(that: UniqueJob[_]): Boolean =
    that match {
      case that: UpsertVisualizationJob =>
        // each one-shot expression is answered, so none replaces another
        !this.isOneshot && !that.isOneshot &&
        this.expressionId == that.expressionId && this.visualizationId == that.visualizationId
      case _ => false
    }

  private def isOneshot: Boolean =
    config.expression match {
      case Api.VisualizationExpression.InFrame(_) => true
      case _                                      => false
    }

  /** @inheritdoc */
  override def runImpl(implicit ctx: RuntimeContext): Option[Executable] = {
    // InFrame expressions bypass the module-scope compile/evaluate path and
    // register a one-shot evaluation tied to the node's breakpoint frame.
    // The returned Executable causes the enclosing AttachVisualizationCmd to
    // run ExecuteJob, which evaluates it and forgets it (Note [Every One-Shot
    // Expression Is Answered] in VisualizationHolder).
    config.expression match {
      case Api.VisualizationExpression.InFrame(_) if isInSampledBody =>
        // Note [A Body Visualization Is Served From The Stored Sample]
        ctx.endpoint.sendToClient(
          Api.Response(
            Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(
                visualizationId,
                config.executionContextId,
                expressionId
              ),
              "An InFrame visualization is not available for an expression in a function frame.",
              None
            )
          )
        )
        return None
      case Api.VisualizationExpression.InFrame(expression) =>
        val oneshot = OneshotExpression(
          visualizationId,
          expressionId,
          config.executionContextId,
          expression,
          requestOrder,
          ctx.executionService.getContext.getThreadManager.newPart()
        )
        if (
          !ctx.contextManager.addOneshotExpression(
            config.executionContextId,
            oneshot
          )
        ) {
          // destroyed while the look-up above waited for the lock
          ctx.endpoint.sendToClient(
            oneshot.failed("The execution context was destroyed.")
          )
          return None
        }
        val stack = ctx.contextManager.getStack(config.executionContextId)
        return Some(Executable(config.executionContextId, stack))
      case _ => ()
    }

    // Try non-blocking lock acquisition first
    val contextLock =
      ctx.locking.getOrCreateContextLock(config.executionContextId)

    var result: Option[Executable] = None

    val contextAction: Runnable = () => {
      val compilationAction: Runnable = () => {
        UpsertVisualizationJob.logger.trace(
          "Acquired write compilation lock for visualization {}, executing visualization",
          visualizationId
        )
        val (_, maybeResult) =
          evaluateAndExecuteVisualization(hasWriteLock = true)
        result = maybeResult
      }

      // Try write compilation lock (non-blocking) to allow module loading/compilation
      if (
        !ctx.locking.tryWithWriteCompilationLock(
          classOf[UpsertVisualizationJob],
          compilationAction
        )
      ) {
        UpsertVisualizationJob.logger.trace(
          "Could not acquire write compilation lock for visualization {}, deferring evaluation",
          visualizationId
        )
        val lookedUp = underReadCompilationLock { () =>
          // a body expression's stored value needs no run: evaluate it now if
          // the visualization needs no compilation (Note [A Body
          // Visualization Is Served From The Stored Sample] in
          // CallSamplesOfRun)
          val servedNow = CallSamplesOfRun.sampledBody(
            config.executionContextId,
            expressionId
          ) match {
            case Some(
                  CallSamplesOfRun.StoredValue(_, _, _) |
                  CallSamplesOfRun.NoValue(_, _, _)
                ) =>
              val (needsCompilation, maybeResult) =
                evaluateAndExecuteVisualization(hasWriteLock = false)
              if (!needsCompilation) result = maybeResult
              !needsCompilation
            case _ => false
          }
          if (!servedNow) result = deferVisualizationEvaluation()
        }
        if (!lookedUp) result = deferVisualizationEvaluation()
      }
    }

    if (
      !ctx.locking.tryWithReadContextLock(
        contextLock,
        classOf[UpsertVisualizationJob],
        contextAction
      )
    ) {
      UpsertVisualizationJob.logger.trace(
        "Could not acquire context lock for visualization {}, deferring evaluation",
        visualizationId
      )
      result = deferVisualizationEvaluation()
    }

    result
  }

  /** Whether the expression is in the body of a selected lambda. */
  private def isInSampledBody(implicit ctx: RuntimeContext): Boolean = {
    var inBody = false
    val lookUp: Runnable = () =>
      inBody = CallSamplesOfRun
        .sampledBody(config.executionContextId, expressionId)
        .isDefined
    if (!underReadCompilationLock(lookUp)) lookUp.run()
    inBody
  }

  /** Runs an action that asks what a selected lambda's body has for the
    * expression, under the read compilation lock (Note [A Body Expression Is
    * Not Looked Up In A Half-Compiled Module] in CallSamplesOfRun).
    *
    * @param action the action
    * @return whether it ran: not when a compilation holds the lock for longer
    *         than the bounded wait, nor when the context selects no call, so
    *         that nothing is in a sampled body
    */
  private def underReadCompilationLock(
    action: Runnable
  )(implicit ctx: RuntimeContext): Boolean =
    ctx.contextManager
      .getCallSampleParams(config.executionContextId)
      .selections
      .nonEmpty && (
      // taken at once unless a compilation holds the module, also when one is
      // queued behind a run
      ctx.locking.tryWithReadCompilationLock(
        classOf[UpsertVisualizationJob],
        action
      ) || ctx.locking.tryWithReadCompilationLock(
        classOf[UpsertVisualizationJob],
        UpsertVisualizationJob.StoredValueLockWaitMillis,
        action
      )
    )

  /** Defers visualization evaluation by storing it as an UnevaluatedVisualization.
    * This is called when locks cannot be acquired without blocking.
    */
  private def deferVisualizationEvaluation()(implicit
    ctx: RuntimeContext
  ): Option[Executable] = {
    // Note [A Body Visualization Is Served From The Stored Sample]
    val sampledBody =
      CallSamplesOfRun.sampledBody(
        config.executionContextId,
        expressionId
      )
    // Find parent expression if this is a subexpression
    val optParentExpressionId =
      if (sampledBody.isDefined) None
      else UpsertVisualizationJob.findParentExpressionId(expressionId)

    optParentExpressionId.foreach { parentID =>
      UpsertVisualizationJob.logger.trace(
        "Found a parent expression for visualization ({}): {} for {}",
        visualizationId,
        parentID,
        expressionId
      )
      ctx.contextManager.setExpressionFlyby(
        config.executionContextId,
        parentID
      )
    }

    val unevaluated = UnevaluatedVisualization(
      id                 = visualizationId,
      expressionId       = expressionId,
      parentExpressionId = optParentExpressionId,
      contextId          = config.executionContextId,
      config             = config
    )

    val holder =
      ctx.contextManager.getVisualizationHolder(config.executionContextId)
    if (!holder.upsertUnevaluatedInRequestOrder(unevaluated, requestOrder)) {
      UpsertVisualizationJob.logger.debug(
        "Not deferring visualization {}: a later request changed it.",
        visualizationId
      )
      return None
    }

    // Mark as needing sync so it will be processed
    val stack = ctx.contextManager.getStack(config.executionContextId)
    UpsertVisualizationJob.requireVisualizationSynchronization(
      stack,
      visualizationId
    )

    UpsertVisualizationJob.logger.trace(
      "Deferred visualization {} for expression {}",
      visualizationId,
      expressionId
    )

    // looked up again now that it is registered: a run that stored the value
    // in between did not see it (Note [A Body Visualization Is Served From
    // The Stored Sample])
    sampledBody.flatMap(_ =>
      CallSamplesOfRun
        .sampledBody(config.executionContextId, expressionId)
    ) match {
      case Some(CallSamplesOfRun.WaitsForSample) =>
        // the run that answers the selection evaluates it
        None
      case Some(CallSamplesOfRun.NoValue(message, lambdaId, sample)) =>
        // the visualization's own set-up failing is answered first, as on an
        // ordinary node; the set-up is evaluated only under the read
        // compilation lock, and when a compilation holds the module the
        // answering run tells the visualization
        var setUp: Option[
          Either[UpsertVisualizationJob.EvaluationFailure, EvaluationResult]
        ] = None
        ctx.locking.tryWithReadCompilationLock(
          classOf[UpsertVisualizationJob],
          () =>
            setUp = Some(
              UpsertVisualizationJob.evaluateVisualizationExpression(
                config.visualizationModule,
                config.expression,
                false
              )
            )
        )
        setUp match {
          case None =>
            // a compilation holds the module, and has for long: a run tells
            // the pending visualization (Note [Every Attach Ends In An
            // Outcome Or A Run] in CallSamplesOfRun)
            return Some(Executable(config.executionContextId, stack))
          case Some(Left(ModuleNotFound(moduleName))) =>
            ctx.endpoint.sendToClient(
              Api.Response(Api.ModuleNotFound(moduleName))
            )
          case Some(Left(EvaluationFailed(failure, result))) =>
            replyWithExpressionFailedError(
              config.executionContextId,
              visualizationId,
              expressionId,
              failure,
              result
            )
          case Some(Left(RequiresCompilation)) | Some(Right(_)) =>
            // set up, or its set-up cannot be evaluated without the write
            // compilation lock: the expression has no value either way, so it
            // is told so; a set-up error that needs compilation to show is
            // not reported on this attempt (a known limit, #989)
            CallSamplesOfRun.failNoValue(
              config.executionContextId,
              visualizationId,
              expressionId,
              message,
              CallSamplesOfRun.guardedDelivery(
                config.executionContextId,
                lambdaId,
                sample
              )(visualizationId, expressionId, unevaluated)
            )
        }
        None
      case _ if stack.nonEmpty && isRunOfAnEditComing =>
        None
      case _ =>
        // Reschedule the program execution
        Some(Executable(config.executionContextId, stack))
    }
  }

  /** Whether an edit that is still to be compiled brings a run (Note [An
    * Attach Counts On The Run Of A Pending Edit] in CallSamplesOfRun). Only to
    * be asked once the visualization is registered.
    */
  private def isRunOfAnEditComing(implicit ctx: RuntimeContext): Boolean =
    ctx.locking.withPendingEditsLock(
      classOf[UpsertVisualizationJob],
      () => {
        val pending = ctx.state.pendingEdits
        pending.files.exists { file =>
          pending
            .peek(file)
            .exists(edit => edit.execute && edit.changesProgram) &&
          // no compilation takes the edits of any other file
          ctx.executionService.getContext.getModuleForFile(file).isPresent
        }
      }
    )

  /** Attempts to evaluate the visualization expression associated with this job.
    *
    * @param value computed value to be visualized
    * @param runtimeCache an instance of runtime cache associated with this frame
    * @param stack current stackframe
    * @param hasWriteLock true if necessary module loading/compilation can be performed, if needed. False otherwise
    * @param ctx an instance of current `RuntimeContext`
    * @return true if failed due to required compilation and lack of required lock, false if successful
    */
  private def evaluateAndExecuteVisualization(
    hasWriteLock: Boolean
  )(implicit ctx: RuntimeContext): (Boolean, Option[Executable]) = {
    UpsertVisualizationJob.logger.trace(
      "Evaluating visualization {} for expression {} in observer",
      visualizationId,
      expressionId
    )
    val maybeCallable = UpsertVisualizationJob.evaluateVisualizationExpression(
      config.visualizationModule,
      config.expression,
      hasWriteLock
    )

    maybeCallable match {
      case Left(ModuleNotFound(moduleName)) =>
        UpsertVisualizationJob.logger.trace(
          "Evaluation of visualization {} in observer for expression {} failed. Module not found",
          visualizationId,
          expressionId
        )
        ctx.endpoint.sendToClient(
          Api.Response(Api.ModuleNotFound(moduleName))
        )
        (false, None)
      case Left(EvaluationFailed(message, result)) =>
        UpsertVisualizationJob.logger.trace(
          "Evaluation of visualization {} in observer for expression {} failed.",
          visualizationId,
          expressionId
        )
        replyWithExpressionFailedError(
          config.executionContextId,
          visualizationId,
          expressionId,
          message,
          result
        )
        (false, None)
      case Left(RequiresCompilation) =>
        // todo reply with expr failed
        (!hasWriteLock, None)
      case Right(evaluatedExpression) =>
        (false, executeVisualization(evaluatedExpression))
    }
  }

  private def executeVisualization(
    evaluatedVisualization: EvaluationResult
  )(implicit ctx: RuntimeContext): Option[Executable] = {
    val EvaluationResult(module, callable, arguments) = evaluatedVisualization
    UpsertVisualizationJob.logger.trace(
      "Executing visualization {} for expression {}",
      visualizationId,
      expressionId
    )

    // Note [A Body Visualization Is Served From The Stored Sample]
    val sampledBody =
      CallSamplesOfRun.sampledBody(
        config.executionContextId,
        expressionId
      )
    // Find parent expression if this is a subexpression
    val optParentExpressionId =
      if (sampledBody.isDefined) None
      else UpsertVisualizationJob.findParentExpressionId(expressionId)

    optParentExpressionId.foreach { parentID =>
      UpsertVisualizationJob.logger.trace(
        "Found a parent expression for visualization ({}): {} for {}",
        visualizationId,
        parentID,
        expressionId
      )
      ctx.contextManager.setExpressionFlyby(
        config.executionContextId,
        parentID
      )
    }

    if (optParentExpressionId.isEmpty) {
      UpsertVisualizationJob.logger.trace(
        "No parent for visualization expression {}",
        expressionId
      )
    }

    val maybeVisualization =
      UpsertVisualizationJob.upsertRequestedVisualization(
        visualizationId,
        expressionId,
        optParentExpressionId,
        module,
        config,
        callable,
        arguments,
        requestOrder
      )
    val visualization = maybeVisualization match {
      case Some(visualization) => visualization
      case None =>
        UpsertVisualizationJob.logger.debug(
          "Not upserting visualization {}: a later request changed it.",
          visualizationId
        )
        return None
    }
    val stack =
      ctx.contextManager.getStack(config.executionContextId)
    val runtimeCache = stack.headOption
      .flatMap(frame => Option(frame.cache))
    UpsertVisualizationJob.requireVisualizationSynchronization(
      stack,
      visualizationId
    )
    // looked up again now that it is registered: a run that stored the value
    // in between did not see it (Note [A Body Visualization Is Served From
    // The Stored Sample])
    // the delivery of a value from a stored entry is guarded like a
    // published one (Note [A Body Visualization Shows The Stored Entry] in
    // CallSamplesOfRun)
    var deliver: (=> Unit) => Unit = send => send
    val cachedValue = sampledBody.flatMap(_ =>
      CallSamplesOfRun
        .sampledBody(config.executionContextId, expressionId)
    ) match {
      case Some(CallSamplesOfRun.StoredValue(value, lambdaId, sample)) =>
        deliver = CallSamplesOfRun.guardedDelivery(
          config.executionContextId,
          lambdaId,
          sample
        )(visualizationId, expressionId, visualization)
        Some(value)
      case Some(CallSamplesOfRun.WaitsForSample) =>
        // the run that answers the selection evaluates it
        return None
      case Some(CallSamplesOfRun.Stale) =>
        // a run answers the selection again and evaluates it
        None
      case Some(CallSamplesOfRun.NoValue(message, lambdaId, sample)) =>
        CallSamplesOfRun.failNoValue(
          config.executionContextId,
          visualizationId,
          expressionId,
          message,
          CallSamplesOfRun.guardedDelivery(
            config.executionContextId,
            lambdaId,
            sample
          )(visualizationId, expressionId, visualization)
        )
        return None
      case None =>
        runtimeCache
          .flatMap(c => Option(c.runQuery(null, _.get(expressionId))))
    }
    cachedValue match {
      case Some(value) =>
        ProgramExecutionSupport.executeAndSendVisualizationUpdate(
          config.executionContextId,
          runtimeCache.getOrElse(RuntimeCache.create.cache),
          stack.headOption.get.syncState,
          visualization,
          expressionId,
          value,
          deliver
        )
        None
      case None =>
        UpsertVisualizationJob.logger.trace(
          "Cached value for expresion {}: missing",
          expressionId
        )
        Some(Executable(config.executionContextId, stack))
    }
  }

  private def replyWithExpressionFailedError(
    contextId: Api.ContextId,
    visualizationId: Api.VisualizationId,
    expressionId: Api.ExpressionId,
    message: String,
    executionResult: Option[Api.ExecutionResult.Diagnostic]
  )(implicit ctx: RuntimeContext): Unit = {
    UpsertVisualizationJob.logger.error(
      "Visualization for expression {} failed: {} (evaluation result: {})",
      expressionId,
      message,
      executionResult
    )
    ctx.endpoint.sendToClient(
      Api.Response(
        Api.VisualizationExpressionFailed(
          Api.VisualizationContext(visualizationId, contextId, expressionId),
          message,
          executionResult
        )
      )
    )
  }

  override def toString: String = {
    s"UpsertVisualizationJob(visualizationId=$visualizationId, expressionId=$expressionId)"
  }

}

object UpsertVisualizationJob {
  private lazy val logger =
    LoggerFactory.getLogger(classOf[UpsertVisualizationJob])

  /** Invalidate caches for a particular expression id. */
  sealed private case class InvalidateCaches(
    expressionId: Api.ExpressionId
  )(implicit ctx: RuntimeContext)
      extends Runnable {

    override def run(): Unit = {
      ctx.locking.withWriteCompilationLock(
        classOf[UpsertVisualizationJob],
        () => invalidateCaches(expressionId)
      )
    }
  }

  /** The number of times to retry the expression evaluation. */
  private val MaxEvaluationRetryCount: Int = 5

  /** Base trait for evaluation failures.
    */
  /** How long an attach in a context with selected calls waits for the read
    * compilation lock before it defers like any other.
    */
  val StoredValueLockWaitMillis: Long = 2000

  sealed trait EvaluationFailure

  /** Signals that a module cannot be found.
    *
    * @param moduleName the module name
    */
  case class ModuleNotFound(moduleName: String) extends EvaluationFailure

  /** Signals that in order to evaluate a visualization expression,
    * involved modules need to be loaded/compiled first and necessary write compilation lock was missing
    */
  case object RequiresCompilation extends EvaluationFailure

  /** Signals that an evaluation of an expression failed.
    *
    * @param message the textual reason of a failure
    * @param failure the error description
    */
  case class EvaluationFailed(
    message: String,
    failure: Option[Api.ExecutionResult.Diagnostic]
  ) extends EvaluationFailure

  /** The result of evaluating the method pointer and positional argument
    * expressions.
    *
    * @param module the resolved module
    * @param callback the Enso function
    * @param arguments the list of arguments that will be passed to the callback
    */
  case class EvaluationResult(
    module: Module,
    callback: AnyRef,
    arguments: Vector[AnyRef]
  )

  /** Upsert the provided visualization.
    *
    * @param visualization the visualization to update
    * @param ctx the runtime context
    */
  def upsertVisualization(
    visualization: Visualization
  )(implicit ctx: RuntimeContext): Unit = {
    val visualizationConfig = visualization.config
    val expressionId        = visualization.expressionId
    val visualizationId     = visualization.id
    val maybeCallable =
      evaluateVisualizationExpression(
        visualizationConfig.visualizationModule,
        visualizationConfig.expression,
        hasWriteCompilationLock = true
      )

    maybeCallable.foreach { result =>
      updateAttachedVisualization(
        visualizationId,
        expressionId,
        visualization.parentExpressionId,
        result.module,
        visualizationConfig,
        result.callback,
        result.arguments
      )
      val stack =
        ctx.contextManager.getStack(visualizationConfig.executionContextId)
      requireVisualizationSynchronization(stack, visualizationId)
    }
  }

  /** Find module by name.
    *
    * @param moduleName the module name
    * @param hasWriteCompilationLock true if write compilation lock has been acquired, false otherwise
    * @return either the requested module or an error
    */
  private def findModule(
    moduleName: String,
    hasWriteCompilationLock: Boolean
  )(implicit ctx: RuntimeContext): Either[EvaluationFailure, Module] = {
    val context = ctx.executionService.getContext
    if (!context.moduleIsLoaded(moduleName)) {
      if (hasWriteCompilationLock) {
        context.ensureModuleIsLoaded(moduleName)
      } else {
        return Left(RequiresCompilation)
      }
    }
    val maybeModule = context.findModule(moduleName)
    if (maybeModule.isPresent) {
      val module = maybeModule.get()
      if (module.needsCompilation()) {
        if (hasWriteCompilationLock) {
          module.compileScope(context)
          Right(module)
        } else {
          Left(RequiresCompilation)
        }
      } else {
        Right(maybeModule.get())
      }
    } else Left(ModuleNotFound(moduleName))
  }

  /** Evaluate the visualization arguments in a given module.
    *
    * @param module the module where to evaluate arguments for the expression
    * @param argumentExpressions the list of argument expression to the visualization function
    * @param ctx the runtime context
    * @return either the evaluation result or an evaluation failure
    */
  private def evaluateArgumentExpressions(
    module: Module,
    argumentExpressions: Vector[String],
    retryCount: Int = 0
  )(implicit
    ctx: RuntimeContext
  ): Either[EvaluationFailure, Vector[AnyRef]] = {
    val z: Either[EvaluationFailure, Vector[AnyRef]] = Right(Vector())
    argumentExpressions.foldLeft(z) { (result, expr) =>
      for {
        acc <- result
        res <- evaluateArgumentExpression(module, expr, retryCount)
      } yield acc :+ res
    }
  }

  /** Evaluate the visualization argument in a given module.
    *
    * @param module the module where to evaluate arguments for the expression
    * @param argumentExpression the argument expression to the visualization function
    * @param ctx the runtime context
    * @return either the evaluation result or an evaluation failure
    */
  private def evaluateArgumentExpression(
    module: Module,
    argumentExpression: String,
    retryCount: Int
  )(implicit
    ctx: RuntimeContext
  ): Either[EvaluationFailure, AnyRef] = {
    Try {
      val pending =
        ctx.executionService.evaluateExpression(
          module,
          argumentExpression,
          "evaluate args"
        )
      // Note [An Aborted Job Compiles Nothing] in ExecutionService
      pending.await()
    }.toEither.left.flatMap {
      case _: ThreadInterruptedException
          if retryCount < MaxEvaluationRetryCount =>
        evaluateArgumentExpression(
          module,
          argumentExpression,
          retryCount + 1
        )

      case error: ThreadInterruptedException =>
        UpsertVisualizationJob.logger.error(
          "Evaluation of visualization argument [{}] in module [{}] was interrupted [{}] times.",
          argumentExpression,
          module.getName.toString,
          retryCount: Integer,
          error
        )
        Left(
          EvaluationFailed(
            s"Evaluation of visualization argument was interrupted [$retryCount] times.",
            ProgramExecutionSupport.getDiagnosticOutcome(error)
          )
        )

      case error =>
        UpsertVisualizationJob.logger.error(
          "Evaluation of visualization argument [{}] failed in module [{}] with [{}]: {}",
          argumentExpression,
          module.getName.toString,
          error.getClass.getSimpleName,
          error.getMessage,
          error
        )
        Left(
          EvaluationFailed(
            Option(error.getMessage).getOrElse(error.getClass.getSimpleName),
            ProgramExecutionSupport.getDiagnosticOutcome(error)
          )
        )

    }
  }

  /** Evaluate the visualization expression in a given module.
    *
    * @param expression the visualization expression
    * @param expressionModule the module where to evaluate the expression
    * @param retryCount the number of attempted retries
    * @param ctx the runtime context
    * @return either the evaluation result or an evaluation failure
    */
  private def evaluateVisualizationFunction(
    expression: Api.VisualizationExpression,
    expressionModule: Module,
    retryCount: Int
  )(implicit
    ctx: RuntimeContext
  ): Either[EvaluationFailure, AnyRef] =
    Try[AnyRef] {
      // Note [An Aborted Job Compiles Nothing] in ExecutionService
      expression match {
        case Api.VisualizationExpression.Text(_, expression, _) =>
          ctx.executionService
            .evaluateExpression(
              expressionModule,
              expression,
              "evaluate visualization function"
            )
            .await()
        case Api.VisualizationExpression.ModuleMethod(
              Api.MethodPointer(_, definedOnType, name),
              _
            ) =>
          ctx.executionService
            .prepareFunctionCall(
              expressionModule,
              QualifiedName.fromString(definedOnType).item,
              name
            )
            .await()
        case _: Api.VisualizationExpression.InFrame =>
          // InFrame is handled via the oneshot short-circuit in `runImpl`
          // and never reaches the module-scope evaluation path.
          throw new IllegalStateException(
            "InFrame visualization expression reached module-scope evaluator"
          )
      }
    }.toEither.left.flatMap {
      case _: ThreadInterruptedException
          if retryCount < MaxEvaluationRetryCount =>
        evaluateVisualizationFunction(
          expression,
          expressionModule,
          retryCount + 1
        )

      case error: ThreadInterruptedException =>
        UpsertVisualizationJob.logger.error(
          "Evaluation of visualization [{}] in module [{}] was interrupted [{}] times.",
          expression,
          expressionModule,
          retryCount: Integer,
          error
        )
        Left(
          EvaluationFailed(
            s"Evaluation of visualization was interrupted [$retryCount] times.",
            ProgramExecutionSupport.getDiagnosticOutcome(error)
          )
        )
      case execError: ExecutionException if execError.getCause != null =>
        val error = execError.getCause
        UpsertVisualizationJob.logger.error(
          "Evaluation of visualization [{}] failed in module [{}] with [{}]: {}",
          expression,
          expressionModule,
          error.getClass,
          error.getMessage,
          error
        )
        Left(
          EvaluationFailed(
            Option(error.getMessage).getOrElse(error.getClass.getSimpleName),
            ProgramExecutionSupport.getDiagnosticOutcome(error)
          )
        )
      case error =>
        UpsertVisualizationJob.logger.error(
          "Evaluation of visualization [{}] failed in module [{}] with [{}]: {}",
          expression,
          expressionModule,
          error.getClass,
          error.getMessage,
          error
        )
        Left(
          EvaluationFailed(
            Option(error.getMessage).getOrElse(error.getClass.getSimpleName),
            ProgramExecutionSupport.getDiagnosticOutcome(error)
          )
        )
    }

  /** Evaluate the visualization expression in a given module.
    *
    * @param module the module where to evaluate arguments for the expression
    * @param expression the visualization expression
    * @param expressionModule the module where to evaluate the expression
    * @param retryCount the number of attempted retries
    * @param ctx the runtime context
    * @return either the evaluation result or an evaluation failure
    */
  private def evaluateModuleExpression(
    module: Module,
    expression: Api.VisualizationExpression,
    expressionModule: Module,
    retryCount: Int = 0
  )(implicit
    ctx: RuntimeContext
  ): Either[EvaluationFailure, EvaluationResult] = {
    for {
      callback <- evaluateVisualizationFunction(
        expression,
        expressionModule,
        retryCount
      )
      arguments <- evaluateArgumentExpressions(
        module,
        expression.positionalArgumentsExpressions
      )
    } yield EvaluationResult(module, callback, arguments)
  }

  /** Evaluate the visualization expression.
    *
    * @param module module to evaluate the expression arguments at
    * @param expression the visualization expression to evaluate
    * @param hasWriteCompilationLock true if write compilation lock has been acquired, false otherwise
    * @param ctx the runtime context
    * @return either the evaluation result or an evaluation error
    */
  private[job] def evaluateVisualizationExpression(
    module: String,
    expression: Api.VisualizationExpression,
    hasWriteCompilationLock: Boolean
  )(implicit
    ctx: RuntimeContext
  ): Either[EvaluationFailure, EvaluationResult] = {
    for {
      module           <- findModule(module, hasWriteCompilationLock)
      expressionModule <- findModule(expression.module, hasWriteCompilationLock)
      evaluationResult <- evaluateModuleExpression(
        module,
        expression,
        expressionModule
      )
    } yield evaluationResult
  }

  /** Update the visualization state.
    *
    * @param visualizationId the visualization identifier
    * @param expressionId the expression to which the visualization is applied
    * @param parentExpressionId optional parent expression id if this is a subexpression
    * @param module the module containing the visualization
    * @param visualizationConfig the visualization configuration
    * @param callback the visualization callback function
    * @param arguments the list of arugments that will be passed to the callback
    * @param ctx the runtime context
    * @return the re-evaluated visualization
    */
  def updateAttachedVisualization(
    visualizationId: Api.VisualizationId,
    expressionId: Api.ExpressionId,
    parentExpressionId: Option[Api.ExpressionId],
    module: Module,
    visualizationConfig: Api.VisualizationConfiguration,
    callback: AnyRef,
    arguments: Vector[AnyRef]
  )(implicit ctx: RuntimeContext): Visualization = {
    val visualization = createVisualization(
      visualizationId,
      expressionId,
      parentExpressionId,
      module,
      visualizationConfig,
      callback,
      arguments
    )
    ctx.contextManager.upsertVisualization(
      visualizationConfig.executionContextId,
      visualization
    )
    visualization
  }

  /** [[createVisualization]], for the evaluation of a deferred request,
    * which stores it itself (VisualizationHolder.promote).
    */
  def createVisualizationOf(
    visualizationId: Api.VisualizationId,
    expressionId: Api.ExpressionId,
    parentExpressionId: Option[Api.ExpressionId],
    module: Module,
    visualizationConfig: Api.VisualizationConfiguration,
    callback: AnyRef,
    arguments: Vector[AnyRef]
  ): Visualization =
    createVisualization(
      visualizationId,
      expressionId,
      parentExpressionId,
      module,
      visualizationConfig,
      callback,
      arguments
    )

  /** Creates the visualization state, without storing it.
    *
    * @param visualizationId the visualization identifier
    * @param expressionId the expression to which the visualization is applied
    * @param parentExpressionId optional parent expression id if this is a subexpression
    * @param module the module containing the visualization
    * @param visualizationConfig the visualization configuration
    * @param callback the visualization callback function
    * @param arguments the list of arugments that will be passed to the callback
    * @return the visualization
    */
  private def createVisualization(
    visualizationId: Api.VisualizationId,
    expressionId: Api.ExpressionId,
    parentExpressionId: Option[Api.ExpressionId],
    module: Module,
    visualizationConfig: Api.VisualizationConfiguration,
    callback: AnyRef,
    arguments: Vector[AnyRef]
  ): Visualization = {
    val visualizationExpressionId =
      findVisualizationExpressionId(module, visualizationConfig.expression)
    val visualization =
      Visualization(
        visualizationId,
        expressionId,
        parentExpressionId,
        RuntimeCache.create().cache(),
        module,
        visualizationConfig,
        visualizationExpressionId,
        callback,
        arguments
      )
    setCacheWeights(visualization)
    // Stop invalidating expressions, as visualizations for subexpressions
    // carry enough info to workaround cached values.
    //ctx.state.executionHooks.add(InvalidateCaches(expressionId))
    visualization
  }

  /** Stores the visualization an attach or modify request set up, unless a
    * later request has already changed it (Note [Visualization Requests Take
    * Effect In The Order They Arrived] in `VisualizationHolder`).
    *
    * @return the visualization, or `None` if it was not stored
    */
  private def upsertRequestedVisualization(
    visualizationId: Api.VisualizationId,
    expressionId: Api.ExpressionId,
    parentExpressionId: Option[Api.ExpressionId],
    module: Module,
    visualizationConfig: Api.VisualizationConfiguration,
    callback: AnyRef,
    arguments: Vector[AnyRef],
    requestOrder: Long
  )(implicit ctx: RuntimeContext): Option[Visualization] = {
    val visualization = createVisualization(
      visualizationId,
      expressionId,
      parentExpressionId,
      module,
      visualizationConfig,
      callback,
      arguments
    )
    val holder = ctx.contextManager.getVisualizationHolder(
      visualizationConfig.executionContextId
    )
    Option.when(holder.upsertInRequestOrder(visualization, requestOrder))(
      visualization
    )
  }

  /** Find the expressionId of visualization function.
    *
    * @param module the module environment
    * @param visualizationExpression the visualization expression
    * @return the expression id of required visualization function
    */
  private def findVisualizationExpressionId(
    module: Module,
    visualizationExpression: Api.VisualizationExpression
  ): Option[Api.ExpressionId] =
    visualizationExpression match {
      case Api.VisualizationExpression.ModuleMethod(methodPointer, _) =>
        module.getIr.bindings
          .collectFirst {
            case ExternalIdOfMethod(externalId, methodReference)
                if methodReference.methodName.name == methodPointer.name =>
              externalId
          }
      case _: Api.VisualizationExpression.Text    => None
      case _: Api.VisualizationExpression.InFrame => None
    }

  private object ExternalIdOfMethod {
    def unapply(d: Definition): Option[(UUID, Name.MethodReference)] = {
      d match {
        case method: definition.Method =>
          val methodReference        = method.methodReference
          val methodReferenceTypeOpt = methodReference.typePointer.map(_.name)

          Option
            .when(methodReferenceTypeOpt.isEmpty)(
              method.body match {
                case fun: Function => fun.body.getExternalId
                case _             => method.getExternalId
              }
            )
            .flatten
            .map((_, methodReference))
        case _ =>
          None
      }
    }
  }

  /** Update the caches. */
  private def invalidateCaches(
    expressionId: Api.ExpressionId
  )(implicit ctx: RuntimeContext): Unit = {
    val stacks = ctx.contextManager.getAllContexts.values
    /* The invalidation of the first cached dependent node is required for
     * attaching the visualizations to sub-expressions. Consider the example
     * ```
     * op = target.foo arg
     * ```
     * The result of expression `target.foo arg` is cached. If you attach the
     * visualization to say `target`, the sub-expression `target` won't be
     * executed because the whole expression is cached. And the visualization
     * won't be computed.
     * To workaround this issue, the logic below tries to identify if the
     * visualized expression is a sub-expression and invalidate the first parent
     * expression accordingly.
     */
    if (!stacks.exists(isExpressionCached(expressionId, _))) {
      invalidateFirstDependent(expressionId)
    }
  }

  /** Check if the expression is cached in the execution stack.
    *
    * @param expressionId the expression id to check
    * @param stack the execution stack
    * @return `true` if the expression exists in the frame cache
    */
  private def isExpressionCached(
    expressionId: Api.ExpressionId,
    stack: Iterable[InstrumentFrame]
  ): Boolean = {
    stack.headOption.exists { frame =>
      frame.cache.runQuery(null, _.get(expressionId) ne null)
    }
  }

  /** Set the cache weights for the provided visualization.
    *
    * @param visualization the visualization to update
    */
  private def setCacheWeights(visualization: Visualization): Unit = {
    visualization.module.getIr
      .getMetadata(
        CachePreferenceAnalysis,
        classOf[CachePreferenceAnalysis.Metadata]
      )
      .foreach { metadata =>
        CacheInvalidation.runVisualizations(
          Seq(visualization),
          CacheInvalidation.Command.SetMetadata(metadata)
        )
      }
  }

  /** Invalidate the first cached dependent node of the provided expression.
    *
    * @param expressionId the expression id
    */
  private def invalidateFirstDependent(
    expressionId: Api.ExpressionId
  )(implicit ctx: RuntimeContext): Unit = {
    ctx.executionService.getContext
      .findModuleByExpressionId(expressionId)
      .ifPresent { module =>
        Option(
          DependencyInfo
            .find(module.getIr)
        )
          .foreach { metadata =>
            val externalId = expressionId
            IRUtils
              .findByExternalId(module.getIr, externalId)
              .map { ir =>
                new DependencyInfo.Type.Static(ir.getId, ir.getExternalId)
              }
              .flatMap { expressionKey =>
                metadata.dependents.getExternal(expressionKey)
              }
              .foreach { dependents =>
                val stacks = ctx.contextManager.getAllContexts.values
                stacks.foreach { stack =>
                  stack.headOption.foreach { frame =>
                    dependents
                      .find { id =>
                        frame.cache.runQuery(null, _.get(id) ne null)
                      }
                      .foreach { firstDependent =>
                        CacheInvalidation.run(
                          stack,
                          CacheInvalidation(
                            CacheInvalidation.StackSelector.Top,
                            CacheInvalidation.Command
                              .InvalidateKeys(
                                Seq(firstDependent),
                                "first dependendent of " + expressionId + " in upsert"
                              )
                          )
                        )
                      }
                  }
                }
              }
          }
      }
  }

  /** Require to send the visualization update.
    *
    * @param stack the execution stack
    * @param visualizationId the visualization id associated with the expression
    */
  private def requireVisualizationSynchronization(
    stack: Iterable[InstrumentFrame],
    visualizationId: Api.VisualizationId
  ): Unit =
    stack.foreach(_.syncState.setVisualizationUnsync(visualizationId))

  /** Find the parent expression ID for a given expression.
    * This finds the parent assignment expression that contains the given
    * expressionId as a subexpression.
    *
    * @param expressionId the expression id to find the parent for
    * @param ctx the runtime context
    * @return the parent expression id if found, or None
    */
  private[job] def findParentExpressionId(
    expressionId: Api.ExpressionId
  )(implicit ctx: RuntimeContext): Option[UUID] = {
    val expressionModuleOpt =
      ctx.executionService.getContext.findModuleByExpressionId(expressionId)
    expressionModuleOpt
      .map(expressionModule =>
        findParentAssignment(expressionModule, expressionId)
      )
      .filter(_.isDefined)
      .map(_.get)
      .filter(parentId => parentId != expressionId)
      .toScala
  }

  /** Find parent assignment expression that contains the given expressionId as a subexpression.
    *
    * @param module the module containing the expression
    * @param expressionId the expression id to find the parent for
    * @return the parent expression id if found
    */
  private def findParentAssignment(
    module: Module,
    expressionId: Api.ExpressionId
  ): Option[UUID] = {
    val bindings            = module.getIr.bindings()
    var i                   = 0
    var found: Option[UUID] = None
    while (i < bindings.length && found.isEmpty) {
      bindings(i) match {
        case method: definition.Method =>
          method.body match {
            case fun: Function =>
              // Check all expressions in the function body
              fun.body.preorder().foreach { ir =>
                ir match {
                  case binding: Expression.Binding =>
                    val rhsID =
                      binding.expression.getExternalId
                        .getOrElse(binding.expression.getId)
                    // Check if the target expression is within this binding's RHS
                    val containsTarget =
                      binding.expression.preorder().exists { child =>
                        child.getExternalId.exists(_ == expressionId)
                      }
                    if (containsTarget && found.isEmpty) {
                      found = Some(rhsID)
                    }
                  case _ =>
                }
              }
            case _ =>
          }
        case _ =>
      }
      i = i + 1
    }
    found
  }

}

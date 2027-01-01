package org.enso.interpreter.instrument.job

import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.slf4j.LoggerFactory
import com.oracle.truffle.api.exception.AbstractTruffleException
import com.oracle.truffle.api.source.SourceSection
import org.enso.interpreter.instrument.{
  Endpoint,
  ExpressionExecutionState,
  InstrumentFrame,
  MethodCallsCache,
  RuntimeCache,
  TypeInfo,
  UnevaluatedVisualization,
  UpdatesSynchronizationState,
  Visualization,
  WarningPreview
}
import org.enso.interpreter.instrument.execution.{ErrorResolver, RuntimeContext}
import org.enso.interpreter.instrument.profiling.ExecutionTime
import org.enso.interpreter.runtime.library.dispatch.TypeOfNode
import org.enso.interpreter.runtime.`type`.{Types, TypesGen}
import org.enso.interpreter.runtime.data.atom.AtomConstructor
import org.enso.interpreter.runtime.callable.function.Function
import org.enso.interpreter.runtime.control.ThreadInterruptedException
import org.enso.interpreter.runtime.data.Type
import org.enso.interpreter.runtime.error.{DataflowError, PanicSentinel}
import org.enso.interpreter.service.ExecutionService.{
  ExpressionCall,
  ExpressionValue,
  FunctionPointer
}
import org.enso.interpreter.service.error.{
  MethodNotFoundException,
  ModuleNotFoundForExpressionIdException,
  ServiceException,
  TypeNotFoundException,
  VisualizationException
}
import org.enso.interpreter.runtime.warning.{
  Warning,
  WarningsLibrary,
  WithWarnings
}
import org.enso.polyglot.debugger.ExecutedVisualization
import org.enso.interpreter.service.{CallSampleRun, GuestTask}
import org.enso.polyglot.runtime.Runtime.Api

import java.io.File
import java.util.UUID
import java.util.concurrent.{CompletionException, ExecutionException}
import java.util.function.{BooleanSupplier, Consumer, Supplier}
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters.RichOptional
import scala.util.Try
import scala.util.control.NonFatal

/** Provides support for executing Enso code. Adds convenient methods to
  * run Enso programs in a Truffle context.
  */
object ProgramExecutionSupport {
  private lazy val logger = LoggerFactory.getLogger(this.getClass)

  /** Runs the program.
    *
    * @param contextId an identifier of an execution context
    * @param executionFrame an execution frame
    * @param callStack a call stack
    */
  @scala.annotation.tailrec
  final private def executeProgram(
    contextId: Api.ContextId,
    executionFrame: ExecutionFrame,
    callStack: List[LocalCallFrame],
    env: Option[ExecutionEnvironment],
    isStopped: BooleanSupplier,
    isHeld: Boolean,
    needed: Option[NeededExpressions],
    writes: Boolean,
    expressionExecutionState: ExpressionExecutionState#Run,
    callSamples: CallSamplesOfRun
  )(implicit ctx: RuntimeContext): Unit = {

    val methodCallsCache = new MethodCallsCache

    val program = new ObservedProgram(
      contextId,
      callStack.headOption.map(_.expressionId).orNull,
      isStopped,
      isHeld,
      needed,
      writes,
      callSamples.guardCache
    )

    // the selected lambdas are those of the shown function: the last frame
    val callSampleRun =
      if (callStack.isEmpty) callSamples.start() else null
    // Note [A Body Visualization Is Served From The Stored Sample] in
    // CallSamplesOfRun: not by the regular callbacks, for the body nodes they observe too
    def isSampledBody(expressionId: UUID): Boolean =
      callStack.isEmpty && callSamples.isBodyId(expressionId)

    val onCachedMethodCallCallback: Consumer[ExpressionValue] = { value =>
      logger.trace("ON_CACHED_CALL {}", value.getExpressionId)
      sendExpressionUpdate(
        contextId,
        executionFrame.syncState,
        value,
        program
      )
    }

    val onCachedValueCallback: Consumer[ExpressionValue] = { value =>
      if (callStack.isEmpty) {
        logger.trace("ON_CACHED_VALUE {}", value.getExpressionId)
        if (callSampleRun != null) {
          callSamples.onRegularEvent(callSampleRun, value.getExpressionId)
        }
        sendExpressionUpdate(
          contextId,
          executionFrame.syncState,
          value,
          program
        )
        if (!isSampledBody(value.getExpressionId)) {
          uncounted(callSampleRun) {
            sendVisualizationUpdates(
              contextId,
              executionFrame.cache,
              executionFrame.syncState,
              value
            )
          }
        }
      }
    }

    lazy val onComputedValueCallback: Consumer[ExpressionValue] = { value =>
      if (callSampleRun != null && !value.isProgressUpdate) {
        callSamples.onRegularEvent(callSampleRun, value.getExpressionId)
      }
      uncounted(callSampleRun) {
        onComputedValue(value)
      }
    }

    def onComputedValue(value: ExpressionValue): Unit = {
      if (callStack.isEmpty && value.isProgressUpdate) {
        // Note [A Progress Report Is Not A Computed Value]
        sendExpressionUpdate(
          contextId,
          executionFrame.syncState,
          value,
          program
        )
      } else if (callStack.isEmpty) {
        logger.trace("ON_COMPUTED {}", value.getExpressionId)

        value.getValue match {
          case sentinel: PanicSentinel =>
            if (VisualizationResult.isInterruptedException(sentinel.getPanic)) {
              // Bail out early; the end of the run tells that it is stopped. Any references to this value that do not expect
              // Interrupted error will likely return `No_Such_Method` otherwise.
              throw new ThreadInterruptedException(sentinel.getPanic)
            }
          case _ =>
        }
        sendExpressionUpdate(
          contextId,
          executionFrame.syncState,
          value,
          program
        )
        if (!isSampledBody(value.getExpressionId)) {
          sendVisualizationUpdates(
            contextId,
            executionFrame.cache,
            executionFrame.syncState,
            value
          )
          processAllUnevaluatedVisualizations(
            contextId,
            executionFrame.cache,
            executionFrame.syncState,
            Some(value),
            isSampledBody,
            isStopped
          )
        }
      }
    }

    /* Note [A Progress Report Is Not A Computed Value]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * With progress reporting on (the language server turns it on), the
     * computed-value callback also receives the progress reports of a binding
     * that is about to be computed: `ExecutionCallbacks.findCachedResult`
     * reports one, with no value, as soon as it misses the cache. Such a
     * report only updates the node's pending state. Treated as a computed
     * value, it handed `null` to a deferred visualization of that very
     * expression, which then failed (and `typeOfValue(null)` threw a
     * `NullPointerException` while logging it) before the real value was
     * computed (#611).
     */

    val callablesCallback: Consumer[ExpressionCall] = fun =>
      if (callStack.headOption.exists(_.expressionId == fun.getExpressionId)) {
        ctx.executionService
          .submitExecutionWithCacheAccess(
            executionFrame.cache,
            fun,
            (cache, call: ExpressionCall) => {
              // through the guard, as every write of the run
              callSamples.guardCache
                .apply(cache)
                .updateEnterable(call.getExpressionId, call.getCall)
              null;
            }
          )
          .await()
        program.callIsKnown()
      }

    // Note [A Run Writes Nothing That Changed Since It Started] in
    // CallSampleGuard: here, as no edit is compiled before the program starts
    callSamples.guardCache.apply(
      executionFrame.cache.asInstanceOf[RuntimeCache.Mutable]
    )

    val pendingResult = executionFrame match {
      case ExecutionFrame(
            ExecutionItem.Method(module, cons, function),
            cache,
            syncState
          ) =>
        val onExecutedVisualizationCallback =
          executedVisualizationCallback(contextId, callSampleRun)

        ctx.executionService.execute(
          module.toString,
          cons.item,
          function,
          ctx.contextManager.getVisualizationHolder(contextId),
          cache,
          methodCallsCache,
          syncState,
          callStack.headOption.map(_.expressionId).orNull,
          env.orNull,
          expressionExecutionState,
          ctx.progressTimingCollector,
          callablesCallback,
          onComputedValueCallback,
          onCachedValueCallback,
          onExecutedVisualizationCallback,
          callSampleRun,
          program
        )
      case ExecutionFrame(
            ExecutionItem.CallData(expressionId, callData),
            cache,
            syncState
          ) =>
        val onExecutedVisualizationCallback =
          executedVisualizationCallback(contextId, callSampleRun)
        val module =
          ctx.executionService.getContext
            .findModuleByExpressionId(expressionId)
            .orElseThrow(() =>
              new ModuleNotFoundForExpressionIdException(expressionId)
            )
        ctx.executionService.execute(
          ctx.contextManager.getVisualizationHolder(contextId),
          module,
          callData,
          cache,
          methodCallsCache,
          syncState,
          callStack.headOption.map(_.expressionId).orNull,
          env.orNull,
          expressionExecutionState,
          ctx.progressTimingCollector,
          callablesCallback,
          onComputedValueCallback,
          onCachedValueCallback,
          onExecutedVisualizationCallback,
          callSampleRun,
          program
        )
    }

    // ensure it is finished
    try {
      // Note [An Aborted Job Compiles Nothing] in ExecutionService
      pendingResult.await()
    } catch {
      case error: Throwable
          if program.endedAtCall && interruptOf(error).isDefined =>
      case error: Throwable
          if callSampleRun != null && !isInterruption(error) =>
        // a panic left the entered function: the calls up to it are reported
        callSamples.finish(
          callSampleRun,
          executionFrame.cache,
          executionFrame.syncState
        )
        throw error
    }
    callStack match {
      case Nil =>
        executionFrame.cache.runQuery(
          null,
          cache => {
            val notExecuted =
              methodCallsCache.getNotExecuted(
                cache.findUUIDs(true, false)
              )
            val reports = ctx.contextManager.getExpressionReports(contextId)
            notExecuted.removeIf(id => reports.exists(_.isStopped(id)))
            notExecuted.forEach { expressionId =>
              val expressionTypes = cache.getType(expressionId)
              val expressionCall  = cache.getCall(expressionId)
              onCachedMethodCallCallback.accept(
                new ExpressionValue(
                  expressionId,
                  null,
                  expressionTypes,
                  expressionTypes,
                  expressionCall,
                  expressionCall,
                  Array(ExecutionTime.empty()),
                  true,
                  -1.0,
                  null
                )
              )
            }
          }
        )
        // Process unevaluated visualizations once after the program finishes
        processAllUnevaluatedVisualizations(
          contextId,
          executionFrame.cache,
          executionFrame.syncState,
          None,
          isSampledBody,
          isStopped
        )
        if (needed.isDefined)
          callSamples.finishStopped(
            executionFrame.cache,
            executionFrame.syncState
          )
        else if (callSampleRun != null) {
          callSamples.finish(
            callSampleRun,
            executionFrame.cache,
            executionFrame.syncState
          )
        }
      case item :: tail =>
        val callInfo = executionFrame.cache
          .asInstanceOf[RuntimeCache.Immutable]
          .getCall(item.expressionId)
        if (callInfo != null) {
          logger.trace(
            "Executing instrumented call in function {}",
            callInfo.functionPointer().functionName()
          )
          val executionFrame =
            ExecutionFrame(
              ExecutionItem.CallData(item.expressionId, callInfo.ref()),
              item.cache,
              item.syncState
            )
          executeProgram(
            contextId,
            executionFrame,
            tail,
            env,
            isStopped,
            isHeld,
            needed,
            writes,
            expressionExecutionState,
            callSamples
          )
        }
    }
  }

  /** The callback of a run's one-shot visualizations. */
  private def executedVisualizationCallback(
    contextId: Api.ContextId,
    callSampleRun: CallSampleRun
  )(implicit ctx: RuntimeContext): Consumer[ExecutedVisualization] = {
    executedVisualization =>
      uncounted(callSampleRun) {
        // Note [Every One-Shot Expression Is Answered] in VisualizationHolder:
        // it has been taken from there
        var answered                   = false
        var failure: Option[Throwable] = None
        try {
          prepareVisualizationUpdate(
            Either.cond(
              executedVisualization.error() eq null,
              executedVisualization.result(),
              executedVisualization.error()
            ),
            contextId,
            executedVisualization.visualizationId(),
            executedVisualization.expressionId(),
            executedVisualization.expressionValue()
          ).map(ctx.endpoint.prepare)
            .foreach { response =>
              // not recorded as synchronised, as an attached visualization
              // is: nothing of a one-shot is kept
              ctx.endpoint.sendToClient(response)
              answered = true
            }
        } catch {
          case error: Throwable =>
            failure = Some(error)
            throw error
        } finally {
          // nothing else will answer it
          if (!answered) {
            val message = failure.filterNot(isInterruption) match {
              case None if failure.flatMap(interruptOf).isDefined =>
                Api.ExecutionStoppedMessage
              case Some(error) =>
                val reason = Option(error.getMessage)
                  .getOrElse(error.getClass.getSimpleName)
                s"The expression could not be evaluated: $reason"
              case None => "The execution was interrupted."
            }
            ctx.endpoint.sendToClient(
              Api.Response(
                Api.VisualizationEvaluationFailed(
                  Api.VisualizationContext(
                    executedVisualization.visualizationId(),
                    contextId,
                    executedVisualization.expressionId()
                  ),
                  message,
                  None
                )
              )
            )
          }
        }
      }
  }

  /** Runs code that is not the program's own without counting the calls of
    * the sampled lambdas it makes (Note [Visualization Code Is Not Counted]
    * in CallSampleRun).
    *
    * @param run the run's call samples, or `null`
    * @param action the code
    */
  private def uncounted(run: CallSampleRun)(action: => Unit): Unit =
    if (run == null) action
    else run.runUncounted(() => action)

  /** Whether a failure of a run is an interrupt or an abort: such a run
    * sends no call samples.
    */
  private def isInterruption(
    error: Throwable
  )(implicit ctx: RuntimeContext): Boolean =
    error match {
      case _: InterruptedException                       => true
      case _: java.util.concurrent.CancellationException => true
      case e if interruptOf(e).isDefined                 => true
      case _ =>
        isTaskInterrupted || Thread.currentThread().isInterrupted
    }

  /** Runs the program.
    *
    * @param contextId an identifier of an execution context
    * @param stack a call stack
    * @param env the execution environment, if it is not that of the engine
    * @param isStopped whether the run was stopped; asked on the guest thread
    * @param ctx a runtime context
    * @return an execution result
    */
  @throws[ExecutionException]
  final def runProgram(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    env: Option[ExecutionEnvironment],
    isStopped: BooleanSupplier
  )(implicit ctx: RuntimeContext): Option[Api.ExecutionResult] = {
    logger.trace(s"Run program {}", contextId)
    @scala.annotation.tailrec
    def unwind(
      stack: List[InstrumentFrame],
      explicitCalls: List[ExecutionFrame],
      localCalls: List[LocalCallFrame]
    ): (Option[ExecutionFrame], List[LocalCallFrame]) =
      stack match {
        case Nil =>
          (explicitCalls.lastOption, localCalls)
        case List(
              InstrumentFrame(call: Api.StackItem.ExplicitCall, cache, sync)
            ) =>
          (
            Some(ExecutionFrame(ExecutionItem.Method(call), cache, sync)),
            localCalls
          )
        case InstrumentFrame(Api.StackItem.LocalCall(id), cache, sync) :: xs =>
          unwind(
            xs,
            explicitCalls,
            LocalCallFrame(id, cache, sync) :: localCalls
          )
        case _ => throw new MatchError(stack)
      }

    val askedFor = ctx.contextManager.askedFor(contextId)
    // of a function that is not shown: then the run is as any other
    if (
      askedFor.nonEmpty &&
      NeededExpressions.find(stack, askedFor.keySet).isEmpty
    ) ctx.contextManager.endHold(contextId)
    val isHeld = ctx.contextManager.isHeld(contextId)
    StoppedExpressions.onRunStart(contextId, stack, isHeld)
    val (explicitCallOpt, localCalls) = unwind(stack, Nil, Nil)
    val expressionExecutionState      = ctx.state.expressionExecutionState.startRun()
    val writes =
      tellIfSomeExpressionWrites(contextId, env, expressionExecutionState)
    // Note [A Run Owns One Snapshot] in CallSamplesOfRun
    val callSamples = new CallSamplesOfRun(
      contextId,
      ctx.contextManager.snapshotCallSamples(contextId, stack),
      env
    )
    // Note [Every One-Shot Expression Is Answered] in VisualizationHolder
    val oneshots = ctx.contextManager.getVisualizationHolder(contextId)
    val waiting =
      ctx.contextManager.waitingOneshotExpressions(contextId, stack)
    def answerWaiting(message: String): Unit =
      waiting
        .filter(oneshots.claimOneshotExpression)
        .foreach(oneshot => ctx.endpoint.sendToClient(oneshot.failed(message)))
    // all that the run evaluates, if it was asked for that alone
    var needed: Option[NeededExpressions] = None
    // whether the run failed by an interrupt or an abort
    var interrupted = false
    // whether it was an interrupt, which unlike an abort asks for no run
    var stopped = false
    def runOnce(): Either[Option[Api.ExecutionResult], Unit] = for {
      stackItem <-
        explicitCallOpt.toRight(
          Some(Api.ExecutionResult.Failure("Execution stack is empty.", None))
        )
      _ <-
        Try(
          executeProgram(
            contextId,
            stackItem,
            localCalls,
            env,
            isStopped,
            isHeld,
            needed,
            writes,
            expressionExecutionState,
            callSamples
          )
        ).toEither.left
          .map { error =>
            interrupted = isInterruption(error)
            stopped     = interruptOf(error).isDefined
            onExecutionError(stackItem.item, error)
          }
    } yield ()
    val executionResult =
      try {
        if (explicitCallOpt.isDefined) {
          // Note [Sampling Never Fails The Run] in CallSamplesOfRun
          try callSamples.prepare(stack)
          catch {
            case e: Exception if !isInterruption(e) =>
              logger.warn(
                "Cannot prepare the call samples of the run; it runs unsampled",
                e
              )
              callSamples.fallBack(stack)
          }
        }
        if (isHeld && askedFor.nonEmpty)
          needed = startRunOf(
            contextId,
            stack,
            askedFor,
            env,
            expressionExecutionState
          )
        runOnce()
      } catch {
        case error: Throwable if interruptOf(error).isDefined =>
          stopped = true
          throw error
      } finally {
        callSamples.release()
        if (stopped) {
          StoppedExpressions.report(contextId, stack)
          answerAfterStop(
            contextId,
            stack,
            callSamples,
            isStopped
          )
          if (!ctx.jobProcessor.isExecutionQueued(contextId))
            answerWaiting(Api.ExecutionStoppedMessage)
        }
      }
    if (!interrupted) {
      // the shown function was not reached: an entered call that did not
      // run, or a failure in a lower frame (Note [A Run Answers The
      // Selections It Started With] in CallSamplesOfRun)
      callSamples.finishUnreached()
      if (needed.isDefined) {
        // the rest is stopped as before
        StoppedExpressions.report(contextId, stack)
        failVisualizationsThatWait(contextId)
        answerWaiting(Api.ExecutionStoppedMessage)
        ctx.contextManager.runOfAskedForEnds(contextId, askedFor.keySet)
      } else
        answerWaiting(
          "The expression was not evaluated: the run did not reach its node."
        )
    }
    logger.trace("Execution finished: {}", executionResult)
    executionResult.fold(identity, _ => None)
  }

  /** A held run was asked for some expressions alone.
    *
    * @param askedFor these, with the environment of each, if it has its own
    * @return all that it evaluates: also the hosts of the calls that it samples,
    *         which have lost their values for that
    */
  private def startRunOf(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    askedFor: Map[Api.ExpressionId, Option[ExecutionEnvironment]],
    env: Option[ExecutionEnvironment],
    run: ExpressionExecutionState#Run
  )(implicit ctx: RuntimeContext): Option[NeededExpressions] = {
    val invalidated = ctx.contextManager
      .getExpressionReports(contextId)
      .fold(Set[Api.ExpressionId]())(_.pendingIds)
    val needed = NeededExpressions.find(stack, askedFor.keySet ++ invalidated)
    // a node that is to write nothing makes nothing else write for it
    val context = ctx.executionService.getContext
    if (env.getOrElse(context.getGlobalExecutionEnvironment).isOutputEnabled) {
      val (silent, others) =
        askedFor.partition(_._2.exists(!_.isOutputEnabled))
      def nodesFor(ids: Set[Api.ExpressionId]): Set[Api.ExpressionId] =
        NeededExpressions
          .find(stack, ids)
          .fold(Set[Api.ExpressionId]())(_.nodes)
      silent.values.flatten.headOption.foreach { environment =>
        run.evaluateIn(
          environment,
          (nodesFor(silent.keySet) -- nodesFor(others.keySet)).asJava
        )
      }
    }
    needed.foreach { needed =>
      ctx.contextManager.runOfAskedForStarts(contextId)
      StoppedExpressions.onRunOf(contextId, needed.parts)
    }
    needed
  }

  /** What follows from a Stop for a run that had not started its program, or
    * whose job is gone.
    *
    * @param contextId an identifier of an execution context
    * @param stack the frames of the run, empty if it does not hold the
    *              compilation lock
    */
  def endStopped(contextId: Api.ContextId, stack: List[InstrumentFrame])(
    implicit ctx: RuntimeContext
  ): Unit = {
    StoppedExpressions.report(contextId, stack)
    failVisualizationsThatWait(contextId)
    // Note [Every One-Shot Expression Is Answered] in VisualizationHolder
    if (!ctx.jobProcessor.isExecutionQueued(contextId)) {
      ctx.contextManager
        .getVisualizationHolder(contextId)
        .takeAllOneshotExpressions()
        .foreach(oneshot =>
          ctx.endpoint.sendToClient(
            oneshot.failed(Api.ExecutionStoppedMessage)
          )
        )
    }
  }

  /** A run that may not write can have taken over a request to evaluate an
    * expression in Live: that is known once its hooks have run.
    *
    * @return whether the run may write
    */
  private def tellIfSomeExpressionWrites(
    contextId: Api.ContextId,
    env: Option[ExecutionEnvironment],
    wishes: ExpressionExecutionState#Run
  )(implicit ctx: RuntimeContext): Boolean = {
    val context = ctx.executionService.getContext
    val isTold =
      env.getOrElse(context.getGlobalExecutionEnvironment).isOutputEnabled
    val someExpressionWrites = !isTold && wishes
      .mayWrite(id => context.findModuleByExpressionId(id).isPresent)
    if (someExpressionWrites) {
      ctx.endpoint.sendToClient(
        Api.Response(Api.ExecutionStarted(contextId, writes = true))
      )
    }
    isTold || someExpressionWrites
  }

  /* Note [A Stop Answers Every Visualization]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The client waits for the data of a visualization that it attached, and a
   * Stop can come before its node has a value, or while it is evaluated. So at
   * its end a stopped run tells every one that has no data yet that it was
   * stopped (`ExecutionStoppedMessage`). It is not counted as answered by that:
   * the next run that has the value evaluates it.
   *
   * A run that the user stopped evaluates none of them any more, also if the
   * value is there: the code of a visualization can take as long as that of a
   * node, and the client shows "Stopping" until the run has ended. A run that
   * ends because its context is held (Note [A Stopped Node Waits To Be Asked
   * For] in StoppedExpressions) does evaluate those that have a value. It is
   * mostly a visualization that has asked for it. A Stop can end that too.
   */

  /** What a stopped run still tells: of the calls that are sampled, and of the
    * visualizations.
    *
    * @param isStopped whether the user has stopped the run
    */
  private def answerAfterStop(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    callSamples: CallSamplesOfRun,
    isStopped: BooleanSupplier
  )(implicit ctx: RuntimeContext): Unit = {
    if (ctx.contextManager.isShown(contextId, stack)) {
      stack.headOption.foreach { frame =>
        try {
          callSamples.finishStopped(frame.cache, frame.syncState)
          if (!isStopped.getAsBoolean) {
            processAllUnevaluatedVisualizations(
              contextId,
              frame.cache,
              frame.syncState,
              None,
              callSamples.isBodyId,
              isStopped
            )
          }
        } catch {
          case error: Throwable if interruptOf(error).isDefined =>
            logger.trace("Stopped again in {}", contextId)
          case NonFatal(error) =>
            logger.warn("Cannot answer all visualizations after a Stop", error)
        }
      }
    }
    failVisualizationsThatWait(contextId)
  }

  /** Note [A Stop Answers Every Visualization] */
  private def failVisualizationsThatWait(
    contextId: Api.ContextId
  )(implicit ctx: RuntimeContext): Unit =
    ctx.contextManager.getStack(contextId).headOption.foreach { frame =>
      val holder = ctx.contextManager.getVisualizationHolder(contextId)
      val attached =
        holder.getAll.map(v => (v.id, v.expressionId)).toSet ++
        holder.getAllUnevaluated.map(v => (v.id, v.expressionId))
      attached
        .filterNot { case (id, _) => frame.syncState.isVisualizationSync(id) }
        .foreach { case (id, expressionId) =>
          failStopped(contextId, id, expressionId)
        }
    }

  private def failStopped(
    contextId: Api.ContextId,
    visualizationId: UUID,
    expressionId: UUID
  )(implicit ctx: RuntimeContext): Unit =
    ctx.endpoint.sendToClient(
      Api.Response(
        Api.VisualizationEvaluationFailed(
          Api.VisualizationContext(visualizationId, contextId, expressionId),
          Api.ExecutionStoppedMessage,
          None
        )
      )
    )

  /** Execution error handler.
    *
    * @param item the stack item being executed
    * @param error the execution error
    * @return the error message
    */
  private def onExecutionError(
    item: ExecutionItem,
    t: Throwable
  )(implicit ctx: RuntimeContext): Option[Api.ExecutionResult] = {
    val itemName = item match {
      case ExecutionItem.Method(_, _, function) => function
      case ExecutionItem.CallData(_, call)      => call.getFunction.getName
    }
    val error = t match {
      case e: ExecutionException if e.getCause != null => e.getCause
      case e                                           => e
    }
    val executionUpdate = getExecutionOutcome(error)
    val reason          = VisualizationResult.findExceptionMessage(error)
    def onFailure(): Option[Api.ExecutionResult] = error match {
      case _: ThreadInterruptedException =>
        logger.trace("Execution of function {} interrupted.", itemName)
        None
      case _ =>
        val message = error.getClass.getSimpleName
        // unexpected, and the client is told no more than the class
        logger.warn(
          "Execution of function {} failed ({}).",
          itemName,
          reason,
          error
        )
        Some(Api.ExecutionResult.Failure(message, None))
    }
    executionUpdate.orElse(onFailure())
  }

  /** Convert the runtime exception to the corresponding API error messages.
    *
    * @param t the exception
    * @param ctx the runtime context
    * @return the API message describing the error
    */
  private def getExecutionOutcome(
    t: Throwable
  )(implicit ctx: RuntimeContext): Option[Api.ExecutionResult] = {
    ctx.executionService
      .getDiagnosticOutcome(t)
      .await()
      .toScala
      .map(_.asInstanceOf[Api.ExecutionResult])
      .orElse(getFailureOutcomeFromException(t))
  }

  def getDiagnosticOutcome(
    t: Throwable
  )(implicit ctx: RuntimeContext): Option[Api.ExecutionResult.Diagnostic] = {
    ctx.executionService
      .getDiagnosticOutcome(t)
      .await()
      .toScala
      .map(_.asInstanceOf[Api.ExecutionResult.Diagnostic])
  }

  private def getFailureOutcomeFromException(throwable: Throwable)(implicit
    ctx: RuntimeContext
  ): Option[Api.ExecutionResult] = throwable match {
    case ex: TypeNotFoundException =>
      Some(
        Api.ExecutionResult.Failure(
          ex.getMessage,
          findFileByModuleName(ex.getModule)
        )
      )
    case ex: MethodNotFoundException =>
      Some(
        Api.ExecutionResult.Failure(
          ex.getMessage,
          findFileByModuleName(ex.getModule)
        )
      )
    case ex: ServiceException =>
      Some(Api.ExecutionResult.Failure(ex.getMessage, None))
    case _ =>
      None
  }

  private def sendExpressionUpdate(
    contextId: Api.ContextId,
    syncState: UpdatesSynchronizationState,
    value: ExpressionValue,
    program: ObservedProgram
  )(implicit ctx: RuntimeContext): Unit = {
    val expressionId = value.getExpressionId
    if (value.isProgressUpdate()) {
      ctx.contextManager
        .getExpressionReports(contextId)
        .foreach(
          _.setPending(
            Seq(expressionId),
            ctx.contextManager.isHeld(contextId)
          )
        )
      val progressPayload = Api.ExpressionUpdate.Payload.Pending(
        Option(value.getProgressMessage()),
        Some(value.getProgress())
      )
      ctx.endpoint.sendToClient(
        Api.Response(
          Api.ExpressionUpdates(
            contextId,
            Set(
              Api.ExpressionUpdate(
                value.getExpressionId,
                None,
                None,
                Vector(),
                false,
                false,
                progressPayload
              )
            )
          )
        )
      )
      return
    }
    val methodCall = toMethodCall(value)
    if (
      !syncState.isExpressionSync(expressionId) ||
      (
        methodCall.isDefined && !syncState.isMethodPointerSync(
          expressionId
        )
      ) ||
      Types.isPanic(value.getType.visibleType())
    ) {
      toExpressionUpdate(value).foreach { update =>
        ctx.endpoint.sendToClient(
          Api.Response(Api.ExpressionUpdates(contextId, Set(update)))
        )
        program.setValued(expressionId)
      }

      syncState.setExpressionSync(expressionId)
      if (methodCall.isDefined) {
        syncState.setMethodPointerSync(expressionId)
      }
    } else program.setValued(expressionId)
  }

  /** The update describing a computed value, as `ExpressionUpdates` carry
    * it; also the shape of a sampled body value (`CallSamplesUpdate`).
    *
    * @param value the computed value
    * @return the update, or `None` for a computation that was interrupted
    */
  def toExpressionUpdate(
    value: ExpressionValue,
    panicTrace: Option[Seq[UUID]] = None
  )(implicit ctx: RuntimeContext): Option[Api.ExpressionUpdate] = {
    val expressionId = value.getExpressionId
    val methodCall   = toMethodCall(value)
    val payload = value.getValue match {
      case sentinel: PanicSentinel =>
        val exceptionMsg =
          ctx.executionService
            .getExceptionMessage(sentinel.getPanic)
            .await()
        Some(
          Api.ExpressionUpdate.Payload
            .Panic(
              exceptionMsg,
              panicTrace.getOrElse(
                ErrorResolver
                  .getStackTrace(sentinel)(ctx.executionService)
                  .flatMap(_.expressionId)
              )
            )
        )
      case error: DataflowError =>
        Some(
          Api.ExpressionUpdate.Payload.DataflowError(
            ErrorResolver
              .getStackTrace(error)(ctx.executionService)
              .flatMap(_.expressionId)
          )
        )
      case panic: AbstractTruffleException =>
        if (!VisualizationResult.isInterruptedException(panic)) {
          Some(
            Api.ExpressionUpdate.Payload.Panic(
              VisualizationResult.findExceptionMessage(panic),
              panicTrace.getOrElse(
                ErrorResolver
                  .getStackTrace(panic)(ctx.executionService)
                  .flatMap(_.expressionId)
              )
            )
          )
        } else {
          logger.trace("Computation of expression has been interrupted")
          None
        }
      case warnings: WithWarnings
          if warnings.getValue.isInstanceOf[DataflowError] =>
        Some(
          Api.ExpressionUpdate.Payload.DataflowError(
            ErrorResolver
              .getStackTrace(warnings.getValue.asInstanceOf[DataflowError])(
                ctx.executionService
              )
              .flatMap(_.expressionId)
          )
        )
      case _ =>
        val warnings =
          Option.when(
            value.getValue != null && WarningsLibrary.getUncached.hasWarnings(
              value.getValue
            )
          ) {
            val warnsMap =
              WarningsLibrary.getUncached.getWarnings(value.getValue, false)
            val warnings = Warning.fromMapToArray(warnsMap)

            Api.ExpressionUpdate.Payload.Value
              .Warnings(
                warnings.length,
                describeWarnings(warnings, expressionId),
                WarningsLibrary.getUncached.isLimitReached(value.getValue)
              )
          }

        val schema = value.getValue match {
          case function: Function =>
            val functionInfo = FunctionPointer.fromFunction(function)
            val notAppliedArguments = FunctionPointer
              .collectNotAppliedArguments(function)
              .toVector
            toMethodPointer(functionInfo).map(methodPointer =>
              Api.FunctionSchema(methodPointer, notAppliedArguments)
            )
          case atomConstructor: AtomConstructor =>
            val functionInfo =
              FunctionPointer.fromAtomConstructor(atomConstructor)
            val notAppliedArguments = FunctionPointer
              .collectNotAppliedArguments(
                atomConstructor.getConstructorFunction
              )
              .toVector
            toMethodPointer(functionInfo).map(methodPointer =>
              Api.FunctionSchema(methodPointer, notAppliedArguments)
            )
          case _ =>
            None
        }

        Some(Api.ExpressionUpdate.Payload.Value(warnings, schema))
    }
    payload.map { p =>
      Api.ExpressionUpdate(
        value.getExpressionId,
        Option(value.getType).map(toExpressionType),
        methodCall,
        value.getProfilingInfo.map { case e: ExecutionTime =>
          Api.ProfilingInfo.ExecutionTime(e.getNanoTimeElapsed)
        }.toVector,
        value.wasCached(),
        value.isTypeChanged || value.isFunctionCallChanged,
        p
      )
    }
  }

  /** Find visualizations for the provided expression value, compute and send
    * the updates.
    *
    * @param contextId the identifier of an execution context
    * @param runtimeCache runtime cache for this execution
    * @param syncState reference to synchronization state
    * @param value the computed value
    * @param ctx the runtime context
    */
  /** The preview of a warning, or none if it fails; an interrupt goes on
    * (as in CallSampleRun.describeOne).
    *
    * @param preview computes the preview
    * @param expressionId the expression, for the log
    */
  private[job] def previewOrNone(
    preview: => String,
    expressionId: UUID
  ): Option[String] =
    Try(preview).toEither.fold(
      error => {
        CallSampleRun.rethrowIfInterrupt(error)
        logger.trace(
          "Failed to execute warning preview of expression [{}].",
          expressionId,
          error
        )
        None
      },
      Some(_)
    )

  /** For tests: [[previewOrNone]] with a Java supplier. */
  def previewOrNoneFor(
    preview: java.util.function.Supplier[String]
  ): Option[String] =
    previewOrNone(preview.get(), null)

  /** How many of the oldest warnings are asked for their text. */
  private val WarningPreviewAttempts = 3

  /** What stands for a value's warnings: the text of the oldest one that has
    * one, of the first few, and otherwise the type of the oldest (whose
    * `to_display_text` is guest code, and may fail or give no text).
    *
    * @param warnings the warnings, the oldest first
    * @param expressionId the expression, for the log
    */
  private def describeWarnings(
    warnings: Array[Warning],
    expressionId: UUID
  )(implicit ctx: RuntimeContext): Option[String] =
    warnings.iterator
      .take(WarningPreviewAttempts)
      .flatMap(warning =>
        previewOrNone(
          WarningPreview.execute(warning.getValue),
          expressionId
        )
      )
      .nextOption()
      .orElse(warnings.headOption.flatMap(w => typeNameOf(w.getValue)))

  private def typeNameOf(value: AnyRef): Option[String] =
    TypeOfNode.getUncached.findTypeOrError(value) match {
      case tpe: Type => Some(tpe.getName)
      case _         => None
    }

  private def sendVisualizationUpdates(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    value: ExpressionValue
  )(implicit ctx: RuntimeContext): Unit = {
    val visualizations =
      ctx.contextManager.findVisualizationsForExpression(
        contextId,
        value.getExpressionId
      )
    visualizations.foreach { visualization =>
      if (!syncState.isVisualizationSync(visualization.id)) {
        val v = if (visualization.expressionId == value.getExpressionId) {
          value.getValue
        } else {
          runtimeCache.runQuery(null, _.getAnyValue(visualization.expressionId))
        }
        if (v != null && !VisualizationResult.isInterruptedException(v)) {
          executeAndSendVisualizationUpdate(
            contextId,
            runtimeCache,
            syncState,
            visualization,
            value.getExpressionId,
            v
          )
        }
      }
    }
  }

  /** Process all pending unevaluated visualizations.
    * Called after each expression completes to check if any pending
    * visualizations can now be processed (the value of their expression was
    * just computed, or is in the cache).
    *
    * @param contextId an identifier of an execution context
    * @param runtimeCache runtime cache for this execution
    * @param syncState reference to synchronization state
    * @param computed the value that was just computed, if any
    * @param skip the expressions whose visualizations are not evaluated here
    * @param isStopped whether the run was stopped: none is evaluated after that
    *                  (Note [A Stop Answers Every Visualization])
    * @param ctx the runtime context
    */
  private def processAllUnevaluatedVisualizations(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    computed: Option[ExpressionValue],
    skip: UUID => Boolean,
    isStopped: BooleanSupplier
  )(implicit ctx: RuntimeContext): Unit = {
    val holder = ctx.contextManager.getVisualizationHolder(contextId)
    // the body expressions of sampled lambdas are served from their samples
    val allPending =
      holder.getAllUnevaluated.filterNot(v => skip(v.expressionId))

    // Note [A Deferred Visualization Of An Uncached Value]
    val collected = runtimeCache.runQuery(
      null,
      { immutable =>
        allPending.flatMap { unevaluated =>
          val value = computed
            .filter(_.getExpressionId == unevaluated.expressionId)
            .flatMap(computedValue => Option(computedValue.getValue))
            .filter(v => !VisualizationResult.isInterruptedException(v))
            .orElse(Option(immutable.get(unevaluated.expressionId)))
          value.map((unevaluated, _))
        }
      }
    )

    /* Note [A Deferred Visualization Of An Uncached Value]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * A visualization deferred by `UpsertVisualizationJob` (it could not take
     * the write compilation lock, e.g. while a background `SerializeModuleJob`
     * held the read one) waits here for its expression's value. The cache
     * keeps the values of bindings only (`CachePreferenceAnalysis`), so for
     * any other expression, such as a method's last line, the cache never
     * has it: the value must be taken as it is computed, as
     * `sendVisualizationUpdates` does for an attached visualization.
     * Otherwise the visualization is never evaluated and its update never
     * sent (#546).
     */

    collected.foreach { case (unevaluated, cachedValue) =>
      if (isStopped.getAsBoolean) throw new ThreadInterruptedException()
      processUnevaluatedVisualization(
        contextId,
        runtimeCache,
        syncState,
        unevaluated,
        cachedValue
      )
    }
  }

  /** Process a single unevaluated visualization.
    *
    * @param contextId an identifier of an execution context
    * @param runtimeCache runtime cache for this execution
    * @param syncState reference to synchronization state
    * @param unevaluated the unevaluated visualization to process
    * @param expressionValue the cached value of the expression
    * @param ctx the runtime context
    */
  private[job] def processUnevaluatedVisualization(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    unevaluated: UnevaluatedVisualization,
    expressionValue: AnyRef,
    deliverFor: AnyRef => ((=> Unit) => Unit) = _ => send => send
  )(implicit ctx: RuntimeContext): Unit = {
    logger.trace(
      "Processing unevaluated visualization {} on expression {}",
      unevaluated.id,
      unevaluated.expressionId
    )
    val holder  = ctx.contextManager.getVisualizationHolder(contextId)
    val context = ctx.executionService.getContext

    try {
      val visModuleName  = unevaluated.config.visualizationModule
      val exprModuleName = unevaluated.config.expression.module

      context.ensureModuleIsLoaded(visModuleName)
      context.ensureModuleIsLoaded(exprModuleName)

      val visModuleOpt  = context.findModule(visModuleName)
      val exprModuleOpt = context.findModule(exprModuleName)

      if (visModuleOpt.isEmpty) {
        ctx.endpoint.sendToClient(
          Api.Response(Api.ModuleNotFound(visModuleName))
        )
        return
      }
      if (exprModuleOpt.isEmpty) {
        ctx.endpoint.sendToClient(
          Api.Response(Api.ModuleNotFound(exprModuleName))
        )
        return
      }

      val visModule  = visModuleOpt.get()
      val exprModule = exprModuleOpt.get()

      visModule.compileScope(context)
      exprModule.compileScope(context)

      val maybeCallable =
        UpsertVisualizationJob.evaluateVisualizationExpression(
          unevaluated.config.visualizationModule,
          unevaluated.config.expression,
          hasWriteCompilationLock = true
        )

      maybeCallable match {
        case Left(UpsertVisualizationJob.ModuleNotFound(moduleName)) =>
          ctx.endpoint.sendToClient(
            Api.Response(Api.ModuleNotFound(moduleName))
          )

        case Left(UpsertVisualizationJob.EvaluationFailed(message, result)) =>
          // Note [An Interrupted Visualization Is Not A Failure]
          rethrowIfInterrupted(None)
          ctx.endpoint.sendToClient(
            Api.Response(
              Api.VisualizationExpressionFailed(
                Api.VisualizationContext(
                  unevaluated.id,
                  contextId,
                  unevaluated.expressionId
                ),
                message,
                result
              )
            )
          )

        case Left(UpsertVisualizationJob.RequiresCompilation) =>
          // Should not happen since we pre-compiled, but handle gracefully
          logger.warn(
            "Unexpected RequiresCompilation after pre-compilation for visualization {}",
            unevaluated.id
          )

        case Right(evaluatedExpression) =>
          val visualization = UpsertVisualizationJob.createVisualizationOf(
            unevaluated.id,
            unevaluated.expressionId,
            unevaluated.parentExpressionId,
            evaluatedExpression.module,
            unevaluated.config,
            evaluatedExpression.callback,
            evaluatedExpression.arguments
          )
          // promoted only if it is still the latest request: a later request
          // or a detach discards this evaluation, and touches nothing
          if (!holder.promote(unevaluated, visualization)) {
            logger.trace(
              "Visualization {} was changed or detached while it was set up.",
              unevaluated.id
            )
            return
          }

          executeAndSendVisualizationUpdate(
            contextId,
            runtimeCache,
            syncState,
            visualization,
            unevaluated.expressionId,
            expressionValue,
            deliverFor(visualization)
          )
      }
    } catch {
      case e: InterruptedException =>
        // Note [An Interrupted Visualization Is Not A Failure]
        throw e
      case e: Exception if isTaskInterrupted || interruptOf(e).isDefined =>
        // Note [An Interrupted Visualization Is Not A Failure]
        rethrowIfInterrupted(Some(e))
        logger.trace(
          "Processing of unevaluated visualization {} was interrupted.",
          unevaluated.id
        )
        failStopped(contextId, unevaluated.id, unevaluated.expressionId)
      case e: Exception =>
        logger.error(
          "Failed to process unevaluated visualization {}: {}",
          unevaluated.id,
          e.getMessage,
          e
        )
        ctx.endpoint.sendToClient(
          Api.Response(
            Api.VisualizationExpressionFailed(
              Api.VisualizationContext(
                unevaluated.id,
                contextId,
                unevaluated.expressionId
              ),
              e.getMessage,
              None
            )
          )
        )
    }
  }

  /* Note [An Interrupted Visualization Is Not A Failure]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A visualization evaluated on a guest thread whose task has been interrupted
   * fails with the `ThreadInterruptedException`, usually wrapped in an
   * `ExecutionException` (the nested `ThreadManager.submit` returns a failed
   * future), or with a failure that keeps only its message (`EvaluationFailed`).
   * Reported, it showed a spurious `VisualizationExpressionFailed` or evaluation
   * failure. The interrupt is sticky (Note [A Thread Interrupt Is Sticky] in
   * `ThreadManager`), so the task cannot finish anyway: on such a thread these
   * sites rethrow the interrupt instead, as `LookupServicesNode` does, and the
   * execution ends as interrupted, which tells the visualization (Note [A Stop
   * Answers Every Visualization]). On a job thread, which runs no guest task, it
   * is told at once.
   *
   * An `InterruptedException` is something else: the job itself was aborted
   * while it waited for the guest thread. It is always thrown on, so that the
   * job ends and lets go of its locks.
   */

  /** Whether the current thread runs a guest task that has been interrupted. */
  private def isTaskInterrupted(implicit ctx: RuntimeContext): Boolean =
    ctx.executionService.getContext.getThreadManager.isInterrupted

  /** Throws the interrupt if the current thread runs a guest task that has
    * been interrupted. See Note [An Interrupted Visualization Is Not A Failure].
    *
    * @param error the failure the interrupt caused, if known
    */
  private def rethrowIfInterrupted(
    error: Option[Throwable]
  )(implicit ctx: RuntimeContext): Unit =
    if (isTaskInterrupted) {
      throw error
        .flatMap(interruptOf)
        .getOrElse(new ThreadInterruptedException(error.orNull))
    }

  /** The `ThreadInterruptedException` that `error` is, or wraps in an
    * `ExecutionException` or `CompletionException`.
    */
  @scala.annotation.tailrec
  private def interruptOf(
    error: Throwable
  ): Option[ThreadInterruptedException] = error match {
    case e: ThreadInterruptedException => Some(e)
    case e: ExecutionException if e.getCause != null =>
      interruptOf(e.getCause)
    case e: CompletionException if e.getCause != null =>
      interruptOf(e.getCause)
    case _ => None
  }

  private def executeVisualization(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    visualization: Visualization,
    expressionId: UUID,
    expressionValue: AnyRef
  )(implicit ctx: RuntimeContext): Either[Throwable, AnyRef] =
    Try {
      logger.trace(
        "Executing visualization [{}] on expression [{}] of [{}]...",
        visualization.id,
        expressionId,
        Try(TypeOfNode.getUncached.findTypeOrError(expressionValue))
          .getOrElse(expressionValue.getClass)
      )
      val holder = ctx.contextManager.getVisualizationHolder(contextId)

      val makeCall = new Supplier[GuestTask[AnyRef]] {
        override def get(): GuestTask[AnyRef] = {
          ctx.executionService.callFunctionWithInstrument(
            holder,
            visualization.cache,
            runtimeCache,
            visualization.module,
            visualization.callback,
            ctx.progressTimingCollector,
            expressionValue +: visualization.arguments: _*
          )
        }
      }

      val pending = if (runtimeCache != null) {
        val processUUID = new Consumer[UUID] {
          override def accept(id: Api.ContextId): Unit = {
            logger.trace(
              "Associating visualization [{}] with additional ID [{}]",
              visualization.id,
              id
            )
            holder.upsert(visualization, id)
          }
        }
        runtimeCache.runQuery(processUUID, _ => makeCall.get())
      } else {
        makeCall.get()
      }
      val visualizationResult = pending.await()
      logger.trace(
        "Visualization {} on expression {} resulted in {}",
        visualization.id,
        expressionId,
        visualizationResult
      )
      visualizationResult
    }.toEither

  /** Compute the visualization of the expression value and send an update.
    *
    * @param contextId an identifier of an execution context
    * @param visualizationId the id of the visualization
    * @param expressionId the id of expression to visualise
    * @param expressionValue the value of expression to visualise
    * @param ctx the runtime context
    */
  def sendVisualizationUpdate(
    visualizationResult: Either[Throwable, AnyRef],
    contextId: Api.ContextId,
    syncState: UpdatesSynchronizationState,
    visualizationId: UUID,
    expressionId: UUID,
    expressionValue: AnyRef
  )(implicit ctx: RuntimeContext): Unit =
    prepareVisualizationUpdate(
      visualizationResult,
      contextId,
      visualizationId,
      expressionId,
      expressionValue
    ).map(ctx.endpoint.prepare)
      .foreach(sendPrepared(syncState, visualizationId, _))

  /** Sends a prepared visualization outcome and marks the visualization
    * synchronised; it runs no guest code. The outcome is serialized already:
    * this can run under the context manager's lock, for which every command
    * waits.
    */
  private[job] def sendPrepared(
    syncState: UpdatesSynchronizationState,
    visualizationId: UUID,
    response: Endpoint.PreparedResponse
  )(implicit ctx: RuntimeContext): Unit =
    syncState.runAndSetVisualizationSync(
      visualizationId,
      true,
      () => ctx.endpoint.sendToClient(response)
    )

  /** The outcome of a visualization, ready to send: its bytes, or the
    * failure with its message. Serialising, and describing a failure (which
    * looks up the value's type), can run guest code, so this is done before
    * any lock is taken (Note [A Body Visualization Shows The Stored Entry] in
    * CallSamplesOfRun).
    *
    * @return the response, or `None` for an interrupted visualization
    */
  private[job] def prepareVisualizationUpdate(
    visualizationResult: Either[Throwable, AnyRef],
    contextId: Api.ContextId,
    visualizationId: UUID,
    expressionId: UUID,
    expressionValue: AnyRef
  )(implicit ctx: RuntimeContext): Option[Api.Response] = {
    val visualizationBytes = visualizationResultToBytes(visualizationResult)
    // Note [An Interrupted Visualization Is Not A Failure]
    visualizationBytes.left.foreach(e => rethrowIfInterrupted(Some(e)))
    visualizationBytes match {
      case Left(error) if interruptOf(error).isDefined =>
        None

      case Left(throwable) =>
        val error = throwable match {
          case e: ExecutionException if e.getCause != null => e.getCause
          case _                                           => throwable
        }
        val message =
          Option(error.getMessage).getOrElse(error.getClass.getSimpleName)
        if (!TypesGen.isPanicSentinel(expressionValue)) {
          val typeOfNode =
            ctx.executionService
              .typeOfValue(expressionValue)
              .await()

          logger.warn(
            "Execution of visualization [{}] on value [{} of type {}] failed. {} | {} | {}",
            visualizationId,
            expressionId,
            typeOfNode,
            message,
            expressionValue,
            error
          )
          error match {
            case p: AbstractTruffleException if p.getLocation() != null => {
              p.getLocation().getEncapsulatingSourceSection() match {
                case ss: SourceSection =>
                  logger.warn(
                    s"Error at ${ss.getCharIndex()}-${ss
                      .getCharEndIndex()} in ${ss.getSource.getPath} (e.g. `${ss
                      .getCharacters()}`) of visualization $visualizationId",
                    p
                  )
                case _ =>
              }
            }
            case _ =>
          }
        }
        Some(
          Api.Response(
            Api.VisualizationEvaluationFailed(
              Api
                .VisualizationContext(
                  visualizationId,
                  contextId,
                  expressionId
                ),
              message,
              getDiagnosticOutcome(error)
            )
          )
        )

      case Right(data) =>
        logger.trace(
          "Visualization {} for expression {} executed.",
          visualizationId,
          expressionId
        )
        Some(
          Api.Response(
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                visualizationId,
                contextId,
                expressionId
              ),
              data
            )
          )
        )
    }
  }

  /** Compute the visualization of the expression value and send an update.
    *
    * @param contextId an identifier of an execution context
    * @param runtimeCache runtime cache for this execution
    * @param syncState reference to synchronization state
    * @param visualization the visualization data
    * @param expressionId the id of expression to visualise
    * @param expressionValue the value of expression to visualise
    * @param ctx the runtime context
    */
  def executeAndSendVisualizationUpdate(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    visualization: Visualization,
    expressionId: UUID,
    expressionValue: AnyRef,
    deliver: (=> Unit) => Unit = send => send
  )(implicit ctx: RuntimeContext): Unit = {
    val visualizationResult =
      executeVisualization(
        contextId,
        runtimeCache,
        visualization,
        expressionId,
        expressionValue
      )
    // a sampled body value is sent only while its entry is stored; the
    // outcome is prepared first, outside the delivery's lock (Note [A Body
    // Visualization Shows The Stored Entry] in CallSamplesOfRun)
    val update = prepareVisualizationUpdate(
      visualizationResult,
      contextId,
      visualization.id,
      expressionId,
      expressionValue
    )
    // it was interrupted
    if (update.isEmpty)
      failStopped(contextId, visualization.id, visualization.expressionId)
    CallSamplesOfRun.prepareThenDeliver(
      update.map(ctx.endpoint.prepare),
      deliver
    )(sendPrepared(syncState, visualization.id, _))
  }

  /** Convert the result of Enso visualization function to a byte array.
    *
    * @param visualizationResult the result of Enso visualization function
    * @return either a byte array representing the visualization result or an
    *         error
    */
  private def visualizationResultToBytes(
    visualizationResult: Either[Throwable, AnyRef]
  ): Either[Throwable, Array[Byte]] = {
    visualizationResult.flatMap { value =>
      Option(VisualizationResult.visualizationResultToBytes(value)).toRight(
        new VisualizationException(
          s"Cannot encode ${value.getClass} to byte array."
        )
      )
    }
  }

  /** Extract the method call information from the provided expression value.
    *
    * @param value the expression value.
    * @return the method call info
    */
  private def toMethodCall(value: ExpressionValue): Option[Api.MethodCall] = {
    // While hiding the cached method pointer info for evaluated values, it is a
    // good idea to return the cached method pointer value for dataflow errors
    // (the one before the value turned into a dataflow error) to continue
    // displaying widgets on child nodes even after those nodes become errors.
    def notCachedAndNotDataflowError: Boolean =
      !value.wasCached() && !value.getValue.isInstanceOf[DataflowError]

    val isPanicType =
      value.getType != null && Types.isPanic(value.getType.visibleType())
    for {
      call <-
        if (isPanicType || notCachedAndNotDataflowError)
          Option(value.getCallInfo)
        else Option(value.getCallInfo).orElse(Option(value.getCachedCallInfo))
      methodPointer <- toMethodPointer(call.functionPointer)
    } yield {
      Api.MethodCall(methodPointer, call.notAppliedArguments.toVector)
    }
  }

  /** Extract the method pointer information form the provided runtime function
    * pointer.
    *
    * @param functionPointer the runtime function pointer
    * @return the extracted method pointer
    */
  private def toMethodPointer(
    functionPointer: FunctionPointer
  ): Option[Api.MethodPointer] =
    for {
      moduleName   <- Option(functionPointer.moduleName)
      typeName     <- Option(functionPointer.typeName)
      functionName <- Option(functionPointer.functionName)
    } yield Api.MethodPointer(
      moduleName.toString,
      typeName.toString.stripSuffix(TypeSuffix),
      functionName
    )

  /** Extract the expression type information from the provided type info.
    *
    * @param typeInfo the runtime type info
    * @return the appropriate expression type
    */
  private[job] def toExpressionType(typeInfo: TypeInfo): Api.ExpressionType =
    Api.ExpressionType(
      typeInfo.visibleType().toVector,
      typeInfo.hiddenType().toVector
    )

  /** Find source file path by the module name.
    *
    * @param module the module name
    * @param ctx the runtime context
    * @return the source file path
    */
  private def findFileByModuleName(
    module: String
  )(implicit ctx: RuntimeContext): Option[File] =
    for {
      module <- ctx.executionService.getContext.findModule(module).toScala
      path   <- Option(module.getPath)
    } yield new File(path)

  /** An execution frame.
    *
    * @param item the executionitem
    * @param cache the cache of this stack frame
    * @param syncState the synchronization state of message updates
    */
  sealed private case class ExecutionFrame(
    item: ExecutionItem,
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState
  )

  /** A local call frame defined by the expression id.
    *
    * @param expressionId the id of the expression
    * @param cache the cache of this frame
    * @param syncState the synchronization state of message updates
    */
  sealed private case class LocalCallFrame(
    expressionId: UUID,
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState
  )

  private val TypeSuffix = ".type"
}

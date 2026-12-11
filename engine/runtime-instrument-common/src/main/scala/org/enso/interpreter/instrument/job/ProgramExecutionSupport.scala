package org.enso.interpreter.instrument.job

import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.slf4j.LoggerFactory
import com.oracle.truffle.api.exception.AbstractTruffleException
import com.oracle.truffle.api.source.SourceSection
import org.enso.interpreter.instrument.{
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
import org.enso.interpreter.runtime.Module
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
import org.enso.polyglot.debugger.{ExecutedVisualization, IdExecutionService}
import org.enso.compiler.core.IR
import org.enso.compiler.core.ir.{Function => IrFunction}
import org.enso.interpreter.service.CallSampler
import org.enso.polyglot.runtime.Runtime.Api

import java.io.File
import java.util.UUID
import java.util.concurrent.{
  CompletionException,
  CompletionStage,
  ExecutionException
}
import java.util.function.{Consumer, Supplier}
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters.RichOptional
import scala.util.Try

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
    env: Option[ExecutionEnvironment]
  )(implicit ctx: RuntimeContext): Unit = {

    val methodCallsCache = new MethodCallsCache

    if (callStack.isEmpty) {
      withdrawKeptAsks(contextId, executionFrame.cache)
    }
    // read before the sampler: an ask made after it is not answered by this
    // run (Note [A Selection Is Answered Once] in CallSampler)
    val callSampleAsks = ctx.contextManager.getCallSampleAsks(contextId)
    // the lambdas of the shown function only: the last frame of the stack
    val callSampler =
      if (callStack.isEmpty) createCallSampler(contextId) else null

    val onCachedMethodCallCallback: Consumer[ExpressionValue] = { value =>
      logger.trace("ON_CACHED_CALL {}", value.getExpressionId)
      sendExpressionUpdate(contextId, executionFrame.syncState, value)
    }

    val onCachedValueCallback: Consumer[ExpressionValue] = { value =>
      if (callStack.isEmpty) {
        logger.trace("ON_CACHED_VALUE {}", value.getExpressionId)
        sendExpressionUpdate(contextId, executionFrame.syncState, value)
        sendVisualizationUpdates(
          contextId,
          executionFrame.cache,
          executionFrame.syncState,
          value
        )
      }
    }

    val onComputedValueCallback: Consumer[ExpressionValue] = { value =>
      if (callStack.isEmpty && value.isProgressUpdate) {
        // Note [A Progress Report Is Not A Computed Value]
        sendExpressionUpdate(contextId, executionFrame.syncState, value)
      } else if (callStack.isEmpty) {
        logger.trace("ON_COMPUTED {}", value.getExpressionId)

        value.getValue match {
          case sentinel: PanicSentinel =>
            if (VisualizationResult.isInterruptedException(sentinel.getPanic)) {
              sendInterruptedExpressionUpdate(
                contextId,
                executionFrame.syncState,
                value
              )
              // Bail out early. Any references to this value that do not expect
              // Interrupted error will likely return `No_Such_Method` otherwise.
              throw new ThreadInterruptedException(sentinel.getPanic)
            }
          case _ =>
        }
        sendExpressionUpdate(contextId, executionFrame.syncState, value)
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
          Some(value)
        )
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
              cache.updateEnterable(call.getExpressionId, call.getCall)
              null;
            }
          )
          .toCompletableFuture
          .get()
      }

    val pendingResult = executionFrame match {
      case ExecutionFrame(
            ExecutionItem.Method(module, cons, function),
            cache,
            syncState
          ) =>
        val onExecutedVisualizationCallback: Consumer[ExecutedVisualization] = {
          executedVisualization =>
            val visualizationResult =
              Either.cond(
                executedVisualization.error() eq null,
                executedVisualization.result(),
                executedVisualization.error()
              )
            sendVisualizationUpdate(
              visualizationResult,
              contextId,
              syncState,
              executedVisualization.visualizationId(),
              executedVisualization.expressionId(),
              executedVisualization.expressionValue()
            )
        }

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
          ctx.state.expressionExecutionState,
          ctx.progressTimingCollector,
          callablesCallback,
          onComputedValueCallback,
          onCachedValueCallback,
          onExecutedVisualizationCallback,
          callSampler
        )
      case ExecutionFrame(
            ExecutionItem.CallData(expressionId, callData),
            cache,
            syncState
          ) =>
        val onExecutedVisualizationCallback: Consumer[ExecutedVisualization] = {
          executedVisualization =>
            val visualizationResult =
              Either.cond(
                executedVisualization.error() eq null,
                executedVisualization.result(),
                executedVisualization.error()
              )
            sendVisualizationUpdate(
              visualizationResult,
              contextId,
              syncState,
              executedVisualization.visualizationId(),
              executedVisualization.expressionId(),
              executedVisualization.expressionValue()
            )
        }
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
          ctx.state.expressionExecutionState,
          ctx.progressTimingCollector,
          callablesCallback,
          onComputedValueCallback,
          onCachedValueCallback,
          onExecutedVisualizationCallback,
          callSampler
        )
    }

    // ensure it is finished
    try {
      pendingResult.toCompletableFuture.get()
    } catch {
      case aborted: InterruptedException =>
        // the job was aborted: Note [Cancelling A Guest Task Interrupts It] in
        // ThreadManager
        pendingResult.toCompletableFuture.cancel(true)
        throw aborted
      case error: Throwable
          if interruptOf(error).isEmpty && !isTaskInterrupted =>
        // the calls up to the failure are still worth showing
        sendCallSampleUpdate(contextId, callSampler, callSampleAsks)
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
          executionFrame.syncState
        )
        sendCallSampleUpdate(contextId, callSampler, callSampleAsks)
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
          executeProgram(contextId, executionFrame, tail, env)
        }
    }
  }

  /** Creates the sampler of the selected lambdas' calls for an execution of
    * a context (function frames).
    *
    * @param contextId an identifier of an execution context
    * @return the sampler, or `null` if no lambda is selected
    */
  private def createCallSampler(
    contextId: Api.ContextId
  )(implicit ctx: RuntimeContext): CallSampler = {
    val selections = ctx.contextManager.getCallSamples(contextId)
    if (selections.isEmpty) {
      null
    } else {
      val unanswered = ctx.contextManager.getUnansweredCallSamples(contextId)
      // Note [Selections Are Resolved When The Run Enters The Function]
      val resolve: Supplier[java.util.List[CallSampler.Selected]] = () =>
        resolveSelections(contextId, selections).asJava
      new CallSampler(
        selections.view.mapValues(Integer.valueOf).toMap.asJava,
        unanswered.asJava,
        resolve,
        new CallSampler.Outbox {
          override def hold(): Unit = ctx.endpoint.hold()
          override def release(send: Boolean): Unit =
            ctx.endpoint.release(send)
        }
      )
    }
  }

  /** Finds the selected lambdas in the modules, and forgets the selections of
    * lambdas that are gone (Note [A Selection Ends With Its Lambda]).
    *
    * @param contextId an identifier of an execution context
    * @param selections the selections, as the run read them
    * @return the selected lambdas found
    */
  private def resolveSelections(
    contextId: Api.ContextId,
    selections: Map[UUID, Int]
  )(implicit ctx: RuntimeContext): Seq[CallSampler.Selected] = {
    {
      val lambdas = selections.keys.toSeq.flatMap { lambdaId =>
        ctx.executionService.getContext
          .findModuleByExpressionId(lambdaId)
          .toScala
          .flatMap(module =>
            // Note [A Selection Ends With Its Lambda]
            findLambda(module.getIr, lambdaId)
              .flatMap(lambda =>
                rangeOf(module, lambda).map(range =>
                  new CallSampler.Selected(
                    new IdExecutionService.SampledLambda(
                      lambdaId,
                      range.start,
                      range.length,
                      unsampledLambdas(module, lambda, selections.keySet)
                    ),
                    module,
                    hostsOf(module.getIr, lambda).asJava
                  )
                )
              )
          )
      }
      // Note [A Selection Ends With Its Lambda]
      val found    = lambdas.map(_.lambda.id).toSet
      val resolved = ctx.contextManager.getResolvedCallSamples(contextId)
      val gone = selections.filter { case (id, _) =>
        !found.contains(id) && resolved.contains(id)
      }
      if (gone.nonEmpty) {
        ctx.contextManager.removeCallSamples(contextId, gone)
      }
      ctx.contextManager.markCallSamplesResolved(contextId, found)
      lambdas
    }
  }

  /* Note [A Selection Ends With Its Lambda]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A selection names a lambda by its expression id. When an edit removes
   * the lambda, no module holds the id any more, and the selection is
   * forgotten when the context next runs: a lambda given the same id later
   * (by an id map, say) is not sampled until it is selected again. The same
   * holds when the id now names an expression that is not a lambda. Only a
   * selection whose lambda a run has found is forgotten so: a selection can
   * arrive before the id does (the IDE sends a frame's selection while the
   * project opens, and the id map that names the lambda may reach the
   * runtime later), and it is kept until a run finds the lambda. The
   * selections are read before the lookup and cleared after it, so a
   * selection sent again in between, with another call, is kept: only an
   * entry still equal to what was read is removed
   * (ExecutionContextManager.removeCallSamples).
   */

  /* Note [Selections Are Resolved When The Run Enters The Function]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The lambdas are looked up in the modules' IR when the run enters the
   * function (CallSampler.enter), not when it starts: the run that a push
   * starts does not wait for the modules to be compiled (PushContextCmd
   * does not wait for its EnsureCompiledJob), so a module can have no IR
   * when the run starts. Looked up then, a selection sent before the push
   * found no lambda and was forgotten. By the time the run enters the
   * function, the function's module is compiled.
   */

  /* Note [Sampled Ranges Are In The Runtime's Coordinates]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * An IR location is an offset into the text the module was compiled
   * from. A simple edit (a literal changed, say) patches the compiled code
   * in place and keeps the IR, so after `rate = 2` becomes `rate = 200`
   * the IR still has the old offsets of everything after it, while the
   * runtime's source sections, which the instrument compares, are shifted
   * (Module.createSection applies the patch). The sampled ranges are
   * therefore made with Module.createSection too.
   */

  /** Finds the lambda an expression id names. Other nodes can carry the same
    * id (the argument holding a lambda written as one, say), so the search is
    * for a lambda, not for the first node with the id.
    *
    * @param ir the module's IR
    * @param id the expression id
    * @return the lambda, if a lambda has the id
    */
  private def findLambda(ir: IR, id: UUID): Option[IrFunction.Lambda] = {
    var found: Option[IrFunction.Lambda] = None
    IR.preorder(
      ir,
      (node: IR) =>
        node match {
          case lambda: IrFunction.Lambda
              if found.isEmpty && lambda.getExternalId.contains(id) =>
            found = Some(lambda)
          case _ =>
        }
    )
    found
  }

  /** The ids of the expressions a lambda is written in, from the method's
    * body down to the lambda (Note [A Run That Takes The Host From The Cache
    * Reports Nothing] in CallSampler). The nodes carrying the lambda's own id
    * (the argument it is written as) are left out.
    *
    * @param ir the module's IR
    * @param lambda the lambda
    * @return the ids of the expressions holding it
    */
  private def hostsOf(ir: IR, lambda: IrFunction.Lambda): Set[UUID] = {
    def pathTo(node: IR): Option[List[IR]] =
      if (node eq lambda) Some(Nil)
      else
        node.children.iterator
          .map(pathTo)
          .collectFirst { case Some(path) => node :: path }
    pathTo(ir)
      .getOrElse(Nil)
      .flatMap(_.getExternalId.toList)
      .filterNot(lambda.getExternalId.contains)
      .toSet
  }

  /** Asks for the selection of a lambda to be answered again when a
    * visualization is attached to an expression of its body that the next run
    * has to compute (Note [A Selection Is Answered Once] in CallSampler).
    *
    * @param contextId an identifier of an execution context
    * @param expressionId the visualized expression
    */
  def markSampledBodyUnanswered(
    contextId: Api.ContextId,
    expressionId: UUID
  )(implicit ctx: RuntimeContext): Unit =
    ctx.contextManager.getCallSamples(contextId).keys.foreach { lambdaId =>
      if (sampledBodyIds(lambdaId).contains(expressionId)) {
        ctx.contextManager.markCallSampleUnanswered(contextId, lambdaId)
      }
    }

  /** Takes back the asks of selections whose visualizations the frame's
    * cache can serve: every visualized expression of the lambda's body has
    * the value the answered call gave it (Note [The Sampled Call's Values Are
    * Kept] in ExecutionCallbacks). The visualizations waiting for a run get
    * it from the cache when the run ends, so the host need not run again.
    * Called by the run itself, before it reads the selections, so that the
    * cache is not read while another run writes it.
    *
    * @param contextId an identifier of an execution context
    * @param cache the cache of the frame the run shows
    */
  private def withdrawKeptAsks(
    contextId: Api.ContextId,
    cache: RuntimeCache
  )(implicit ctx: RuntimeContext): Unit = {
    val asked = ctx.contextManager.getAskedCallSamples(contextId)
    if (asked.nonEmpty) {
      val holder  = ctx.contextManager.getVisualizationHolder(contextId)
      val waiting = holder.getAllUnevaluated.map(_.expressionId).toSet
      asked.foreach { case (lambdaId, call) =>
        val visualized = sampledBodyIds(lambdaId).filter(id =>
          waiting.contains(id) || holder.find(id).nonEmpty ||
          holder.hasOneshotExpression(id)
        )
        val kept = visualized.forall(id =>
          !holder.hasOneshotExpression(id) &&
          cache.runQuery(null, _.get(id)) != null
        )
        if (kept) {
          ctx.contextManager.withdrawCallSampleAsks(contextId, lambdaId, call)
        }
      }
    }
  }

  /** The ids of the expressions in a selected lambda's body.
    *
    * @param lambdaId the lambda's id
    * @return the ids, empty if no module holds the lambda
    */
  def sampledBodyIds(
    lambdaId: UUID
  )(implicit ctx: RuntimeContext): Set[UUID] =
    ctx.executionService.getContext
      .findModuleByExpressionId(lambdaId)
      .toScala
      .flatMap(module => findLambda(module.getIr, lambdaId))
      .map(_.body.preorder().flatMap(_.getExternalId.toList).toSet)
      .getOrElse(Set())

  /** The range of an IR node in the module's current source.
    *
    * @param module the module holding the node
    * @param ir the node
    * @return its range, if it has a location still in the source
    */
  private def rangeOf(
    module: Module,
    ir: IR
  ): Option[IdExecutionService.SourceRange] =
    ir.location.flatMap { location =>
      // Note [Sampled Ranges Are In The Runtime's Coordinates]
      Option(module.createSection(location.start, location.length)).map(
        section =>
          new IdExecutionService.SourceRange(
            section.getCharIndex,
            section.getCharLength
          )
      )
    }

  /** The ranges of the lambdas written inside a sampled lambda that have no
    * selection of their own: their expressions must not report once per call
    * during the sampled call, as they report nothing without a selection.
    *
    * @param module the module holding the lambda
    * @param lambda the sampled lambda
    * @param selected the ids of the selected lambdas
    * @return the ranges of the nested lambdas that are not selected
    */
  private def unsampledLambdas(
    module: Module,
    lambda: IR,
    selected: collection.Set[UUID]
  ): java.util.List[IdExecutionService.SourceRange] = {
    val ranges = new java.util.ArrayList[IdExecutionService.SourceRange]()
    IR.preorder(
      lambda,
      (ir: IR) =>
        ir match {
          case nested: IrFunction.Lambda
              if (nested ne lambda) && !nested.getExternalId.exists(
                selected.contains
              ) =>
            rangeOf(module, nested).foreach(ranges.add)
          case _ =>
        }
    )
    ranges
  }

  /** Sends the calls of the sampled lambdas, if the execution evaluated the
    * expression of at least one of them.
    *
    * @param contextId an identifier of an execution context
    * @param callSampler the sampler of the execution, or `null`
    * @param asksAtStart the asks of the selections when the execution started
    */
  private def sendCallSampleUpdate(
    contextId: Api.ContextId,
    callSampler: CallSampler,
    asksAtStart: Map[UUID, Long]
  )(implicit ctx: RuntimeContext): Unit =
    if (callSampler != null && !callSampler.samples.isEmpty) {
      val samples = callSampler.samples.asScala.map { sample =>
        Api.CallSample(
          sample.lambdaId,
          sample.requestedCall,
          sample.totalCalls,
          sample.failedCalls,
          Option(sample.firstFailedCall).map(_.intValue),
          Option(sample.sampledCall).map(_.intValue)
        )
      }.toVector
      ctx.endpoint.sendToClient(
        Api.Response(Api.CallSampleUpdate(contextId, samples))
      )
      // Note [A Selection Is Answered Once] in CallSampler: a visualization
      // that asked during the run and is still waiting needs another run; one
      // the run has served (its value was computed after it was attached, or
      // kept) does not
      val waiting = ctx.contextManager
        .getVisualizationHolder(contextId)
        .getAllUnevaluated
        .map(_.expressionId)
        .toSet
      val stillAsked = samples
        .map(_.expressionId)
        .filter(lambdaId => sampledBodyIds(lambdaId).exists(waiting.contains))
        .toSet
      ctx.contextManager.markCallSamplesAnswered(
        contextId,
        samples
          .map(sample => sample.expressionId -> sample.requestedCall)
          .toMap,
        asksAtStart,
        stillAsked
      )
    }

  /** Runs the program.
    *
    * @param contextId an identifier of an execution context
    * @param stack a call stack
    * @param ctx a runtime context
    * @return an execution result
    */
  @throws[ExecutionException]
  final def runProgram(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    env: Option[ExecutionEnvironment]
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

    val (explicitCallOpt, localCalls) = unwind(stack, Nil, Nil)
    val executionResult: Either[Option[Api.ExecutionResult], Unit] = for {
      stackItem <-
        explicitCallOpt.toRight(
          Some(Api.ExecutionResult.Failure("Execution stack is empty.", None))
        )
      _ <-
        Try(
          executeProgram(contextId, stackItem, localCalls, env)
        ).toEither.left
          .map(onExecutionError(stackItem.item, _))
    } yield ()
    logger.trace("Execution finished: {}", executionResult)
    executionResult.fold(identity, _ => None)
  }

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
        logger.trace(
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
    val pendingDiagnostic =
      ctx.executionService.getDiagnosticOutcome(t)
    pendingDiagnostic
      .thenApply(
        _.map(d => Option(d.asInstanceOf[Api.ExecutionResult]))
          .orElse(getFailureOutcomeFromException(t))
      )
      .toCompletableFuture
      .get()
  }

  def getDiagnosticOutcome(
    t: Throwable
  )(implicit ctx: RuntimeContext): Option[Api.ExecutionResult.Diagnostic] = {
    val pendingDiagnostic = ctx.executionService.getDiagnosticOutcome(t)
    pendingDiagnostic
      .thenApply(diagnostic => {
        // Can't use `orElse` since type inferencer gets confused
        if (diagnostic.isEmpty) None
        else Some(diagnostic.get().asInstanceOf[Api.ExecutionResult.Diagnostic])
      })
      .toCompletableFuture
      .get()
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

  private def sendInterruptedExpressionUpdate(
    contextId: Api.ContextId,
    syncState: UpdatesSynchronizationState,
    value: ExpressionValue
  )(implicit ctx: RuntimeContext): Unit = {
    val expressionId = value.getExpressionId
    val methodCall   = toMethodCall(value)
    if (
      !syncState.isExpressionSync(expressionId) ||
      (methodCall.isDefined && !syncState.isMethodPointerSync(
        expressionId
      ))
    ) {
      val payload =
        Api.ExpressionUpdate.Payload.Pending(
          None,
          None,
          wasInterrupted = true
        )
      ctx.endpoint.sendToClient(
        Api.Response(
          Api.ExpressionUpdates(
            contextId,
            Set(
              Api.ExpressionUpdate(
                value.getExpressionId,
                Option(value.getType).map(toExpressionType),
                methodCall,
                value.getProfilingInfo.map { case e: ExecutionTime =>
                  Api.ProfilingInfo.ExecutionTime(e.getNanoTimeElapsed)
                }.toVector,
                value.wasCached(),
                value.isTypeChanged || value.isFunctionCallChanged,
                payload
              )
            )
          )
        )
      )

      syncState.setExpressionSync(expressionId)
      ctx.state.expressionExecutionState.setExpressionExecuted(expressionId)
      if (methodCall.isDefined) {
        syncState.setMethodPointerSync(expressionId)
      }
    }
  }

  private def sendExpressionUpdate(
    contextId: Api.ContextId,
    syncState: UpdatesSynchronizationState,
    value: ExpressionValue
  )(implicit ctx: RuntimeContext): Unit = {
    val expressionId = value.getExpressionId
    if (value.isProgressUpdate()) {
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
      val payload = value.getValue match {
        case sentinel: PanicSentinel =>
          val exceptionMsg =
            ctx.executionService
              .getExceptionMessage(sentinel.getPanic)
              .toCompletableFuture
              .get()
          Some(
            Api.ExpressionUpdate.Payload
              .Panic(
                exceptionMsg,
                ErrorResolver
                  .getStackTrace(sentinel)(ctx.executionService)
                  .flatMap(_.expressionId)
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
                ErrorResolver
                  .getStackTrace(panic)(ctx.executionService)
                  .flatMap(_.expressionId)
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
              val warnings      = Warning.fromMapToArray(warnsMap)
              val warningsCount = warnings.length
              val warning =
                if (warningsCount > 0) {
                  Try(
                    WarningPreview
                      .execute(warnings(0).getValue)
                      .toCompletableFuture
                      .get()
                  ).toEither
                    .fold(
                      error => {
                        logger.trace(
                          "Failed to execute warning preview of expression [{}].",
                          expressionId,
                          error
                        )
                        None
                      },
                      Some(_)
                    )
                } else {
                  None
                }

              Api.ExpressionUpdate.Payload.Value
                .Warnings(
                  warningsCount,
                  warning,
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
      payload.foreach { p =>
        ctx.endpoint.sendToClient(
          Api.Response(
            Api.ExpressionUpdates(
              contextId,
              Set(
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
              )
            )
          )
        )
      }

      syncState.setExpressionSync(expressionId)
      ctx.state.expressionExecutionState.setExpressionExecuted(expressionId)
      if (methodCall.isDefined) {
        syncState.setMethodPointerSync(expressionId)
      }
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
    * @param ctx the runtime context
    */
  private def processAllUnevaluatedVisualizations(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    computed: Option[ExpressionValue] = None
  )(implicit ctx: RuntimeContext): Unit = {
    val holder     = ctx.contextManager.getVisualizationHolder(contextId)
    val allPending = holder.getAllUnevaluated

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
  private def processUnevaluatedVisualization(
    contextId: Api.ContextId,
    runtimeCache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    unevaluated: UnevaluatedVisualization,
    expressionValue: AnyRef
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
          val visualization =
            try {
              UpsertVisualizationJob.updateAttachedVisualization(
                unevaluated.id,
                unevaluated.expressionId,
                unevaluated.parentExpressionId,
                evaluatedExpression.module,
                unevaluated.config,
                evaluatedExpression.callback,
                evaluatedExpression.arguments
              )
            } finally {
              val removed =
                holder.removeUnevaluated(
                  unevaluated.id,
                  unevaluated.expressionId
                )
              if (removed.isEmpty) {
                // The visualization was detached, cleanup
                holder.remove(unevaluated.id, unevaluated.expressionId)
                return
              }
            }

          executeAndSendVisualizationUpdate(
            contextId,
            runtimeCache,
            syncState,
            visualization,
            unevaluated.expressionId,
            expressionValue
          )
      }
    } catch {
      case e: Exception if isTaskInterrupted || interruptOf(e).isDefined =>
        // Note [An Interrupted Visualization Is Not A Failure]
        rethrowIfInterrupted(Some(e))
        logger.trace(
          "Processing of unevaluated visualization {} was interrupted.",
          unevaluated.id
        )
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
   * execution ends as interrupted. On a job thread, which runs no guest task, an
   * interrupt in the chain is dropped without a report, as a bare
   * `ThreadInterruptedException` already was.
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

      val makeCall = new Supplier[CompletionStage[AnyRef]] {
        override def get(): CompletionStage[AnyRef] = {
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
      val visualizationResult = pending.toCompletableFuture.get()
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
  )(implicit ctx: RuntimeContext): Unit = {
    val visualizationBytes = visualizationResultToBytes(visualizationResult)
    // Note [An Interrupted Visualization Is Not A Failure]
    visualizationBytes.left.foreach(e => rethrowIfInterrupted(Some(e)))
    visualizationBytes match {
      case Left(error) if interruptOf(error).isDefined =>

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
              .toCompletableFuture
              .get()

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
        syncState.runAndSetVisualizationSync(
          visualizationId,
          true,
          () => {
            ctx.endpoint.sendToClient(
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
          }
        )

      case Right(data) =>
        logger.trace(
          "Visualization {} for expression {} executed.",
          visualizationId,
          expressionId
        )
        syncState.runAndSetVisualizationSync(
          visualizationId,
          true,
          () => {
            ctx.endpoint.sendToClient(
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
    expressionValue: AnyRef
  )(implicit ctx: RuntimeContext): Unit = {
    val visualizationResult =
      executeVisualization(
        contextId,
        runtimeCache,
        visualization,
        expressionId,
        expressionValue
      )
    sendVisualizationUpdate(
      visualizationResult,
      contextId,
      syncState,
      visualization.id,
      expressionId,
      expressionValue
    )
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
  private def toExpressionType(typeInfo: TypeInfo): Api.ExpressionType =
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

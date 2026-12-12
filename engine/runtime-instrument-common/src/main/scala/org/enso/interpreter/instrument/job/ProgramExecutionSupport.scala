package org.enso.interpreter.instrument.job

import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.slf4j.LoggerFactory
import com.oracle.truffle.api.exception.AbstractTruffleException
import com.oracle.truffle.api.source.SourceSection
import org.enso.interpreter.instrument.{
  CacheInvalidation,
  CallSampleParams,
  InstrumentFrame,
  MethodCallsCache,
  RuntimeCache,
  StoredSample,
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
import org.enso.compiler.core.ir.{Expression, Function => IrFunction}
import org.enso.interpreter.instrument.command.RecomputeContextCmd
import org.enso.interpreter.service.CallSampleRun
import org.enso.polyglot.debugger.IdExecutionService.SamplingSession
import org.enso.polyglot.runtime.Runtime.Api

import java.io.File
import java.util.UUID
import java.util.concurrent.{
  CompletionException,
  CompletionStage,
  ExecutionException
}
import java.util.function.{Consumer, Supplier}
import scala.collection.concurrent.TrieMap
import scala.collection.mutable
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
    env: Option[ExecutionEnvironment],
    callSamples: CallSamplesOfRun
  )(implicit ctx: RuntimeContext): Unit = {

    val methodCallsCache = new MethodCallsCache

    // the selected lambdas are those of the shown function: the last frame
    val callSampleRun =
      if (callStack.isEmpty) callSamples.start() else null
    // Note [A Body Visualization Is Served From The Stored Sample]: not by
    // the regular callbacks, for the body nodes they observe too
    def isSampledBody(expressionId: UUID): Boolean =
      callSampleRun != null && callSamples.isBodyId(expressionId)

    val onCachedMethodCallCallback: Consumer[ExpressionValue] = { value =>
      logger.trace("ON_CACHED_CALL {}", value.getExpressionId)
      sendExpressionUpdate(contextId, executionFrame.syncState, value)
    }

    val onCachedValueCallback: Consumer[ExpressionValue] = { value =>
      if (callStack.isEmpty) {
        logger.trace("ON_CACHED_VALUE {}", value.getExpressionId)
        if (callSampleRun != null) {
          callSamples.onRegularEvent(callSampleRun, value.getExpressionId)
        }
        sendExpressionUpdate(contextId, executionFrame.syncState, value)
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
            isSampledBody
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
        val onExecutedVisualizationCallback =
          executedVisualizationCallback(contextId, syncState, callSampleRun)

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
          callSampleRun,
          callSamples.stillCurrent
        )
      case ExecutionFrame(
            ExecutionItem.CallData(expressionId, callData),
            cache,
            syncState
          ) =>
        val onExecutedVisualizationCallback =
          executedVisualizationCallback(contextId, syncState, callSampleRun)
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
          callSampleRun,
          callSamples.stillCurrent
        )
    }

    // ensure it is finished
    try {
      pendingResult.toCompletableFuture.get()
    } catch {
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
          isSampledBody
        )
        if (callSampleRun != null) {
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
          executeProgram(contextId, executionFrame, tail, env, callSamples)
        }
    }
  }

  /** The callback of a run's one-shot visualizations. */
  private def executedVisualizationCallback(
    contextId: Api.ContextId,
    syncState: UpdatesSynchronizationState,
    callSampleRun: CallSampleRun
  )(implicit ctx: RuntimeContext): Consumer[ExecutedVisualization] = {
    executedVisualization =>
      uncounted(callSampleRun) {
        sendVisualizationUpdate(
          Either.cond(
            executedVisualization.error() eq null,
            executedVisualization.result(),
            executedVisualization.error()
          ),
          contextId,
          syncState,
          executedVisualization.visualizationId(),
          executedVisualization.expressionId(),
          executedVisualization.expressionValue()
        )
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

  /* Note [A Run Answers The Selections It Started With]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The selected calls are a parameter of the context (SetCallSamplesCmd).
   * A run reads them once, when it starts, and answers exactly those: every
   * run that reaches its end sends one CallSamplesUpdate with one entry per
   * selection and the revision it read, before its ExecutionComplete (or
   * ExecutionFailed). A run interrupted by `executionContext/interrupt`
   * still ends with ExecutionComplete, as on develop, but sends no call
   * samples, and an aborted run sends nothing; the selection waits for the
   * next run.
   *
   * The context keeps one stored sample per selection (StoredSample); Note
   * [A Stored Sample Is Replayed Whole Or Not At All] says when a run sends
   * it again and when it makes the hosts run again.
   */

  /* Note [A Stored Sample Is Replayed Whole Or Not At All]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A lambda's calls are counted across every place that calls it. A run
   * that takes some of those hosts from the cache and evaluates others would
   * count only part of the calls (and number them anew), and a run that
   * evaluates none says nothing about the lambda. So before the run starts,
   * for each selection: if the stored sample answers it and the frame's
   * cache still holds every host it caches (the expressions holding the
   * lambda and those depending on it), the stored entry may be sent again,
   * unchanged, with its snapshot number, when the run calls the lambda zero
   * times; otherwise every host is invalidated, so the run counts every call
   * again. A `notFound` the run looked for answers its selection while the
   * id still names the same lambda (or none), so a function entered from the
   * lambda's function does not run the caller's hosts again on every run.
   * A selection change while a run goes on cannot undo the invalidation
   * (Note [A Superseded Run Writes No Cache] in ExecutionService).
   */

  /* Note [Selections Are Resolved When The Run Enters The Function]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The lambdas are looked up in the modules' IR when the run enters the
   * function (CallSampleRun.enter), not when it starts: the run that a push
   * starts does not wait for the modules to be compiled (PushContextCmd
   * does not wait for its EnsureCompiledJob), so a module can have no IR
   * when the run starts. By the time the run enters the function, the
   * function's module is compiled.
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

  /** The call samples of one run of a context (function frames).
    *
    * @param params the selections the run started with
    */
  final private class CallSamplesOfRun(
    contextId: Api.ContextId,
    params: CallSampleParams
  )(implicit ctx: RuntimeContext) {

    /** What the resolution at the function's entry found for each lambda. */
    private val found = TrieMap[UUID, ResolvedLambda]()

    /** The selections whose stored sample this run may send again (Note [A
      * Stored Sample Is Replayed Whole Or Not At All]).
      */
    private val replay = mutable.Set[UUID]()

    private var sent = false

    // Note [A Superseded Run Writes No Cache] in ExecutionService
    private val generation =
      ctx.contextManager.getCallSampleGeneration(contextId)
    private val startGeneration = generation.get()

    /** Whether no selection change has superseded this run. */
    val stillCurrent: java.util.function.BooleanSupplier = () =>
      generation.get() == startGeneration

    /** Decides, before the run, which stored samples it may send again, and
      * invalidates every host of the other selections (Note [A Stored Sample
      * Is Replayed Whole Or Not At All]).
      */
    def prepare(stack: List[InstrumentFrame]): Unit =
      if (params.selections.nonEmpty) {
        val stored = ctx.contextManager.getStoredSamples(contextId)
        val commands = params.selections.toSeq.flatMap { case (lambda, call) =>
          val now = lambdaNow(lambda)
          val hosts =
            now
              .map { case (ir, lambdaIr) => hostsOf(ir, lambdaIr) }
              .getOrElse(Set()) ++ dependentsOf(lambda)
          val replayable = stored.get(lambda).exists { sample =>
            sample.answers(call) && (sample.sample.status match {
              case Api.CallSampleStatus.NotFound() =>
                // the same lambda (or none) as when the run looked for it
                sample.seenLambda == now.map(_._2.getId)
              case _ =>
                now.exists { case (ir, _) =>
                  cachedWhole(stack, bindingHostsOf(ir, hosts))
                }
            })
          }
          if (replayable) {
            replay += lambda
            Seq()
          } else {
            RecomputeContextCmd.invalidateDependent(lambda) :+
            CacheInvalidation(
              CacheInvalidation.StackSelector.All,
              CacheInvalidation.Command.InvalidateKeys(
                hosts,
                "the call sample of a selected lambda is counted again"
              )
            )
          }
        }
        if (commands.nonEmpty) {
          CacheInvalidation.runAll(stack, commands)
          RecomputeContextCmd.sendPendingUpdates(stack, contextId, commands)
        }
      }

    /** The module IR and the lambda an id names now, if any. */
    private def lambdaNow(
      lambdaId: UUID
    ): Option[(IR, IrFunction.Lambda)] =
      ctx.executionService.getContext
        .findModuleByExpressionId(lambdaId)
        .toScala
        .flatMap(module =>
          Option(module.getIr).flatMap(ir =>
            findLambda(ir, lambdaId).map(lambda => (ir, lambda))
          )
        )

    /** Whether the top frame's cache holds every one of the given hosts. */
    private def cachedWhole(
      stack: List[InstrumentFrame],
      bindingHosts: Set[UUID]
    ): Boolean =
      stack.headOption.forall { frame =>
        frame.cache.runQuery(
          null,
          cache => bindingHosts.forall(cache.get(_) != null)
        )
      }

    /** The hosts that are the expressions of bindings: those the cache
      * keeps.
      */
    private def bindingHostsOf(ir: IR, hosts: Set[UUID]): Set[UUID] = {
      val found = Set.newBuilder[UUID]
      IR.preorder(
        ir,
        (node: IR) =>
          node match {
            case binding: Expression.Binding =>
              found ++= binding.expression.getExternalId.filter(hosts.contains)
            case _ =>
          }
      )
      found.result()
    }

    /** Whether an expression is in the body of a lambda the run samples. */
    def isBodyId(expressionId: UUID): Boolean =
      found.values.exists(_.bodyIds.contains(expressionId))

    /** The regular binding reported an expression: unless it is inside a
      * selected lambda (nested lambdas included), the continuations of the
      * sampled calls have ended (Note [The Continuation Of A Sampled Call] in
      * IdExecutionInstrument).
      */
    def onRegularEvent(run: CallSampleRun, expressionId: UUID): Unit =
      if (!found.values.exists(_.subtreeIds.contains(expressionId))) {
        run.onRegularEvent()
      }

    /** Starts observing the selected lambdas in the shown function.
      *
      * @return the run's observer, or `null` if nothing is selected
      */
    def start(): CallSampleRun =
      if (params.selections.isEmpty) null
      else {
        // Note [Selections Are Resolved When The Run Enters The Function]
        val resolve: Supplier[java.util.List[CallSampleRun.Resolved]] = () =>
          resolveSelections().asJava
        new CallSampleRun(
          params.selections.view.mapValues(Integer.valueOf).toMap.asJava,
          resolve,
          (value: ExpressionValue, trace: AnyRef) =>
            toExpressionUpdate(
              value,
              Option(trace).map(_.asInstanceOf[Seq[UUID]])
            ).orNull,
          (value: ExpressionValue) => minimalUpdate(value),
          (value: AnyRef) => capturePanicTrace(value).orNull,
          new CallSampleRun.SessionSlot {
            override def get(): SamplingSession =
              ctx.contextManager.getCallSampleSession(contextId).orNull
            override def set(session: SamplingSession): Unit = {
              val _ = ctx.contextManager
                .setCallSampleSession(contextId, Option(session))
            }
          }
        )
      }

    private def resolveSelections(): Seq[CallSampleRun.Resolved] = {
      val selected = params.selections.keySet
      found.clear()
      selected.toSeq.flatMap { lambdaId =>
        ctx.executionService.getContext
          .findModuleByExpressionId(lambdaId)
          .toScala
          .flatMap { module =>
            findLambda(module.getIr, lambdaId).flatMap { lambda =>
              rangeOf(module, lambda).map { range =>
                found.put(
                  lambdaId,
                  ResolvedLambda(
                    bodyIdsOf(lambda),
                    lambda.preorder().flatMap(_.getExternalId.toList).toSet
                  )
                )
                new CallSampleRun.Resolved(
                  lambdaId,
                  module,
                  range.start,
                  range.length,
                  unsampledLambdas(module, lambda, selected)
                )
              }
            }
          }
      }
    }

    /** Sends the run's call samples, stores them and evaluates the
      * visualizations of the sampled values.
      */
    def finish(
      run: CallSampleRun,
      cache: RuntimeCache,
      syncState: UpdatesSynchronizationState
    ): Unit = {
      sent = true
      val stored = ctx.contextManager.getStoredSamples(contextId)
      val observed =
        run.observed().asScala.map(o => o.id() -> o).toMap
      val fresh = freshSamples(run, observed)
      run.release()
      ctx.contextManager.storeSamples(contextId, fresh)
      send(fresh, stored)
      publish(fresh, stored, cache, syncState)
    }

    /** Answers the selections of a run that did not reach the shown
      * function: nothing was evaluated, and nothing looked for.
      */
    def finishUnreached(): Unit =
      if (!sent && params.selections.nonEmpty) {
        sent = true
        val fresh = params.selections.map { case (lambda, call) =>
          lambda -> StoredSample(
            entry(lambda, call, notEvaluated, 0, 0, 0),
            resolved = false,
            Map(),
            Set()
          )
        }
        ctx.contextManager.storeSamples(contextId, fresh)
        send(fresh, Map())
      }

    private val notEvaluated = Api.CallSampleStatus.NotEvaluated()

    private def entry(
      lambda: UUID,
      call: Int,
      status: Api.CallSampleStatus,
      total: Int,
      failed: Int,
      firstFailed: Int
    ): Api.CallSample =
      Api.CallSample(
        lambda,
        call,
        status,
        ctx.contextManager.nextCallSampleSnapshot(contextId),
        total,
        failed,
        Option.when(firstFailed > 0)(firstFailed),
        Vector(),
        Vector()
      )

    /** The new stored samples of the run; a selection whose stored sample
      * is sent again has none.
      */
    private def freshSamples(
      run: CallSampleRun,
      observed: Map[UUID, CallSampleRun.Observed]
    ): Map[UUID, StoredSample] =
      params.selections.flatMap { case (lambda, call) =>
        val replayed = replay.contains(lambda)
        observed.get(lambda) match {
          case None if run.entered() && replayed =>
            None
          case None if run.entered() =>
            // the shown function has no such lambda; the run looked for it
            Some(
              lambda -> StoredSample(
                entry(lambda, call, Api.CallSampleStatus.NotFound(), 0, 0, 0),
                resolved = true,
                Map(),
                Set(),
                lambdaNow(lambda).map(_._2.getId)
              )
            )
          case None =>
            Some(
              lambda -> StoredSample(
                entry(lambda, call, notEvaluated, 0, 0, 0),
                resolved = false,
                Map(),
                Set()
              )
            )
          case Some(o) =>
            val bodyIds = found.get(lambda).map(_.bodyIds).getOrElse(Set())
            def counted(status: Api.CallSampleStatus) =
              entry(
                lambda,
                call,
                status,
                o.totalCalls(),
                o.failedCalls(),
                o.firstFailedCall()
              )
            if (o.totalCalls() >= call) {
              val values = o
                .updates()
                .asScala
                .toVector
                .map(_.asInstanceOf[Api.ExpressionUpdate])
              val tailCalls = o.tailCalls().asScala
              val recorded  = o.rawValues().keySet().asScala
              val unavailable = bodyIds.toVector
                .filterNot(recorded.contains)
                .map { id =>
                  Api.UnavailableValue(
                    id,
                    if (tailCalls.contains(id))
                      Api.UnavailableReason.TailCall()
                    else Api.UnavailableReason.NotExecuted()
                  )
                }
              Some(
                lambda -> StoredSample(
                  counted(Api.CallSampleStatus.Sampled())
                    .copy(values = values, unavailable = unavailable),
                  resolved = true,
                  o.rawValues().asScala.toMap,
                  bodyIds
                )
              )
            } else if (o.totalCalls() == 0 && replayed) {
              // Note [A Stored Sample Is Replayed Whole Or Not At All]
              None
            } else {
              val status =
                if (o.totalCalls() > 0 || o.created())
                  Api.CallSampleStatus.NotReached()
                else notEvaluated
              Some(
                lambda -> StoredSample(
                  counted(status),
                  resolved = true,
                  Map(),
                  bodyIds
                )
              )
            }
        }
      }

    private def send(
      fresh: Map[UUID, StoredSample],
      stored: Map[UUID, StoredSample]
    ): Unit = {
      val samples = params.selections.toVector.flatMap { case (lambda, _) =>
        fresh.get(lambda).orElse(stored.get(lambda)).map(_.sample)
      }
      ctx.endpoint.sendToClient(
        Api.Response(
          Api.CallSamplesUpdate(contextId, params.revision, samples)
        )
      )
    }

    /** Evaluates the visualizations of the sampled body expressions: all of a
      * fresh sample's, and the ones not yet sent of a sample sent again.
      */
    private def publish(
      fresh: Map[UUID, StoredSample],
      stored: Map[UUID, StoredSample],
      cache: RuntimeCache,
      syncState: UpdatesSynchronizationState
    ): Unit =
      params.selections.keys.foreach { lambda =>
        val isFresh = fresh.contains(lambda)
        fresh.get(lambda).orElse(stored.get(lambda)).foreach { sample =>
          sample.values.foreach { case (expressionId, value) =>
            publishValue(
              contextId,
              expressionId,
              value,
              cache,
              syncState,
              all = isFresh
            )
          }
        }
      }
  }

  /** The trace of a panic, read from the stack when it is recorded; it runs
    * no guest code (Note [A Sampled Value Is Described After The Program] in
    * CallSampleRun).
    */
  private def capturePanicTrace(
    value: AnyRef
  )(implicit ctx: RuntimeContext): Option[Seq[UUID]] =
    value match {
      case _: DataflowError => None
      case panic: AbstractTruffleException =>
        Try(
          ErrorResolver
            .getStackTrace(panic)(ctx.executionService)
            .flatMap(_.expressionId)
            .toSeq
        ).toOption
      case _ => None
    }

  /** The update of a sampled value whose description failed: its type, if
    * known, and a plain value payload.
    */
  private def minimalUpdate(value: ExpressionValue): Api.ExpressionUpdate =
    Api.ExpressionUpdate(
      value.getExpressionId,
      Option(value.getType).map(toExpressionType),
      None,
      value.getProfilingInfo.map { case e: ExecutionTime =>
        Api.ProfilingInfo.ExecutionTime(e.getNanoTimeElapsed)
      }.toVector,
      false,
      false,
      Api.ExpressionUpdate.Payload.Value()
    )

  /** What the resolution of a selected lambda found.
    *
    * @param bodyIds the ids of the lambda's own body expressions
    * @param subtreeIds the ids of every expression inside the lambda, those
    *                   of the lambdas written in it included
    */
  final private case class ResolvedLambda(
    bodyIds: Set[UUID],
    subtreeIds: Set[UUID]
  )

  /** Evaluates the visualizations of a sampled body expression.
    *
    * @param all whether to evaluate all of them, or only those not sent yet
    */
  def publishValue(
    contextId: Api.ContextId,
    expressionId: UUID,
    value: AnyRef,
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState,
    all: Boolean
  )(implicit ctx: RuntimeContext): Unit = {
    ctx.contextManager
      .findVisualizationsForExpression(contextId, expressionId)
      .foreach { visualization =>
        if (all || !syncState.isVisualizationSync(visualization.id)) {
          executeAndSendVisualizationUpdate(
            contextId,
            cache,
            syncState,
            visualization,
            expressionId,
            value
          )
        }
      }
    ctx.contextManager
      .getVisualizationHolder(contextId)
      .getAllUnevaluated
      .filter(_.expressionId == expressionId)
      .foreach { unevaluated =>
        processUnevaluatedVisualization(
          contextId,
          cache,
          syncState,
          unevaluated,
          value
        )
      }
  }

  /* Note [A Body Visualization Is Served From The Stored Sample]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The values of a selected lambda's body live only in the context's stored
   * sample (StoredSample.values), never in the value cache. A visualization
   * attached to (or modified on) a body expression is evaluated from there at
   * once, with no run. When the stored sample has no value for it yet, the
   * visualization is only registered: no flyby on the host and no run, since
   * the run that answers the selection evaluates it when it publishes the
   * sample (and a sample sent again evaluates the visualizations it has not
   * served yet). The stored sample of a lambda is dropped when its call
   * changes, so a visualization never shows another call's value. The job
   * looks the stored sample up again after registering the visualization: a
   * run that stored the value in between published it before the
   * visualization was there (seen as a lost value in a test). A one-shot
   * (InFrame) visualization of a body expression fails explicitly: there is
   * no frame of the sampled call to evaluate it in.
   */

  /** What a body expression of a selected lambda has for a visualization. */
  sealed trait SampledBody

  /** The stored sample holds the expression's value. */
  final case class StoredValue(value: AnyRef) extends SampledBody

  /** The expression is in a selected lambda's body, with no value yet. */
  case object WaitsForSample extends SampledBody

  /** Whether an expression is in the body of a selected lambda of a context
    * (Note [A Body Visualization Is Served From The Stored Sample]).
    *
    * @param contextId the identifier of the execution context
    * @param expressionId the expression
    * @return what the stored sample has for it, or `None` for an expression
    *         outside every selected lambda (always, without selections)
    */
  def sampledBody(
    contextId: Api.ContextId,
    expressionId: UUID
  )(implicit ctx: RuntimeContext): Option[SampledBody] = {
    val params = ctx.contextManager.getCallSampleParams(contextId)
    if (params.selections.isEmpty) None
    else {
      val stored = ctx.contextManager.getStoredSamples(contextId).values
      stored
        .collectFirst {
          case sample if sample.values.contains(expressionId) =>
            StoredValue(sample.values(expressionId))
        }
        .orElse {
          val inBody =
            stored.exists(_.bodyIds.contains(expressionId)) ||
            params.selections.keys.exists(lambdaId =>
              cachedBodyIds(lambdaId).contains(expressionId)
            )
          Option.when(inBody)(WaitsForSample)
        }
    }
  }

  // a lambda's body ids, by lambda, for the module IR they were read from
  private val bodyIdsByLambda = TrieMap[UUID, (IR, Set[UUID])]()

  /** The body ids of a selected lambda, read from its module's current IR
    * once per IR.
    */
  private def cachedBodyIds(
    lambdaId: UUID
  )(implicit ctx: RuntimeContext): Set[UUID] =
    ctx.executionService.getContext
      .findModuleByExpressionId(lambdaId)
      .toScala
      .flatMap(module => Option(module.getIr))
      .map { ir =>
        bodyIdsByLambda.get(lambdaId) match {
          case Some((seen, ids)) if seen eq ir => ids
          case _ =>
            val ids =
              findLambda(ir, lambdaId).map(bodyIdsOf).getOrElse(Set[UUID]())
            bodyIdsByLambda.put(lambdaId, (ir, ids))
            ids
        }
      }
      .getOrElse(Set())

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
    * body down to the lambda. The nodes carrying the lambda's own id (the
    * argument it is written as) are left out.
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

  /** The ids of the expressions that depend on a lambda (a lambda bound to a
    * name is used where the name is), as `RecomputeContextCmd` finds them.
    */
  private def dependentsOf(
    lambdaId: UUID
  )(implicit ctx: RuntimeContext): Set[UUID] =
    RecomputeContextCmd
      .invalidateDependent(lambdaId)
      .map(_.command)
      .collect { case CacheInvalidation.Command.InvalidateKeys(ids, _) =>
        ids
      }
      .flatten
      .toSet - lambdaId

  /** The ids of a lambda's own body expressions: those whose innermost
    * lambda is this one, which can have a value (not the names that bindings
    * define). The bodies of the lambdas written in it belong to those
    * lambdas.
    *
    * @param lambda the lambda
    * @return the ids
    */
  private def bodyIdsOf(lambda: IrFunction.Lambda): Set[UUID] = {
    val ids = Set.newBuilder[UUID]
    def collect(ir: IR): Unit = ir match {
      case _: IrFunction.Lambda        =>
      case binding: Expression.Binding =>
        // the name a binding defines is never evaluated: it has no value
        ids ++= binding.getExternalId.toList
        collect(binding.expression)
      case _ =>
        ids ++= ir.getExternalId.toList
        ir.children.foreach(collect)
    }
    collect(lambda.body)
    ids.result() -- lambda.getExternalId.toList
  }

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
    * selection of their own: their expressions are not observed, as without
    * a selection.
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
    // Note [A Run Answers The Selections It Started With]
    val callSamples = new CallSamplesOfRun(
      contextId,
      ctx.contextManager.getCallSampleParams(contextId)
    )
    if (explicitCallOpt.isDefined) {
      callSamples.prepare(stack)
    }
    def runOnce(): Either[Option[Api.ExecutionResult], Unit] = for {
      stackItem <-
        explicitCallOpt.toRight(
          Some(Api.ExecutionResult.Failure("Execution stack is empty.", None))
        )
      _ <-
        Try(
          executeProgram(contextId, stackItem, localCalls, env, callSamples)
        ).toEither.left
          .map(onExecutionError(stackItem.item, _))
    } yield ()
    val executionResult = runOnce()
    if (executionResult.isRight) {
      // the shown function was not reached (an entered call that did not run)
      callSamples.finishUnreached()
    }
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
      toExpressionUpdate(value).foreach { update =>
        ctx.endpoint.sendToClient(
          Api.Response(Api.ExpressionUpdates(contextId, Set(update)))
        )
      }

      syncState.setExpressionSync(expressionId)
      ctx.state.expressionExecutionState.setExpressionExecuted(expressionId)
      if (methodCall.isDefined) {
        syncState.setMethodPointerSync(expressionId)
      }
    }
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
            .toCompletableFuture
            .get()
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
    computed: Option[ExpressionValue],
    skip: UUID => Boolean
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

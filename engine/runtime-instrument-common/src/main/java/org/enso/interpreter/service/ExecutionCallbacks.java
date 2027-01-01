package org.enso.interpreter.service;

import com.oracle.truffle.api.CompilerDirectives;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import org.enso.interpreter.instrument.ExpressionExecutionState;
import org.enso.interpreter.instrument.MethodCallsCache;
import org.enso.interpreter.instrument.OneshotExpression;
import org.enso.interpreter.instrument.RuntimeCache;
import org.enso.interpreter.instrument.TypeInfo;
import org.enso.interpreter.instrument.UpdatesSynchronizationState;
import org.enso.interpreter.instrument.VisualizationHolder;
import org.enso.interpreter.instrument.profiling.ExecutionTime;
import org.enso.interpreter.instrument.profiling.ProfilingInfo;
import org.enso.interpreter.instrument.telemetry.ProgressTimingCollector;
import org.enso.interpreter.node.callable.FunctionCallInstrumentationNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.callable.UnresolvedSymbol;
import org.enso.interpreter.runtime.control.ThreadInterruptedException;
import org.enso.interpreter.runtime.data.Type;
import org.enso.interpreter.runtime.data.text.Text;
import org.enso.interpreter.runtime.error.DataflowError;
import org.enso.interpreter.runtime.library.dispatch.TypeOfNode;
import org.enso.interpreter.runtime.type.Constants;
import org.enso.interpreter.service.ExecutionService.ExpressionCall;
import org.enso.interpreter.service.ExecutionService.ExpressionValue;
import org.enso.interpreter.service.ExecutionService.FunctionCallInfo;
import org.enso.polyglot.debugger.ExecutedVisualization;
import org.enso.polyglot.debugger.IdExecutionService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

final class ExecutionCallbacks implements IdExecutionService.Callbacks {

  private static final Logger LOGGER = LoggerFactory.getLogger(ExecutionCallbacks.class);

  private final VisualizationHolder visualizationHolder;
  private final UUID nextExecutionItem;
  private final RuntimeCache.Mutable cache;
  private final MethodCallsCache methodCallsCache;
  private final UpdatesSynchronizationState syncState;
  private final Map<UUID, FunctionCallInfo> calls = new HashMap<>();
  private final ExpressionExecutionState.Run expressionExecutionState;
  private final ProgressTimingCollector progressTimingCollector;
  private final Consumer<ExpressionValue> onCachedCallback;
  private final Consumer<ExpressionValue> onComputedCallback;
  private final Consumer<ExpressionCall> functionCallCallback;
  private final Consumer<ExecutedVisualization> onExecutedVisualizationCallback;
  private final Consumer<ExpressionValue> onProgressCallbackOrNull;
  private final Function<UUID, ProgramObserver.Evaluation> onEvaluationOrNull;
  private ExecutionProgressObserver progressObserver;

  /**
   * Creates callbacks instance.
   *
   * @param visualizationHolder the holder of all visualizations attached to an execution context.
   * @param nextExecutionItem the next item scheduled for execution.
   * @param cache the precomputed expression values.
   * @param methodCallsCache the storage tracking the executed updateCachedResult calls.
   * @param syncState the synchronization state of runtime updates.
   * @param expressionExecutionState the execution state for each expression.
   * @param onComputedCallback the consumer of the computed value events.
   * @param onCachedCallback the consumer of the cached value events.
   * @param functionCallCallback the consumer of function call events.
   * @param onExecutedVisualizationCallback the consumer of an executed visualization result.
   * @param onProgressCallbackOrNull the consumer of progress events
   * @param onEvaluationOrNull told of each expression that is about to be evaluated; says whether
   *     it is to be: if not, it has interrupted the task
   */
  ExecutionCallbacks(
      VisualizationHolder visualizationHolder,
      UUID nextExecutionItem,
      RuntimeCache.Mutable cache,
      MethodCallsCache methodCallsCache,
      UpdatesSynchronizationState syncState,
      ExpressionExecutionState.Run expressionExecutionState,
      ProgressTimingCollector progressTimingCollector,
      Consumer<ExpressionValue> onCachedCallback,
      Consumer<ExpressionValue> onComputedCallback,
      Consumer<ExpressionCall> functionCallCallback,
      Consumer<ExecutedVisualization> onExecutedVisualizationCallback,
      Consumer<ExpressionValue> onProgressCallbackOrNull,
      Function<UUID, ProgramObserver.Evaluation> onEvaluationOrNull) {
    this.visualizationHolder = visualizationHolder;
    this.nextExecutionItem = nextExecutionItem;
    this.cache = cache;
    this.methodCallsCache = methodCallsCache;
    this.syncState = syncState;
    this.expressionExecutionState = expressionExecutionState;
    this.progressTimingCollector = progressTimingCollector;
    this.onCachedCallback = onCachedCallback;
    this.onComputedCallback = onComputedCallback;
    this.functionCallCallback = functionCallCallback;
    this.onExecutedVisualizationCallback = onExecutedVisualizationCallback;
    this.onProgressCallbackOrNull = onProgressCallbackOrNull;
    this.onEvaluationOrNull = onEvaluationOrNull;
  }

  @Override
  public Object findCachedResult(IdExecutionService.Info info) {
    UUID nodeId = info.getId();
    Object result = getCachedResult(nodeId);

    if (result != null) {
      executeOneshotExpressions(nodeId, result, info);
    }

    // Check if we need to force re-execution for nested visualization
    var requiresReExecution = visualizationHolder.checkAndClearNestedVisualizations(nodeId);

    // When executing the call stack we need to capture the FunctionCall of the next (top) stack
    // item in the `functionCallCallback`. We allow to execute the cached `stackTop` value to be
    // able to continue the stack execution, and unwind later from the `onReturnValue` callback.
    if (result != null && !nodeId.equals(nextExecutionItem)) {
      callOnCachedCallback(nodeId, result);
      // Return null to force re-execution if nested visualization is pending
      return requiresReExecution ? null : result;
    } else {
      switch (onEvaluation(nodeId)) {
        case END -> {
          return null;
        }
        case PASS_OVER -> {
          return valueOfStopped(nodeId);
        }
        case EVALUATE -> {}
      }
      if (onProgressCallbackOrNull != null) {
        reportEvaluationProgress(nodeId);
      }
    }

    return requiresReExecution ? null : result;
  }

  @CompilerDirectives.TruffleBoundary
  private ProgramObserver.Evaluation onEvaluation(UUID nodeId) {
    return onEvaluationOrNull == null
        ? ProgramObserver.Evaluation.EVALUATE
        : onEvaluationOrNull.apply(nodeId);
  }

  /**
   * What stands for the value of an expression that is passed over. Nothing that is evaluated uses
   * it. Should something do so after all, it gets an error, and not a wrong value. But a line that
   * is no binding must not be one: an error there ends the function.
   */
  @CompilerDirectives.TruffleBoundary
  private Object valueOfStopped(UUID nodeId) {
    var context = EnsoContext.get(null);
    return cache.isBindingExpression(nodeId)
        ? DataflowError.withDefaultTrace(Text.create("The execution was stopped."), null)
        : context.getBuiltins().nothing();
  }

  @CompilerDirectives.TruffleBoundary
  private void reportEvaluationProgress(UUID nodeId) {
    if (cache.isBindingExpression(nodeId)) {
      var newObserver =
          ExecutionProgressObserver.startComputation(
              nodeId,
              (progress, msg) -> {
                CompilerDirectives.transferToInterpreter();
                var expressionValue = ExpressionValue.progress(nodeId, progress, msg);
                onProgressCallbackOrNull.accept(expressionValue);
              },
              progressTimingCollector);
      refreshObserver(newObserver);
    }
  }

  /**
   * The program has ended. If it was interrupted in a node, the progress of that one is still
   * observed, and what later nodes log on this thread would be taken for it.
   */
  void close() {
    refreshObserver(null);
  }

  private void refreshObserver(ExecutionProgressObserver newObserverOrNull) {
    var o = progressObserver;
    if (o != null) {
      try {
        o.close();
      } catch (Exception ex) {
        throw ExecutionService.raise(RuntimeException.class, ex);
      }
    }
    this.progressObserver = newObserverOrNull;
  }

  @Override
  public void updateCachedResult(IdExecutionService.Info info) {
    Object result = info.getResult();
    TypeInfo resultType = typeOf(result);
    UUID nodeId = info.getId();
    if (progressObserver instanceof ExecutionProgressObserver o && nodeId.equals(o.nodeId())) {
      refreshObserver(null);
    }

    var call = functionCallInfoById(nodeId);
    TypeInfo cachedType = cache.getType(nodeId);
    FunctionCallInfo cachedCall = cache.getCall(nodeId);
    ProfilingInfo[] profilingInfo = new ProfilingInfo[] {new ExecutionTime(info.getElapsedTime())};

    var expressionValue =
        new ExpressionValue(
            nodeId,
            result,
            resultType,
            cachedType,
            call,
            cachedCall,
            profilingInfo,
            false,
            -1.0,
            null);
    boolean isPanic = info.isPanic();
    // Panics are not cached because a panic can be fixed by changing seemingly unrelated code,
    // like imports, and the invalidation mechanism can not always track those changes and
    // appropriately invalidate all dependent expressions.
    RuntimeCache.CacheOfferResult newValueCached;
    if (!isPanic) {
      newValueCached = cache.offer(nodeId, result);
      cache.putCall(nodeId, call);
    } else {
      newValueCached = new RuntimeCache.CacheOfferResult(false, false);
    }
    cache.putType(nodeId, resultType);

    if (newValueCached.updated() || !newValueCached.canCache()) {
      // Ensure that we send updates only when we really modify cached expressions.
      // This is important for RHS when we only re-execute for subexpressions.
      // Without this condition, every time a subexpression would be executed, a visualization
      // for parent expression would be executed as well, which is undesirable (or even expensive).
      // Also send intermediate expression/visualizations updates for expressions that cannot be
      // cached as GUI/unit tests
      // appear to expect those.

      syncState.setExpressionUnsync(nodeId);
      visualizationHolder
          .find(nodeId)
          .foreach(
              visualization -> {
                syncState.setVisualizationUnsync(visualization.id());
                return null;
              });
    }
    callOnComputedCallback(expressionValue);
    executeOneshotExpressions(nodeId, result, info);
    if (isPanic) {
      // We mark the node as executed so that it is not reported as not executed call after the
      // program execution is complete. If we clear the call from the cache instead, it will mess
      // up the `typeChanged` field of the expression update.
      methodCallsCache.setExecuted(nodeId);
    }
  }

  @CompilerDirectives.TruffleBoundary
  @Override
  public Object onFunctionReturn(IdExecutionService.Info info) {
    FunctionCallInstrumentationNode.FunctionCall fnCall =
        (FunctionCallInstrumentationNode.FunctionCall) info.getResult();
    UUID nodeId = info.getId();
    calls.put(nodeId, FunctionCallInfo.fromFunctionCall(fnCall));
    functionCallCallback.accept(new ExpressionCall(nodeId, fnCall));
    // Return cached value after capturing the enterable function call in `functionCallCallback`
    Object cachedResult = cache.get(nodeId);
    if (cachedResult != null) {
      return cachedResult;
    }
    methodCallsCache.setExecuted(nodeId);
    return null;
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public Object getExecutionEnvironment(IdExecutionService.Info info) {
    return expressionExecutionState.takeExecutionEnvironment(info.getId());
  }

  @CompilerDirectives.TruffleBoundary
  private void callOnComputedCallback(ExpressionValue expressionValue) {
    onComputedCallback.accept(expressionValue);
  }

  @CompilerDirectives.TruffleBoundary
  private void callOnCachedCallback(UUID nodeId, Object result) {
    ExpressionValue expressionValue =
        new ExpressionValue(
            nodeId,
            result,
            cache.getType(nodeId),
            typeOf(result),
            calls.get(nodeId),
            cache.getCall(nodeId),
            new ProfilingInfo[] {ExecutionTime.empty()},
            true,
            -1.0,
            null);

    onCachedCallback.accept(expressionValue);
  }

  /**
   * Runs the code of the run that is not the program's own (a one-shot visualization) so that calls
   * of the sampled lambdas it makes are not counted (Note [Visualization Code Is Not Counted] in
   * CallSampleRun).
   *
   * @param uncounted runs an action uncounted
   */
  void runUncountedWith(Consumer<Runnable> uncounted) {
    this.uncounted = uncounted;
  }

  private Consumer<Runnable> uncounted = Runnable::run;

  private void executeOneshotExpressions(UUID nodeId, Object result, IdExecutionService.Info info) {
    // one at a time, so that what an interrupt stops short of is still waiting
    OneshotExpression oneshotExpression;
    while ((oneshotExpression = takeOneshotExpression(nodeId)) != null) {
      executeOneshotExpression(oneshotExpression, nodeId, result, info);
    }
  }

  /** Evaluates and answers a one-shot expression. If only that is interrupted, the run goes on. */
  private void executeOneshotExpression(
      OneshotExpression oneshotExpression,
      UUID nodeId,
      Object result,
      IdExecutionService.Info info) {
    try {
      oneshotExpression
          .evaluation()
          .run(() -> evaluateOneshotExpression(oneshotExpression, nodeId, result, info));
    } catch (ThreadInterruptedException interrupt) {
      if (EnsoContext.get(null).getThreadManager().isInterrupted()) {
        throw interrupt;
      }
    }
  }

  private void evaluateOneshotExpression(
      OneshotExpression oneshotExpression,
      UUID nodeId,
      Object result,
      IdExecutionService.Info info) {
    Object[] visualizationResult = {null};
    Throwable[] visualizationError = {null};
    // the evaluation itself is not the program's: its calls are not counted
    uncounted.accept(
        () -> {
          try {
            visualizationResult[0] = info.eval(oneshotExpression.expression());
          } catch (Throwable error) {
            // a stack overflow too: the request has been taken and needs its answer
            visualizationError[0] = error;
          }
        });

    ExecutedVisualization executedVisualization =
        new ExecutedVisualization(
            visualizationResult[0], visualizationError[0], oneshotExpression.id(), nodeId, result);
    callOnExecutedVisualizationCallback(executedVisualization);
    // Truffle lets only an unwind and a ThreadDeath out of an event node and drops the rest, and a
    // node whose cached value it was then runs again (Note on tail calls in IdExecutionInstrument)
    if (visualizationError[0] instanceof ThreadDeath cancelled) {
      throw cancelled;
    }
    if (visualizationError[0] instanceof Error error && !(error instanceof StackOverflowError)) {
      logError(nodeId, error);
    }
  }

  @CompilerDirectives.TruffleBoundary
  private static void logError(UUID nodeId, Error error) {
    LOGGER.error("A one-shot expression of node {} failed", nodeId, error);
  }

  @CompilerDirectives.TruffleBoundary
  private void callOnExecutedVisualizationCallback(ExecutedVisualization executedVisualization) {
    onExecutedVisualizationCallback.accept(executedVisualization);
  }

  @CompilerDirectives.TruffleBoundary
  private Object getCachedResult(UUID nodeId) {
    return cache.get(nodeId);
  }

  @CompilerDirectives.TruffleBoundary
  private OneshotExpression takeOneshotExpression(UUID nodeId) {
    return visualizationHolder.takeOneshotExpression(nodeId);
  }

  @CompilerDirectives.TruffleBoundary
  private FunctionCallInfo functionCallInfoById(UUID nodeId) {
    return calls.get(nodeId);
  }

  static TypeInfo typeOf(Object value) {
    if (value instanceof UnresolvedSymbol) {
      return TypeInfo.ofType(Constants.UNRESOLVED_SYMBOL);
    }

    if (value != null) {
      final TypeOfNode typeOfNode = TypeOfNode.getUncached();
      final Type[] publicTypes = typeOfNode.findAllTypesOrNull(value, false);

      if (publicTypes != null) {
        final Type[] allTypes = typeOfNode.findAllTypesOrNull(value, true);
        assert Arrays.equals(publicTypes, Arrays.copyOfRange(allTypes, 0, publicTypes.length));
        final Type[] hiddenTypes =
            Arrays.copyOfRange(allTypes, publicTypes.length, allTypes.length);

        final String[] publicTypeNames = new String[publicTypes.length];
        for (var i = 0; i < publicTypes.length; i++) {
          publicTypeNames[i] = getTypeQualifiedName(publicTypes[i]);
        }
        final String[] hiddenTypeNames = new String[hiddenTypes.length];
        for (var i = 0; i < hiddenTypeNames.length; i++) {
          hiddenTypeNames[i] = getTypeQualifiedName(hiddenTypes[i]);
        }

        return new TypeInfo(publicTypeNames, hiddenTypeNames);
      }
    }

    return null;
  }

  @CompilerDirectives.TruffleBoundary
  private static String getTypeQualifiedName(Type t) {
    return t.getQualifiedName().toString();
  }
}

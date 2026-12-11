package org.enso.interpreter.service;

import com.oracle.truffle.api.CompilerDirectives;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Predicate;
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
import org.enso.interpreter.runtime.callable.UnresolvedSymbol;
import org.enso.interpreter.runtime.data.Type;
import org.enso.interpreter.runtime.library.dispatch.TypeOfNode;
import org.enso.interpreter.runtime.type.Constants;
import org.enso.interpreter.service.ExecutionService.ExpressionCall;
import org.enso.interpreter.service.ExecutionService.ExpressionValue;
import org.enso.interpreter.service.ExecutionService.FunctionCallInfo;
import org.enso.polyglot.debugger.ExecutedVisualization;
import org.enso.polyglot.debugger.IdExecutionService;

final class ExecutionCallbacks implements IdExecutionService.Callbacks {

  private final VisualizationHolder visualizationHolder;
  private final UUID nextExecutionItem;
  private final RuntimeCache.Mutable cache;
  private final MethodCallsCache methodCallsCache;
  private final UpdatesSynchronizationState syncState;
  private final Map<UUID, FunctionCallInfo> calls = new HashMap<>();
  private final ExpressionExecutionState expressionExecutionState;
  private final ProgressTimingCollector progressTimingCollector;
  private final Consumer<ExpressionValue> onCachedCallback;
  private final Consumer<ExpressionValue> onComputedCallback;
  private final Consumer<ExpressionCall> functionCallCallback;
  private final Consumer<ExecutedVisualization> onExecutedVisualizationCallback;
  private final Consumer<ExpressionValue> onProgressCallbackOrNull;
  private ExecutionProgressObserver progressObserver;
  private final Map<UUID, Object> savedNodeExecutionEnvironment;
  private final CallSampler callSamplerOrNull;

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
   * @param callSamplerOrNull the sampler of the lambdas' calls, if any lambda is sampled
   */
  ExecutionCallbacks(
      VisualizationHolder visualizationHolder,
      UUID nextExecutionItem,
      RuntimeCache.Mutable cache,
      MethodCallsCache methodCallsCache,
      UpdatesSynchronizationState syncState,
      ExpressionExecutionState expressionExecutionState,
      ProgressTimingCollector progressTimingCollector,
      Consumer<ExpressionValue> onCachedCallback,
      Consumer<ExpressionValue> onComputedCallback,
      Consumer<ExpressionCall> functionCallCallback,
      Consumer<ExecutedVisualization> onExecutedVisualizationCallback,
      Consumer<ExpressionValue> onProgressCallbackOrNull,
      CallSampler callSamplerOrNull) {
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
    this.savedNodeExecutionEnvironment = new HashMap<>();
    this.callSamplerOrNull = callSamplerOrNull;
  }

  @Override
  public Object findCachedResult(IdExecutionService.Info info) {
    UUID nodeId = info.getId();
    if (callSamplerOrNull != null && (info.isInSampledLambda() || isInSampledCall())) {
      // Note [No Cached Values In A Sampled Lambda]
      return null;
    }
    // Note [A Selection Is Answered Once]
    Object result = mayAnswerFromCache(nodeId) ? getCachedResult(nodeId) : null;
    if (result != null && callSamplerOrNull != null) {
      onCachedLambda(nodeId);
    }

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
      return answeredFromCache(nodeId, requiresReExecution ? null : result);
    } else {
      if (onProgressCallbackOrNull != null) {
        reportEvaluationProgress(nodeId);
      }
    }

    return answeredFromCache(nodeId, requiresReExecution ? null : result);
  }

  /**
   * Tells the sampler that the cache answered an expression (Note [A Run That Takes The Host From
   * The Cache Reports Nothing] in CallSampler).
   *
   * @param nodeId the expression's id
   * @param answer the value the cache answered with, or {@code null} if the expression runs
   * @return the answer
   */
  private Object answeredFromCache(UUID nodeId, Object answer) {
    if (answer != null && callSamplerOrNull != null) {
      onAnsweredFromCache(nodeId);
    }
    return answer;
  }

  @CompilerDirectives.TruffleBoundary
  private void onAnsweredFromCache(UUID nodeId) {
    callSamplerOrNull.onAnsweredFromCache(nodeId);
  }

  @CompilerDirectives.TruffleBoundary
  private boolean mayAnswerFromCache(UUID nodeId) {
    return callSamplerOrNull == null || callSamplerOrNull.mayAnswerFromCache(nodeId);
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

  /* Note [No Cached Values In A Sampled Lambda]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The expressions of a lambda's body run once per call, but the cache keys
   * values by expression id only. A binding in a lambda's body is a cache
   * preference whenever CachePreferenceAnalysis reaches the lambda: it does
   * for a lambda bound to a name (`f = item-> ...`), though not for one passed
   * as a call's argument after the first. The cache would then answer every
   * call after the sampled one with the sampled call's value (seen:
   * `[26.0, 26.0, 26.0]` for `[26.0, 17, 41]`), and a later execution with
   * the value of the call sampled before; nothing invalidates them when the
   * lambda's input changes, since a lambda's parameter has no dependency on
   * that input. So nothing is answered from the cache while a call of a
   * sampled lambda runs, nor ever for a node of a sampled lambda's body
   * (Info.isInSampledLambda), whenever it runs: such a node is observed only
   * because of the selection (without one an inline lambda's body is not
   * instrumented at all), so it always computes, as it would without a
   * selection. That covers the body's code that runs after its call has
   * ended: a suspended argument forced later, say.
   *
   * Such late code belongs to no counted call, so its values are not
   * reported either; only the lambda expression itself reports outside the
   * calls (it is evaluated where the lambda is written).
   */

  @CompilerDirectives.TruffleBoundary
  private boolean isInSampledCall() {
    return callSamplerOrNull.inCall();
  }

  @CompilerDirectives.TruffleBoundary
  private void onCachedLambda(UUID nodeId) {
    if (callSamplerOrNull.isSampledLambda(nodeId)) {
      callSamplerOrNull.onLambdaCreated(nodeId);
    }
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public void onLambdaEnter(UUID lambdaId) {
    if (callSamplerOrNull != null) {
      callSamplerOrNull.onLambdaEnter(lambdaId);
    }
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public boolean isReporting() {
    return callSamplerOrNull == null || callSamplerOrNull.isReporting();
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public int candidateCall() {
    return callSamplerOrNull == null ? 0 : callSamplerOrNull.candidateCall();
  }

  @Override
  public void setCandidateValues(IdExecutionService.CandidateValues values) {
    if (callSamplerOrNull != null) {
      // Note [A Candidate Call Records Its Values] in CallSampler: the values are taken now, the
      // reports run when the candidate is sent
      callSamplerOrNull.setCandidateValues(
          call -> {
            var recorded = values.valuesOf(call);
            if (recorded.isEmpty()) {
              return null;
            }
            return () -> recorded.forEach(this::reportCandidateValue);
          });
    }
  }

  /**
   * Reports a value a kept candidate call recorded, as the expression would have reported it.
   *
   * @param info the recorded value
   */
  private void reportCandidateValue(IdExecutionService.Info info) {
    if (info.getResult() instanceof FunctionCallInstrumentationNode.FunctionCall) {
      onFunctionReturn(info);
    } else {
      updateCachedResultNow(info, true, functionCallInfoById(info.getId()));
    }
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public boolean runsTailCallInPlace(UUID targetLambdaOrNull, boolean reportsValue) {
    return callSamplerOrNull == null
        || callSamplerOrNull.runsTailCallInPlace(targetLambdaOrNull, reportsValue);
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public void onLambdaExit(UUID lambdaId, boolean failed) {
    if (callSamplerOrNull != null) {
      callSamplerOrNull.onLambdaExit(lambdaId, failed);
    }
  }

  @Override
  public void updateCachedResult(IdExecutionService.Info info) {
    if (callSamplerOrNull != null) {
      reportSampled(info);
    } else {
      updateCachedResultNow(info, false, functionCallInfoById(info.getId()));
    }
  }

  @CompilerDirectives.TruffleBoundary
  private void reportSampled(IdExecutionService.Info info) {
    var nodeId = info.getId();
    var isLambda = callSamplerOrNull.isSampledLambda(nodeId);
    if (isLambda) {
      callSamplerOrNull.onLambdaCreated(nodeId);
    }
    var inCall = callSamplerOrNull.inCall();
    if (info.isInSampledLambda() && !inCall && !isLambda) {
      // Note [No Cached Values In A Sampled Lambda]: the body's code after its call
      return;
    }
    // the metadata as observed now: a deferred report runs after the expression may have run again
    var call = functionCallInfoById(nodeId);
    // the sampled call may differ from the one before: its values are always sent
    callSamplerOrNull.report(() -> updateCachedResultNow(info, inCall, call));
  }

  /**
   * Updates the cache with a computed value and reports it.
   *
   * @param info the computed value
   * @param alwaysSend whether to send the value even when the cache already had one, as for the
   *     values of a sampled call
   * @param call the function call the expression made when the value was computed, or {@code null}
   */
  private void updateCachedResultNow(
      IdExecutionService.Info info, boolean alwaysSend, FunctionCallInfo call) {
    Object result = info.getResult();
    TypeInfo resultType = typeOf(result);
    UUID nodeId = info.getId();

    if (progressObserver instanceof ExecutionProgressObserver o && nodeId.equals(o.nodeId())) {
      refreshObserver(null);
    }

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
      if (!info.isInSampledLambda()) {
        // Note [A Sampled Body Holds No Method Calls Of The Frame]
        cache.putCall(nodeId, call);
      } else if (alwaysSend) {
        // Note [The Sampled Call's Values Are Kept]
        cache.retain(nodeId, result);
      }
    } else {
      newValueCached = new RuntimeCache.CacheOfferResult(false, false);
    }
    cache.putType(nodeId, resultType);

    if (alwaysSend || newValueCached.updated() || !newValueCached.canCache()) {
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

  /* Note [The Sampled Call's Values Are Kept]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The cache keeps only the values of cache preferences, and the
   * expressions of a lambda's body are rarely among them, so a
   * visualization attached to a body node found no value and asked for
   * the sampled call to run again: a whole evaluation of the host (all
   * 100,000 calls of a `map`) for a value the run had just computed. The
   * values the sampled call reports are therefore kept in the frame's
   * cache. They never answer the body's expressions themselves (Note [No
   * Cached Values In A Sampled Lambda]); they serve the visualizations
   * attached after the run (UpsertVisualizationJob takes a cached value
   * at once, and a deferred one is evaluated from the cache when a run
   * ends). A new selection drops them (SetCallSampleCmd), since they
   * belong to the call selected before.
   */

  /* Note [A Sampled Body Holds No Method Calls Of The Frame]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * After a run, every expression whose method call is in the frame's cache
   * and that did not run is reported again, from the cache, so that a node
   * whose value came from the cache keeps its method pointer
   * (ProgramExecutionSupport, the `notExecuted` updates). That update has no
   * value: its payload is a plain value of the cached type. The expressions
   * of a sampled lambda's body run only in the runs that sample it, so in any
   * other run (the frame closed, the host taken from the cache) they would be
   * reported that way, with the type of whichever call ran last. When that
   * call failed the cached type is Panic, and the panic the IDE had shown on
   * the node turned into a plain value of type Panic. So their method calls
   * are not stored in the frame's cache: a body expression is reported only
   * by a run that samples its lambda, with the update the sampled call gives
   * it (which carries its own method call).
   */

  @CompilerDirectives.TruffleBoundary
  @Override
  public Object onFunctionReturn(IdExecutionService.Info info) {
    FunctionCallInstrumentationNode.FunctionCall fnCall =
        (FunctionCallInstrumentationNode.FunctionCall) info.getResult();
    UUID nodeId = info.getId();
    calls.put(nodeId, FunctionCallInfo.fromFunctionCall(fnCall));
    functionCallCallback.accept(new ExpressionCall(nodeId, fnCall));
    // Return cached value after capturing the enterable function call in `functionCallCallback`
    // Note [No Cached Values In A Sampled Lambda]
    // Note [A Selection Is Answered Once]
    Object cachedResult =
        callSamplerOrNull != null
                && (info.isInSampledLambda()
                    || callSamplerOrNull.inCall()
                    || !callSamplerOrNull.mayAnswerFromCache(nodeId))
            ? null
            : cache.get(nodeId);
    if (cachedResult != null) {
      return answeredFromCache(nodeId, cachedResult);
    }
    methodCallsCache.setExecuted(nodeId);
    return null;
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public Object getExecutionEnvironment(IdExecutionService.Info info) {
    return expressionExecutionState.getExecutionEnvironment(info.getId());
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public void updateLocalExecutionEnvironment(
      UUID uuid, Predicate<Object> shouldUpdate, Function<Object, Object> onTestSuccess) {
    var v = savedNodeExecutionEnvironment.get(uuid);
    if (shouldUpdate.test(v)) {
      var replacement = onTestSuccess.apply(v);
      if (replacement == null) {
        savedNodeExecutionEnvironment.remove(uuid);
      } else {
        savedNodeExecutionEnvironment.put(uuid, replacement);
      }
    }
  }

  @CompilerDirectives.TruffleBoundary
  private void callOnComputedCallback(ExpressionValue expressionValue) {
    // runs the attached visualizations
    runUncounted(() -> onComputedCallback.accept(expressionValue));
  }

  /**
   * Runs code that evaluates visualizations: the calls of sampled lambdas it makes are not the
   * program's (Note [Visualization Code Is Not Counted] in CallSampler).
   *
   * @param code the code
   */
  private void runUncounted(Runnable code) {
    if (callSamplerOrNull == null) {
      code.run();
    } else {
      callSamplerOrNull.runUncounted(code);
    }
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

    // runs the attached visualizations
    runUncounted(() -> onCachedCallback.accept(expressionValue));
  }

  private void executeOneshotExpressions(UUID nodeId, Object result, IdExecutionService.Info info) {
    OneshotExpression oneshotExpression = getOneshotExpression(nodeId);

    if (oneshotExpression != null) {
      Object visualizationResult = null;
      Throwable visualizationError = null;
      try {
        var expression = oneshotExpression.expression();
        var evaluated = new Object[1];
        runUncounted(() -> evaluated[0] = info.eval(expression));
        visualizationResult = evaluated[0];
      } catch (Exception exception) {
        visualizationError = exception;
      }

      ExecutedVisualization executedVisualization =
          new ExecutedVisualization(
              visualizationResult, visualizationError, oneshotExpression.id(), nodeId, result);
      callOnExecutedVisualizationCallback(executedVisualization);
    }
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
  private OneshotExpression getOneshotExpression(UUID nodeId) {
    return visualizationHolder.getOneshotExpression(nodeId);
  }

  @CompilerDirectives.TruffleBoundary
  private FunctionCallInfo functionCallInfoById(UUID nodeId) {
    return calls.get(nodeId);
  }

  private TypeInfo typeOf(Object value) {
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

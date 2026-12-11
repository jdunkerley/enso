package org.enso.interpreter.instrument.id.execution;

import com.oracle.truffle.api.CallTarget;
import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.RootCallTarget;
import com.oracle.truffle.api.Truffle;
import com.oracle.truffle.api.exception.AbstractTruffleException;
import com.oracle.truffle.api.frame.FrameInstance;
import com.oracle.truffle.api.frame.FrameInstanceVisitor;
import com.oracle.truffle.api.frame.MaterializedFrame;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.instrumentation.EventBinding;
import com.oracle.truffle.api.instrumentation.EventContext;
import com.oracle.truffle.api.instrumentation.ExecutionEventNode;
import com.oracle.truffle.api.instrumentation.ExecutionEventNodeFactory;
import com.oracle.truffle.api.instrumentation.SourceSectionFilter;
import com.oracle.truffle.api.instrumentation.StandardTags;
import com.oracle.truffle.api.instrumentation.TruffleInstrument;
import com.oracle.truffle.api.interop.InteropException;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.interop.TruffleObject;
import com.oracle.truffle.api.nodes.Node;
import com.oracle.truffle.api.nodes.RootNode;
import com.oracle.truffle.api.source.SourceSection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.enso.interpreter.node.ClosureRootNode;
import org.enso.interpreter.node.EnsoRootNode;
import org.enso.interpreter.node.ExpressionNode;
import org.enso.interpreter.node.callable.ExecuteCallNodeGen;
import org.enso.interpreter.node.callable.FunctionCallInstrumentationNode;
import org.enso.interpreter.node.expression.debug.EvalNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.Module;
import org.enso.interpreter.runtime.callable.CallerInfo;
import org.enso.interpreter.runtime.callable.UnresolvedConstructor;
import org.enso.interpreter.runtime.control.TailCallException;
import org.enso.interpreter.runtime.data.text.Text;
import org.enso.interpreter.runtime.error.DataflowError;
import org.enso.interpreter.runtime.error.PanicSentinel;
import org.enso.interpreter.runtime.instrument.Timer;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;
import org.enso.interpreter.runtime.state.GetStateNode;
import org.enso.interpreter.runtime.state.PutStateNode;
import org.enso.interpreter.runtime.tag.AvoidIdInstrumentationTag;
import org.enso.interpreter.runtime.tag.IdentifiedTag;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.polyglot.debugger.IdExecutionService.SampledLambda;

/** An instrument for getting values from AST-identified expressions. */
@TruffleInstrument.Registration(
    id = IdExecutionService.INSTRUMENT_ID,
    services = IdExecutionService.class)
public class IdExecutionInstrument extends TruffleInstrument implements IdExecutionService {

  private Env env;

  /**
   * Initializes the instrument. Substitute for a constructor, called by the Truffle framework.
   *
   * @param env the instrumentation environment
   */
  @Override
  protected void onCreate(Env env) {
    env.registerService(this);
    this.env = env;
  }

  /** Factory for creating new id event nodes. */
  private static class IdEventNodeFactory implements ExecutionEventNodeFactory {

    private final CallTarget entryCallTarget;
    private final Callbacks callbacks;
    private final Timer timer;
    private final List<SampledLambda> sampledLambdas;
    // the thread of the execution that attached the sampled binding: another context running the
    // same code at the same time must not feed this execution's sampler
    private final Thread owner;
    // the root node of each sampled lambda whose call counting node exists, by identity
    private final Map<RootNode, UUID> sampledRoots = new ConcurrentHashMap<>();
    private final EvalNode evalNode = EvalNode.build();

    /**
     * Creates a new event node factory.
     *
     * @param entryCallTarget the call target being observed.
     * @param callbacks communication with users
     * @param timer the timer for timing execution
     * @param sampledLambdas the lambdas whose calls are counted, or {@code null} for the binding of
     *     the entered function itself
     */
    IdEventNodeFactory(
        CallTarget entryCallTarget,
        Callbacks callbacks,
        Timer timer,
        List<SampledLambda> sampledLambdas) {
      this.entryCallTarget = entryCallTarget;
      this.callbacks = callbacks;
      this.timer = timer;
      this.sampledLambdas = sampledLambdas;
      this.owner = sampledLambdas == null ? null : Thread.currentThread();
    }

    /**
     * @return whether the events seen now belong to the execution that attached this binding
     */
    private boolean isOwnThread() {
      return owner == null || Thread.currentThread() == owner;
    }

    /**
     * Creates a new even node. If the event node replaces an invalidated one, it inherits its state
     * (execution environment).
     *
     * @param context the current context where this event node should get created.
     * @return a new event node wrapping a regular node
     */
    @Override
    public ExecutionEventNode create(EventContext context) {
      if (sampledLambdas != null
          && context.hasTag(StandardTags.RootTag.class)
          && !context.hasTag(IdentifiedTag.class)) {
        var node = context.getInstrumentedNode();
        var lambdaId = sampledLambdaOf(node);
        if (lambdaId == null) {
          return null;
        }
        sampledRoots.put(node.getRootNode(), lambdaId);
        return new LambdaCallEventNode(context, lambdaId);
      }
      if (sampledLambdas != null && !isInSampledBody(context.getInstrumentedSourceSection())) {
        // an expression enclosing a sampled lambda, within another inline lambda, or an
        // expression of a lambda nested in a sampled one without a selection of its own
        return null;
      }
      return new IdExecutionEventNode(context);
    }

    /**
     * Whether an expression belongs to the body of a sampled lambda: the innermost lambda in which
     * it starts, among the sampled lambdas and the lambdas nested in them, is a sampled one.
     *
     * @param section the expression's source section
     * @return whether the expression reports during the sampled calls
     */
    private boolean isInSampledBody(SourceSection section) {
      if (section == null || !section.isAvailable()) {
        return false;
      }
      var start = section.getCharIndex();
      var innermost = Integer.MAX_VALUE;
      var sampled = false;
      for (var lambda : sampledLambdas) {
        if (lambda.contains(start) && lambda.length() < innermost) {
          innermost = lambda.length();
          sampled = true;
        }
        for (var nested : lambda.unsampled()) {
          if (nested.contains(start) && nested.length() < innermost) {
            innermost = nested.length();
            sampled = false;
          }
        }
      }
      return sampled;
    }

    /**
     * Finds the sampled lambda whose body a root block is: the root node's source section starts
     * where the lambda expression does (Note [Counting The Calls Of A Sampled Lambda]).
     *
     * @param node the root block of a function
     * @return the lambda's id, or {@code null} if the function is not a sampled lambda
     */
    private UUID sampledLambdaOf(Node node) {
      var root = node.getRootNode();
      var section = root == null ? null : root.getSourceSection();
      if (section == null || !section.isAvailable()) {
        return null;
      }
      for (var lambda : sampledLambdas) {
        if (lambda.start() == section.getCharIndex()) {
          return lambda.id();
        }
      }
      return null;
    }

    /**
     * Whether a tail call leaving a sampled lambda's body runs in place (Note [A Tail Call Leaving
     * A Sampled Body]).
     *
     * @param tailCall the tail call
     * @param reportsValue whether an expression asks, to report the call's result as its value
     * @return {@code true} to run it in place, {@code false} to let it go on to the caller's loop
     */
    @CompilerDirectives.TruffleBoundary
    private boolean runsInPlace(TailCallException tailCall, boolean reportsValue) {
      if (tailCall.getWarnings() != null) {
        // only the caller's loop knows what becomes of these warnings
        return false;
      }
      var function = tailCall.getFunction();
      var target = function == null ? null : function.getCallTarget();
      // by identity: a root of another module at the same offset is not a sampled lambda
      var targetLambda =
          target instanceof RootCallTarget root ? sampledRoots.get(root.getRootNode()) : null;
      return callbacks.runsTailCallInPlace(targetLambda, reportsValue);
    }

    /**
     * Runs a tail call where it was made, as the caller's loop would have run it
     * (LoopingCallOptimiserNode): with the caller info the call carries (`Debug.eval` needs the
     * caller's frame and scope), further tail calls in a loop, and a panic leaving unchanged. A
     * tail call carrying warnings never runs in place.
     *
     * @param node the node running it
     * @param tailCallException the tail call
     * @return the call's result
     */
    @CompilerDirectives.TruffleBoundary
    private static Object runTailCall(Node node, TailCallException tailCallException) {
      var state = EnsoContext.get(node).currentState();
      var executeCall = ExecuteCallNodeGen.getUncached();
      var function = tailCallException.getFunction();
      var callerInfo = tailCallException.getCallerInfo();
      var arguments = tailCallException.getArguments();
      Object result;
      while (true) {
        try {
          result = executeCall.executeCall(null, function, callerInfo, state, arguments);
          break;
        } catch (TailCallException next) {
          // the loop drops a further tail call's warnings (RepeatedCallNode)
          function = next.getFunction();
          callerInfo = next.getCallerInfo();
          arguments = next.getArguments();
        }
      }
      return result;
    }

    /**
     * Checks if we're not inside a recursive call, i.e. the {@link #entryCallTarget} only appears
     * in the stack trace once.
     *
     * @return {@code true} if it's not a recursive call, {@code false} otherwise.
     */
    private boolean isTopFrame() {
      Object result =
          Truffle.getRuntime()
              .iterateFrames(
                  new FrameInstanceVisitor<Object>() {
                    boolean seenFirst = false;

                    @Override
                    public Object visitFrame(FrameInstance frameInstance) {
                      CallTarget ct = frameInstance.getCallTarget();
                      if (ct != entryCallTarget) {
                        return null;
                      }
                      if (seenFirst) {
                        return new Object();
                      } else {
                        seenFirst = true;
                        return null;
                      }
                    }
                  });
      return result == null;
    }

    /* Note [Counting The Calls Of A Sampled Lambda]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * A call of a lambda is one execution of its body. The compiler gives a
     * lambda's root node the lambda's own source section and makes the root's
     * body a root-tagged block (BlockNode.Root), which runs once per call
     * whatever calls the lambda (`map`, `fold`, a curried application, ...).
     * The root is found by where its section starts: for a lambda with a block
     * body the compiled section can end a character after the lambda's IR
     * location, and no other root-tagged block in the lambda's range starts
     * where the lambda does (an argument's thunk does, but has no root block).
     * A curried chain `index-> item-> body` is consolidated into one lambda
     * with the outermost lambda's id and a section from the first parameter
     * to the end of the body (LambdaConsolidate), so it is one call per body
     * execution too.
     *
     * The event node on that block reports the start and end of each call to
     * the callbacks, which count calls and decide which call's expressions
     * report values (CallSampler). Note [A Tail Call Leaving A Sampled Body]
     * says what happens when the body ends in a tail call.
     */

    /* Note [A Tail Call Leaving A Sampled Body]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * A body can end in a tail call that leaves it by a TailCallException
     * (`@Tail_Call f x`, or any call in tail position once the engine's
     * stack-depth profile has switched it to looping). The caller's loop then
     * runs the call; the lambda's own frame is gone. Sampling must not change
     * what that computes: the same result, the same panic, the same warnings,
     * and a bounded stack for a lambda that calls itself.
     *
     * There are two ways to treat it, and one rule picks between them
     * (CallSampler.runsTailCallInPlace):
     *
     * - Go on: the call ends there, as not failed, and the exception goes on
     *   to the caller's loop untouched, exactly as without a selection. This
     *   is chosen when the tail call calls a sampled lambda that is running
     *   (itself, or one that called it), or when the running call is itself a
     *   recursive call of its lambda. Recursion through the sampled lambda is
     *   then a loop again, so the stack stays bounded however many calls
     *   there are, also when the recursion goes through other functions.
     *   The price: the tail call's own work is not part of the ending call
     *   (lambdas it calls are counted in the enclosing scope, and its failure
     *   is not this call's failure), and its expression reports no value.
     *
     * - Run in place: otherwise the call still belongs to the lambda's call
     *   (the lambdas it calls are counted within it, its failure is this
     *   call's failure), so the node runs it right there, one Java frame
     *   deeper, as the caller's loop would: with the caller info it carries,
     *   further tail calls in a loop, and a panic leaving the body unchanged,
     *   so `map` still stops at the first one. The node then unwinds with the
     *   result. A tail call to a
     *   different, not running, sampled lambda (one written inside this one,
     *   say) runs in place too, so it is counted within this call.
     *
     * An identified expression of the body that makes the tail call sees the
     * exception first. It applies the same rule, except that in the sampled
     * call it always runs the call in place, to report its value: one level
     * more, once per scope. A candidate's expression that goes on reports
     * nothing.
     *
     * Whether a target is a sampled lambda is decided by its root node's
     * identity (the roots whose call counters exist), not by source offsets,
     * which would match a function of another module at the same offset.
     *
     * A tail call carrying warnings (one to a function value with warnings
     * attached) always goes on, whatever the rule above says. What becomes of
     * the warnings depends on who catches the exception: the first call
     * optimiser attaches them to the result, but the engine's loop drops those
     * of a further tail call (RepeatedCallNode, loopUntilCompletion), so a
     * lambda that itself runs as a continuation of a loop loses them. The
     * node cannot tell which of the two it is, so it leaves the exception to
     * the caller. Its expression then reports no value, also in the sampled
     * call.
     */

    /** Counts the calls of a sampled lambda: an event node on the lambda's root block. */
    private final class LambdaCallEventNode extends ExecutionEventNode {

      private final EventContext context;
      private final UUID lambdaId;

      LambdaCallEventNode(EventContext context, UUID lambdaId) {
        this.context = context;
        this.lambdaId = lambdaId;
      }

      @Override
      public void onEnter(VirtualFrame frame) {
        enter();
      }

      @Override
      public void onReturnValue(VirtualFrame frame, Object result) {
        exit(isFailure(result));
      }

      @Override
      public Object onUnwind(VirtualFrame frame, Object info) {
        return info;
      }

      @Override
      public void onReturnExceptional(VirtualFrame frame, Throwable exception) {
        // Note [A Tail Call Leaving A Sampled Body]
        if (exception instanceof TailCallException tailCall
            && isCounted()
            && runsInPlace(tailCall, false)) {
          Object result;
          try {
            result = runTailCall(this, tailCall);
          } catch (Throwable ex) {
            // a panic (or an interrupt) leaves the body unchanged
            exit(ex instanceof AbstractTruffleException);
            throw ex;
          }
          exit(isFailure(result));
          throw context.createUnwind(result);
        }
        exit(
            !(exception instanceof TailCallException)
                && exception instanceof AbstractTruffleException);
      }

      @CompilerDirectives.TruffleBoundary
      private boolean isCounted() {
        return isOwnThread() && isTopFrame();
      }

      @CompilerDirectives.TruffleBoundary
      private void enter() {
        if (isCounted()) {
          callbacks.onLambdaEnter(lambdaId);
        }
      }

      @CompilerDirectives.TruffleBoundary
      private void exit(boolean failed) {
        if (isCounted()) {
          callbacks.onLambdaExit(lambdaId, failed);
        }
      }

      private static boolean isFailure(Object result) {
        // a panic sentinel is an AbstractTruffleException
        return result instanceof DataflowError || result instanceof AbstractTruffleException;
      }
    }

    /** Implementation of {@link Info} for the instrumented {@link Node}. */
    private final class NodeInfo extends Info {

      private final UUID nodeId;
      private final Object result;
      private final long elapsedTime;
      private final MaterializedFrame materializedFrame;
      private final EnsoRootNode ensoRootNode;

      /**
       * Create a {@link NodeInfo} for the entered node.
       *
       * @param materializedFrame the execution frame
       * @param node the entered node
       */
      public NodeInfo(MaterializedFrame materializedFrame, Node node) {
        super();

        this.nodeId = getNodeId(node);
        this.result = null;
        this.elapsedTime = -1;
        this.materializedFrame = materializedFrame;
        this.ensoRootNode = (EnsoRootNode) node.getRootNode();
      }

      /**
       * Create a {@link NodeInfo} for the executed node.
       *
       * @param nodeId the id of the executed node
       * @param result the result of the node execution
       * @param elapsedTime the execution time
       * @param materializedFrame the execution frame
       * @param node the executed node
       */
      public NodeInfo(
          UUID nodeId,
          Object result,
          long elapsedTime,
          MaterializedFrame materializedFrame,
          Node node) {
        super();

        this.nodeId = nodeId;
        this.result = result;
        this.elapsedTime = elapsedTime;
        this.materializedFrame = materializedFrame;
        this.ensoRootNode = (EnsoRootNode) node.getRootNode();
      }

      @Override
      public UUID getId() {
        return nodeId;
      }

      @Override
      public Object getResult() {
        return result;
      }

      @Override
      public boolean isPanic() {
        return result instanceof AbstractTruffleException && !(result instanceof DataflowError);
      }

      @Override
      public long getElapsedTime() {
        return elapsedTime;
      }

      @Override
      public boolean isInSampledLambda() {
        // only the sampled binding observes the bodies of inline lambdas
        return sampledLambdas != null;
      }

      @Override
      public Object eval(String code) {
        CallerInfo callerInfo =
            new CallerInfo(
                materializedFrame, ensoRootNode.getLocalScope(), ensoRootNode.getModuleScope());

        return evalNode.execute(callerInfo, Text.create(code));
      }

      private static UUID getNodeId(Node node) {
        return switch (node) {
          case ExpressionNode n -> n.getId();
          case FunctionCallInstrumentationNode n -> n.getId();
          case null -> null;
          default -> null;
        };
      }
    }

    /** The execution event node class used by this instrument. */
    private class IdExecutionEventNode extends ExecutionEventNode {

      private final EventContext context;
      private long nanoTimeElapsed = 0;

      /**
       * Creates a new event node for instrumentation.
       *
       * @param context location where the node is being inserted
       */
      IdExecutionEventNode(EventContext context) {
        this.context = context;
      }

      @Override
      public Object onUnwind(VirtualFrame frame, Object info) {
        return info;
      }

      @Override
      public void onEnter(VirtualFrame frame) {
        if (isSkipped() || !isTopFrame()) {
          return;
        }

        Info info = new NodeInfo(frame.materialize(), context.getInstrumentedNode());
        Object result = callbacks.findCachedResult(info);

        if (result != null) {
          throw context.createUnwind(result);
        }
        setExecutionEnvironment(info);
        nanoTimeElapsed = timer.getTime();
      }

      /**
       * Triggered when a node (either a function call sentry or an identified expression) finishes
       * execution.
       *
       * @param frame the current execution frame.
       * @param result the result of executing the node this method was triggered for.
       */
      @Override
      public void onReturnValue(VirtualFrame frame, Object result) {
        onReturn(frame, result, true);
      }

      /* Note [A Panic Goes On Through A Sampled Body]
       * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
       * An identified expression of an entered function stops a panic: the
       * panic's sentinel becomes the expression's value, so that the nodes
       * after it still run and show it. An expression of a sampled lambda's
       * body must not: the panic has to leave the lambda as it does without
       * a selection, or sampling would change what the program does (`map`
       * stops at the first panic; with the panic stopped inside the sampled
       * call it went on to the next element). Such an expression reports
       * the panic and lets it go on.
       */

      /**
       * Reports the value of a node.
       *
       * @param frame the current execution frame
       * @param result the node's value, or a {@link PanicSentinel} for a panic
       * @param stopPanic whether a panic stops at the node, its sentinel becoming the node's value
       */
      private void onReturn(VirtualFrame frame, Object result, boolean stopPanic) {
        nanoTimeElapsed = timer.getTime() - nanoTimeElapsed;
        if (isSkipped() || !isTopFrame()) {
          return;
        }
        Node node = context.getInstrumentedNode();

        if (node instanceof FunctionCallInstrumentationNode functionCallInstrumentationNode
            && result instanceof FunctionCallInstrumentationNode.FunctionCall) {
          Info info =
              new NodeInfo(
                  functionCallInstrumentationNode.getId(),
                  result,
                  nanoTimeElapsed,
                  frame == null ? null : frame.materialize(),
                  node);
          Object cachedResult = callbacks.onFunctionReturn(info);
          if (cachedResult != null) {
            throw context.createUnwind(cachedResult);
          }
        } else if (node instanceof ExpressionNode expressionNode
            && !(result instanceof UnresolvedConstructor)) {
          Info info =
              new NodeInfo(
                  expressionNode.getId(),
                  result,
                  nanoTimeElapsed,
                  frame == null ? null : frame.materialize(),
                  node);
          callbacks.updateCachedResult(info);
          resetExecutionEnvironment(info.getId());

          if (info.isPanic() && stopPanic) {
            throw context.createUnwind(result);
          }
        } else if (node instanceof ExpressionNode expressionNode) {
          resetExecutionEnvironment(expressionNode.getId());
        }
      }

      @Override
      public void onReturnExceptional(VirtualFrame frame, Throwable exception) {
        if (isSkipped()) {
          return;
        }
        if (exception instanceof TailCallException tailCall && sampledLambdas != null) {
          // Note [A Tail Call Leaving A Sampled Body]
          if (isTopFrame() && runsInPlace(tailCall, true)) {
            // the expression's value is the tail call's result; it is not run twice
            Object result;
            try {
              result = runTailCall(this, tailCall);
            } catch (AbstractTruffleException ex) {
              // Note [A Panic Goes On Through A Sampled Body]: reported, then it goes on
              var panic =
                  ex instanceof PanicSentinel sentinel
                      ? sentinel
                      : new PanicSentinel(ex, context.getInstrumentedNode());
              onReturn(frame, panic, false);
              throw ex;
            }
            onReturnValue(frame, result);
            throw context.createUnwind(result);
          }
          // The tail call goes on to the caller's loop and the node reports nothing. The
          // execution environment set for the node in onEnter must still end with it: without a
          // selection the reset happens in onTailCallReturn's report.
          resetExecutionEnvironmentOf(context.getInstrumentedNode());
        } else if (exception instanceof TailCallException) {
          onTailCallReturn(exception);
        } else if (exception instanceof PanicSentinel) {
          // Note [A Panic Goes On Through A Sampled Body]
          onReturn(frame, exception, sampledLambdas == null);
        } else if (exception instanceof AbstractTruffleException ex) {
          onReturn(
              frame, new PanicSentinel(ex, context.getInstrumentedNode()), sampledLambdas == null);
        }
      }

      /**
       * Whether the node is in a sampled lambda's body during a call that reports nothing: it is
       * then left alone, before any stack walk or {@link NodeInfo}, as without a selection.
       *
       * @return {@code true} if the node must do nothing now
       */
      private boolean isSkipped() {
        return sampledLambdas != null && !isReporting();
      }

      @CompilerDirectives.TruffleBoundary
      private boolean isReporting() {
        return isOwnThread() && callbacks.isReporting();
      }

      @CompilerDirectives.TruffleBoundary
      private void onTailCallReturn(Throwable exception) {
        try {
          TailCallException tailCallException = (TailCallException) exception;
          var state = EnsoContext.get(this).currentState();
          FunctionCallInstrumentationNode.FunctionCall functionCall =
              new FunctionCallInstrumentationNode.FunctionCall(
                  tailCallException.getFunction(), state, tailCallException.getArguments());
          Object result = InteropLibrary.getFactory().getUncached().execute(functionCall);
          onReturnValue(null, result);
        } catch (InteropException e) {
          var ctx = EnsoContext.get(this);
          throw ctx.raiseAssertionPanic(this, null, e);
        }
      }

      private void setExecutionEnvironment(IdExecutionService.Info info) {
        ExecutionEnvironment nodeEnvironment =
            (ExecutionEnvironment) callbacks.getExecutionEnvironment(info);
        if (nodeEnvironment != null) {
          callbacks.updateLocalExecutionEnvironment(
              info.getId(),
              Objects::isNull,
              (savedEnvironment) -> {
                var old =
                    GetStateNode.getUncached()
                        .forClass(
                            ExecutionEnvironment.class, EnsoContext::getGlobalExecutionEnvironment);
                PutStateNode.getUncached()
                    .executePut(ExecutionEnvironment.class, nodeEnvironment, true);
                return old;
              });
        }
      }

      private void resetExecutionEnvironmentOf(Node node) {
        if (node instanceof FunctionCallInstrumentationNode call) {
          resetExecutionEnvironment(call.getId());
        } else if (node instanceof ExpressionNode expression) {
          resetExecutionEnvironment(expression.getId());
        }
      }

      private void resetExecutionEnvironment(UUID uuid) {
        callbacks.updateLocalExecutionEnvironment(
            uuid,
            Objects::nonNull,
            (orig) -> {
              PutStateNode.getUncached().executePut(ExecutionEnvironment.class, orig, false);
              return null;
            });
      }
    }
  }

  /**
   * Attach a new event node factory to observe identified nodes within given function.
   *
   * @param mod module that contains the code
   * @param entryCallTarget the call target being observed.
   * @param callbacks the precomputed expression values.
   * @param timer the execution timer.
   * @return a reference to the attached event node factory.
   */
  @Override
  public EventBinding<ExecutionEventNodeFactory> bind(
      TruffleObject mod, CallTarget entryCallTarget, Callbacks callbacks, Object timer) {
    var module = (Module) mod;
    var builder =
        SourceSectionFilter.newBuilder()
            .tagIs(StandardTags.ExpressionTag.class, StandardTags.CallTag.class)
            .tagIs(IdentifiedTag.class)
            .tagIsNot(AvoidIdInstrumentationTag.class)
            .sourceIs(module::isModuleSource);

    if (entryCallTarget instanceof RootCallTarget r
        && r.getRootNode() instanceof ClosureRootNode c
        && c.getSourceSection() instanceof SourceSection section
        && section != null) {
      final int firstFunctionLine = section.getStartLine();
      final int afterFunctionLine = section.getEndLine() + 1;
      builder.lineIn(SourceSectionFilter.IndexRange.between(firstFunctionLine, afterFunctionLine));
    }
    var filter = builder.build();
    var factory = new IdEventNodeFactory(entryCallTarget, callbacks, (Timer) timer, null);
    return env.getInstrumenter().attachExecutionEventFactory(filter, factory);
  }

  /**
   * Attach a new event node factory observing the bodies of sampled lambdas.
   *
   * <p>{@link #bind} leaves out the nodes tagged {@link AvoidIdInstrumentationTag}, among them
   * everything in an inline lambda. This binding takes exactly those nodes, within the sampled
   * lambdas' source ranges: the identified expressions of the bodies, the lambda expressions
   * themselves, and the root blocks that count the calls. The two bindings never instrument the
   * same node.
   *
   * @param mod module that contains the code
   * @param entryCallTarget the call target being observed.
   * @param callbacks the precomputed expression values.
   * @param timer the execution timer.
   * @param lambdas the sampled lambdas
   * @return a reference to the attached event node factory.
   */
  @Override
  public EventBinding<ExecutionEventNodeFactory> bindSampledLambdas(
      TruffleObject mod,
      CallTarget entryCallTarget,
      Callbacks callbacks,
      Object timer,
      List<SampledLambda> lambdas) {
    var module = (Module) mod;
    var ranges =
        lambdas.stream()
            .map(l -> SourceSectionFilter.IndexRange.byLength(l.start(), l.length()))
            .toArray(SourceSectionFilter.IndexRange[]::new);
    var filter =
        SourceSectionFilter.newBuilder()
            .tagIs(
                StandardTags.ExpressionTag.class,
                StandardTags.CallTag.class,
                StandardTags.RootTag.class)
            .tagIs(IdentifiedTag.class, StandardTags.RootTag.class)
            .tagIs(AvoidIdInstrumentationTag.class)
            .sourceIs(module::isModuleSource)
            .indexIn(ranges)
            .build();
    var factory = new IdEventNodeFactory(entryCallTarget, callbacks, (Timer) timer, lambdas);
    return env.getInstrumenter().attachExecutionEventFactory(filter, factory);
  }
}

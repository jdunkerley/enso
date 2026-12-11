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
import com.oracle.truffle.api.source.SourceSection;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.enso.interpreter.node.ClosureRootNode;
import org.enso.interpreter.node.EnsoRootNode;
import org.enso.interpreter.node.ExpressionNode;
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
        var lambdaId = sampledLambdaOf(context.getInstrumentedNode());
        return lambdaId == null ? null : new LambdaCallEventNode(context, lambdaId);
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
     * @param tailCall a tail call leaving a sampled lambda's body
     * @return whether it calls a sampled lambda (Note [Counting The Calls Of A Sampled Lambda])
     */
    @CompilerDirectives.TruffleBoundary
    private boolean callsSampledLambda(TailCallException tailCall) {
      var function = tailCall.getFunction();
      var target = function == null ? null : function.getCallTarget();
      return target instanceof RootCallTarget root && sampledLambdaOf(root.getRootNode()) != null;
    }

    /**
     * Runs a tail call where it was made, to learn its result.
     *
     * @param node the node running it
     * @param tailCallException the tail call
     * @return the call's result
     */
    @CompilerDirectives.TruffleBoundary
    private static Object runTailCall(Node node, TailCallException tailCallException) {
      try {
        var state = EnsoContext.get(node).currentState();
        var functionCall =
            new FunctionCallInstrumentationNode.FunctionCall(
                tailCallException.getFunction(), state, tailCallException.getArguments());
        return InteropLibrary.getFactory().getUncached().execute(functionCall);
      } catch (InteropException e) {
        var ctx = EnsoContext.get(node);
        throw ctx.raiseAssertionPanic(node, null, e);
      }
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
     * report values (CallSampler).
     *
     * A body often ends in a tail call: its last expression calls a function
     * (`row.map cell-> ...`) and leaves by a TailCallException, which the
     * caller's loop runs. Such a call still belongs to the lambda's call (the
     * lambdas it calls are counted within it, and its value is the call's
     * result), so the event node, and an identified expression of the body
     * that makes it, run it right there and go on with its result.
     *
     * A tail call into a sampled lambda (one that calls itself with
     * `@Tail_Call`, say) is different: it is a further call of that lambda,
     * so it ends the current call there, as not failed, and goes on to the
     * caller's loop as usual. Running it in place nested one Java frame per
     * call and overflowed the stack after a few thousand calls; this way
     * tail-call elimination is kept. Only the sampled call itself still runs
     * such a tail call in place, to report the value of the expression that
     * makes it: one extra level, once. A candidate call does not, so the
     * expression with which a candidate calls a sampled lambda in tail
     * position reports no value.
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
        // Note [Counting The Calls Of A Sampled Lambda]
        if (exception instanceof TailCallException tailCall
            && !callsSampledLambda(tailCall)
            && isTopFrame()) {
          Object result;
          try {
            result = runTailCall(this, tailCall);
          } catch (AbstractTruffleException ex) {
            exit(true);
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
      private void enter() {
        if (isTopFrame()) {
          callbacks.onLambdaEnter(lambdaId);
        }
      }

      @CompilerDirectives.TruffleBoundary
      private void exit(boolean failed) {
        if (isTopFrame()) {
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
          // Note [Counting The Calls Of A Sampled Lambda]
          if (!callsSampledLambda(tailCall) || isSampledCall()) {
            if (isTopFrame()) {
              // the expression's value is the tail call's result; it is not run twice
              Object result;
              try {
                result = runTailCall(this, tailCall);
              } catch (AbstractTruffleException ex) {
                result = new PanicSentinel(ex, context.getInstrumentedNode());
              }
              onReturnValue(null, result);
              throw context.createUnwind(result);
            }
          }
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
        return callbacks.isReporting();
      }

      @CompilerDirectives.TruffleBoundary
      private boolean isSampledCall() {
        return callbacks.isSampledCall();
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

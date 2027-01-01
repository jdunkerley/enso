package org.enso.interpreter.instrument.id.execution;

import com.oracle.truffle.api.CallTarget;
import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.RootCallTarget;
import com.oracle.truffle.api.Truffle;
import com.oracle.truffle.api.TruffleLogger;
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
import com.oracle.truffle.api.interop.TruffleObject;
import com.oracle.truffle.api.nodes.Node;
import com.oracle.truffle.api.nodes.RootNode;
import com.oracle.truffle.api.source.SourceSection;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.logging.Level;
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
import org.enso.interpreter.runtime.state.ExecutionEnvironmentScope;
import org.enso.interpreter.runtime.tag.AvoidIdInstrumentationTag;
import org.enso.interpreter.runtime.tag.IdentifiedTag;
import org.enso.interpreter.runtime.tag.UnidentifiedTag;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.polyglot.debugger.IdExecutionService.Counters;
import org.enso.polyglot.debugger.IdExecutionService.SampledLambda;

/** An instrument for getting values from AST-identified expressions. */
@TruffleInstrument.Registration(
    id = IdExecutionService.INSTRUMENT_ID,
    services = IdExecutionService.class)
public class IdExecutionInstrument extends TruffleInstrument implements IdExecutionService {

  private static final TruffleLogger LOGGER =
      TruffleLogger.getLogger(IdExecutionService.INSTRUMENT_ID, IdExecutionInstrument.class);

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
    // Note [A Sampling Session Keeps Both Bindings]: whether a session keeps this binding from one
    // run to the next; its nodes then observe only the thread of the run that uses it
    private final boolean kept;
    private volatile Thread owner;

    /* Note [Where The Enter Times Are Kept]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * The execution time of an expression is counted from when it was entered.
     * That time cannot be a field of the event node:
     *
     * - In a recursion the expression is entered again before it returns.
     * - Truffle makes new event nodes for an expression whose code changes, also
     *   while it runs. The first call of a function with a warning does that
     *   (InvokeCallableNode inserts the node that makes the call), and the new
     *   event node, which reports the value, was never entered.
     * - Several threads can be in one expression.
     *
     * So the binding keeps a stack of the entered expressions for each thread.
     * An expression is taken off it however it is left: with a value, a panic, a
     * tail call that goes on to the caller's loop, or an exception that is none of
     * the guest's, such as a thread interrupt or a StackOverflowError. Truffle
     * tells no event node of a ThreadDeath, which cancels a context; what it
     * leaves on the stack goes when an outer expression returns, when the session
     * stops (Note [A Sampling Session Keeps Both Bindings]), or with the binding.
     *
     * The stacks belong to the binding and are found by thread. In a ThreadLocal
     * they would belong to the thread, a worker that outlives the run, and what
     * a cancelled run left there would keep the whole run in memory: an entry
     * leads to its node, and from there to the binding and its callbacks.
     */
    private record Entered(Node node, long time, ExecutionEnvironmentScope environment) {}

    /* Note [A Node's Execution Environment Ends With It]
     * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
     * An expression can have an execution environment of its own: a node that the
     * user runs once in Live. The thread has that environment while it is in the
     * expression, and what it had before afterwards, however the expression is
     * left. It was put back where the value or the panic is reported, so an
     * interrupt, which is neither, left the guest thread in Live: every run after
     * that wrote, whatever the mode of the project (#1220).
     *
     * So what was there before is part of the entry of the expression on the
     * stack above, and taking the entry off puts it back. An expression in
     * another one, or a recursion, has its own. It happens before the value is
     * reported, so the visualizations of the node are not evaluated in the
     * environment of the node.
     *
     * What nobody tells this instrument of, such as the cancellation of a
     * context, is for ExecutionService.submitExecution: no task leaves the guest
     * thread in another environment than it found it in.
     */

    private final Map<Thread, ArrayDeque<Entered>> entered = new ConcurrentHashMap<>();

    /**
     * Puts an expression on the stack of the entered ones.
     *
     * @param node the expression
     * @param environmentOrNull the execution environment it is to be evaluated in, {@code null} for
     *     the one there is
     */
    @CompilerDirectives.TruffleBoundary
    private void enter(Node node, ExecutionEnvironment environmentOrNull) {
      var stack = entered.computeIfAbsent(Thread.currentThread(), t -> new ArrayDeque<>());
      var environment =
          environmentOrNull == null
              ? null
              : ExecutionEnvironmentScope.open(EnsoContext.get(node), environmentOrNull);
      stack.push(new Entered(node, timer.getTime(), environment));
    }

    /**
     * Takes an expression, and what is left above it, off the stack of the entered ones, and puts
     * back the execution environment there was before it.
     *
     * @param node the expression
     * @return its entry, or {@code null} if it was not entered
     */
    @CompilerDirectives.TruffleBoundary
    private Entered leave(Node node) {
      var stack = entered.get(Thread.currentThread());
      if (stack == null) {
        return null;
      }
      for (var entry : stack) {
        if (entry.node() == node) {
          Entered left;
          do {
            left = stack.pop();
            if (left.environment() != null) {
              left.environment().close();
            }
          } while (left != entry);
          if (stack.isEmpty()) {
            entered.remove(Thread.currentThread());
          }
          return entry;
        }
      }
      return null;
    }

    /** A tail call that a node runs in place (Note [An Identified Tail Call Runs In Place]). */
    private record RunningTailCall(ExecutionEventNode node, Thread thread) {}

    private final Set<RunningTailCall> runningTailCalls = ConcurrentHashMap.newKeySet();

    /**
     * Creates a new event node factory.
     *
     * @param entryCallTarget the call target being observed.
     * @param callbacks communication with users
     * @param timer the timer for timing execution
     */
    IdEventNodeFactory(CallTarget entryCallTarget, Callbacks callbacks, Timer timer) {
      this(entryCallTarget, callbacks, timer, false);
    }

    private IdEventNodeFactory(
        CallTarget entryCallTarget, Callbacks callbacks, Timer timer, boolean kept) {
      this.entryCallTarget = entryCallTarget;
      this.callbacks = callbacks;
      this.timer = timer;
      this.kept = kept;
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
      return new IdExecutionEventNode(context);
    }

    /** Implementation of {@link Info} for the instrumented {@link Node}. */
    private final class NodeInfo extends Info {

      private final UUID nodeId;
      private final Object result;
      private final long elapsedTime;
      private final MaterializedFrame materializedFrame;
      private final EnsoRootNode ensoRootNode;

      /** The event node this is the information of, which {@link #eval} evaluates under. */
      private final IdExecutionEventNode eventNode;

      /**
       * Create a {@link NodeInfo} for the entered node.
       *
       * @param materializedFrame the execution frame
       * @param node the entered node
       */
      public NodeInfo(
          IdExecutionEventNode eventNode, MaterializedFrame materializedFrame, Node node) {
        super();
        this.eventNode = eventNode;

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
          IdExecutionEventNode eventNode,
          UUID nodeId,
          Object result,
          long elapsedTime,
          MaterializedFrame materializedFrame,
          Node node) {
        super();
        this.eventNode = eventNode;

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

        return eventNode.evaluate(callerInfo, Text.create(code));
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

      /**
       * Creates a new event node for instrumentation.
       *
       * @param context location where the node is being inserted
       */
      IdExecutionEventNode(EventContext context) {
        this.context = context;
      }

      /**
       * Evaluates an expression in a frame, under a node that is part of the tree: a call made from
       * the expression has its caller in it, as stack traces ask. The node is a new one each time,
       * so that the expression and the frame are not kept.
       */
      @CompilerDirectives.TruffleBoundary
      private Object evaluate(CallerInfo callerInfo, Text code) {
        return insert(EvalNode.build()).execute(callerInfo, code);
      }

      @Override
      public Object onUnwind(VirtualFrame frame, Object info) {
        return info;
      }

      @Override
      public void onEnter(VirtualFrame frame) {
        if (isOtherRun() || !isTopFrame(entryCallTarget)) {
          return;
        }

        Info info = new NodeInfo(this, frame.materialize(), context.getInstrumentedNode());
        Object result = callbacks.findCachedResult(info);

        if (result != null) {
          throw context.createUnwind(result);
        }
        enter(
            context.getInstrumentedNode(),
            (ExecutionEnvironment) callbacks.getExecutionEnvironment(info));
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
        if (isOtherRun()) {
          return;
        }
        var leaveTime = timer.getTime();
        if (!isTopFrame(entryCallTarget)) {
          return;
        }
        Node node = context.getInstrumentedNode();
        var entry = leave(node);
        var elapsedTime = entry == null ? -1 : leaveTime - entry.time();

        if (node instanceof FunctionCallInstrumentationNode functionCallInstrumentationNode
            && result instanceof FunctionCallInstrumentationNode.FunctionCall) {
          Info info =
              new NodeInfo(
                  this,
                  functionCallInstrumentationNode.getId(),
                  result,
                  elapsedTime,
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
                  this,
                  expressionNode.getId(),
                  result,
                  elapsedTime,
                  frame == null ? null : frame.materialize(),
                  node);
          callbacks.updateCachedResult(info);

          if (info.isPanic()) {
            throw context.createUnwind(result);
          }
        }
      }

      /**
       * @return whether the node is kept by a session and the event is not the run's that uses it
       *     (Note [A Sampling Session Keeps Both Bindings]); always {@code false} for a binding
       *     made for one run
       */
      private boolean isOtherRun() {
        return kept && Thread.currentThread() != owner;
      }

      @Override
      public void onReturnExceptional(VirtualFrame frame, Throwable exception) {
        if (isOtherRun()) {
          return;
        }
        if (exception instanceof TailCallException tailCall) {
          onTailCall(frame.materialize(), tailCall);
        } else if (exception instanceof PanicSentinel) {
          onReturnValue(frame, exception);
        } else if (exception instanceof AbstractTruffleException ex) {
          onReturnValue(frame, new PanicSentinel(ex, context.getInstrumentedNode()));
        } else if (!(exception instanceof ThreadDeath) && isTopFrame(entryCallTarget)) {
          // An exception that is none of the guest's, such as a thread interrupt. The ThreadDeath
          // that comes here is Truffle's unwind of a value from the cache: `onEnter` threw it
          // before the expression was entered.
          leave(context.getInstrumentedNode());
        }
      }

      /* Note [An Identified Tail Call Runs In Place]
       * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
       * An expression in tail position can leave by a TailCallException, which
       * the caller's loop turns into the call. The expression then has no value
       * the IDE could show. So its event node makes the call itself, reports the
       * value, and unwinds with it: the expression returns the value like any
       * other, and the exception ends here. Letting the exception go on as well
       * would make the caller's loop run the call a second time, with its side
       * effects (#986).
       *
       * The call has to be the one the loop would have made: with the caller's
       * info and with the warnings of the called function. A panic of the call
       * is caught here, reported, and unwound with as a PanicSentinel, like the
       * panic of any other expression.
       *
       * Several bindings can see one event: the runs of two contexts that show
       * the same function share its code, and a run's binding is not limited to
       * the run's thread. Each reports the value, but only the first makes the
       * call; the others get its outcome from the exception (callOnce).
       *
       * Running in place takes stack, so it must not happen in every iteration
       * of a tail recursion. The exception goes on to the innermost loop, with
       * nothing reported, in a recursive call of the entered function (as for
       * every other event) and while this node already runs a call in place on
       * the same thread. That call reports the final value of the recursion. So
       * a thread has at most one call per node and binding on its stack, however
       * deep the recursion.
       *
       * Limit: an instrument cannot throw into the program. Truffle logs every
       * exception that leaves an event node, a guest exception too, and only
       * lets an unwind and a ThreadDeath through. That is why a panic is unwound
       * with as a value. An exception of the call that is not a guest exception,
       * such as a StackOverflowError or a thread interrupt, has no such value:
       * it is logged, and the tail call goes on to the caller's loop, which
       * makes the call again. An interrupted thread is interrupted again there
       * (Note [A Thread Interrupt Is Sticky] in ThreadManager).
       */

      /**
       * Makes the tail call an expression left by, and returns its value from the expression.
       *
       * @param frame the current execution frame
       * @param tailCall the call to make
       */
      @CompilerDirectives.TruffleBoundary
      private void onTailCall(MaterializedFrame frame, TailCallException tailCall) {
        var running = new RunningTailCall(this, Thread.currentThread());
        if (!isTopFrame(entryCallTarget)) {
          return;
        }
        if (runningTailCalls.contains(running)) {
          // the expression is left, with nothing to report
          leave(context.getInstrumentedNode());
          return;
        }
        Object result;
        runningTailCalls.add(running);
        try {
          result = tailCall.callOnce(frame, EnsoContext.get(this).currentState());
        } catch (PanicSentinel sentinel) {
          result = sentinel;
        } catch (AbstractTruffleException ex) {
          result = new PanicSentinel(ex, context.getInstrumentedNode());
        } catch (Throwable ex) {
          leave(context.getInstrumentedNode());
          throw ex;
        } finally {
          runningTailCalls.remove(running);
        }
        try {
          onReturnValue(frame, result);
        } catch (RuntimeException ex) {
          // The call has been made: whatever goes wrong in reporting it, the loop must not make it
          // again. An unwind and a cancellation are no RuntimeExceptions and go on.
          LOGGER.log(Level.SEVERE, "Failed to report the value of a tail call", ex);
        }
        throw context.createUnwind(result);
      }

      /**
       * Checks if we're not inside a recursive call, i.e. the {@link #entryCallTarget} only appears
       * in the stack trace once.
       *
       * @return {@code true} if it's not a recursive call, {@code false} otherwise.
       */
      private boolean isTopFrame(CallTarget entryCallTarget) {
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
    var factory = new IdEventNodeFactory(entryCallTarget, callbacks, (Timer) timer);
    return env.getInstrumenter()
        .attachExecutionEventFactory(regularFilter(module, entryCallTarget), factory);
  }

  /**
   * The filter of the regular binding ({@link #bind}).
   *
   * @param module the module that contains the code
   * @param entryCallTarget the call target being observed
   * @return the filter
   */
  private static SourceSectionFilter regularFilter(Module module, CallTarget entryCallTarget) {
    var builder =
        SourceSectionFilter.newBuilder()
            .tagIs(StandardTags.ExpressionTag.class, StandardTags.CallTag.class)
            // Not `tagIs(IdentifiedTag.class)`: see `UnidentifiedTag`.
            .tagIsNot(UnidentifiedTag.class, AvoidIdInstrumentationTag.class)
            .sourceIs(module::isModuleSource);

    if (entryCallTarget instanceof RootCallTarget r
        && r.getRootNode() instanceof ClosureRootNode c
        && c.getSourceSection() instanceof SourceSection section
        && section != null) {
      final int firstFunctionLine = section.getStartLine();
      final int afterFunctionLine = section.getEndLine() + 1;
      builder.lineIn(SourceSectionFilter.IndexRange.between(firstFunctionLine, afterFunctionLine));
    }
    return builder.build();
  }

  /* Note [A Sampling Session Keeps Both Bindings]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Attaching a binding inserts wrapper nodes into the code it observes, and
   * attaching or disposing any binding makes Truffle invalidate the probes it
   * visits again: the compiled code holding them is thrown away. A sampled
   * lambda runs once per element and is compiled into the loop that calls it
   * (`map`'s); if the regular binding is attached and disposed per run, as
   * without a selection, every run of a large map runs in the interpreter
   * again. So while a context samples lambdas, a session owned by the
   * context keeps both bindings from one run to the next: a run starts the
   * session with its callbacks and counters (on its own thread) and stops
   * it at its end; between runs, and for any other thread, the nodes do
   * nothing, and the counters hold no listener (so an idle session keeps no
   * run's values). The session is made for one function, module and set of
   * lambdas; the context closes it when they change, when it is destroyed,
   * when its stack changes, or when no lambda is selected. A session in use
   * is never disposed under its run: closing it then only refuses further
   * starts, and the run disposes it when it stops, so its regular events,
   * cache writes and per-node execution environments end as without a
   * selection. A run that finds the session in use (a superseded run still
   * going) binds for itself, as without a session.
   */

  @Override
  public SamplingSession openSamplingSession(
      TruffleObject mod,
      CallTarget entryCallTarget,
      Object timer,
      List<SampledLambda> lambdas,
      Counters counters) {
    var module = (Module) mod;
    var callbacks = new SwitchingCallbacks();
    var factory = new IdEventNodeFactory(entryCallTarget, callbacks, (Timer) timer, true);
    EventBinding<ExecutionEventNodeFactory> regular =
        env.getInstrumenter()
            .attachExecutionEventFactory(regularFilter(module, entryCallTarget), factory);
    EventBinding<ExecutionEventNodeFactory> sampling;
    try {
      sampling = bindCallSamples(mod, entryCallTarget, timer, lambdas, counters);
    } catch (RuntimeException e) {
      // no half-attached session
      regular.dispose();
      throw e;
    }
    OPEN_SAMPLING_SESSIONS.incrementAndGet();
    return new KeptSession(
        module,
        entryCallTarget,
        List.copyOf(lambdas),
        factory,
        callbacks,
        regular,
        sampling,
        counters);
  }

  /** The bindings of a sampling session (Note [A Sampling Session Keeps Both Bindings]). */
  private static final class KeptSession implements SamplingSession {
    private final Module module;
    private final CallTarget entryCallTarget;
    private final List<SampledLambda> lambdas;
    private final IdEventNodeFactory factory;
    private final SwitchingCallbacks callbacks;
    private final EventBinding<ExecutionEventNodeFactory> regular;
    private final EventBinding<ExecutionEventNodeFactory> sampling;
    private final Counters counters;
    // no further start; disposed when the run using it stops
    private boolean closed;
    private boolean disposed;

    KeptSession(
        Module module,
        CallTarget entryCallTarget,
        List<SampledLambda> lambdas,
        IdEventNodeFactory factory,
        SwitchingCallbacks callbacks,
        EventBinding<ExecutionEventNodeFactory> regular,
        EventBinding<ExecutionEventNodeFactory> sampling,
        Counters counters) {
      this.module = module;
      this.entryCallTarget = entryCallTarget;
      this.lambdas = lambdas;
      this.factory = factory;
      this.callbacks = callbacks;
      this.regular = regular;
      this.sampling = sampling;
      this.counters = counters;
    }

    @Override
    public synchronized boolean isFor(
        TruffleObject module, CallTarget entryCallTarget, List<SampledLambda> lambdas) {
      return !closed
          && this.module == module
          && this.entryCallTarget == entryCallTarget
          && this.lambdas.equals(lambdas);
    }

    @Override
    public Counters counters() {
      return counters;
    }

    @Override
    public synchronized boolean start(Callbacks runCallbacks) {
      if (closed || factory.owner != null) {
        return false;
      }
      var thread = Thread.currentThread();
      callbacks.current = runCallbacks;
      factory.owner = thread;
      counters.owner = thread;
      return true;
    }

    @Override
    public synchronized void stop() {
      if (factory.owner == Thread.currentThread()) {
        factory.owner = null;
        counters.owner = null;
        counters.listener = null;
        callbacks.current = NO_CALLBACKS;
        // what a cancelled run left (Note [Where The Enter Times Are Kept])
        factory.entered.clear();
        if (closed) {
          dispose();
        }
      }
    }

    @Override
    public synchronized void close() {
      closed = true;
      if (factory.owner == null) {
        dispose();
      }
    }

    private void dispose() {
      if (!disposed) {
        disposed = true;
        counters.listener = null;
        regular.dispose();
        sampling.dispose();
        OPEN_SAMPLING_SESSIONS.decrementAndGet();
      }
    }
  }

  /** The callbacks of a kept regular binding: those of the run that uses it. */
  private static final class SwitchingCallbacks implements Callbacks {
    private volatile Callbacks current = NO_CALLBACKS;

    @Override
    public Object findCachedResult(Info info) {
      return current.findCachedResult(info);
    }

    @Override
    public void updateCachedResult(Info info) {
      current.updateCachedResult(info);
    }

    @Override
    public Object onFunctionReturn(Info info) {
      return current.onFunctionReturn(info);
    }

    @Override
    public Object getExecutionEnvironment(Info info) {
      return current.getExecutionEnvironment(info);
    }
  }

  /** The callbacks of a kept binding between runs: its nodes never call them. */
  private static final Callbacks NO_CALLBACKS =
      new Callbacks() {
        @Override
        public Object findCachedResult(Info info) {
          return null;
        }

        @Override
        public void updateCachedResult(Info info) {}

        @Override
        public Object onFunctionReturn(Info info) {
          return null;
        }

        @Override
        public Object getExecutionEnvironment(Info info) {
          return null;
        }
      };

  /**
   * Attach the sampling binding (function frames).
   *
   * <p>{@link #bind} leaves out the nodes tagged {@link AvoidIdInstrumentationTag}, among them
   * everything in an inline lambda. This binding takes those nodes within the sampled lambdas'
   * source ranges: the identified expressions of the bodies, the lambda expressions themselves, and
   * the root blocks that count the calls. It also takes the entered function's root block, to count
   * the entered function's running calls (Note [The Entered Function's Calls Are Counted, Not
   * Looked For]); the filter therefore takes the entered function's range too, and the factory
   * leaves out every other node.
   *
   * @param mod module that contains the code
   * @param entryCallTarget the call target of the entered function
   * @param timer the execution timer
   * @param lambdas the sampled lambdas
   * @param counters their counters
   * @return the binding
   */
  @Override
  public EventBinding<ExecutionEventNodeFactory> bindCallSamples(
      TruffleObject mod,
      CallTarget entryCallTarget,
      Object timer,
      List<SampledLambda> lambdas,
      Counters counters) {
    var module = (Module) mod;
    var ranges = new ArrayList<SourceSectionFilter.IndexRange>();
    for (var lambda : lambdas) {
      ranges.add(SourceSectionFilter.IndexRange.byLength(lambda.start(), lambda.length()));
    }
    if (entryCallTarget instanceof RootCallTarget root
        && root.getRootNode().getSourceSection() instanceof SourceSection entry
        && entry.isAvailable()) {
      ranges.add(
          SourceSectionFilter.IndexRange.byLength(entry.getCharIndex(), entry.getCharLength()));
    }
    var filter =
        SourceSectionFilter.newBuilder()
            .tagIs(
                StandardTags.ExpressionTag.class,
                StandardTags.CallTag.class,
                StandardTags.RootTag.class)
            // The factory leaves out an expression without an ID. No filter can: a root block has
            // none either, and asking for the `IdentifiedTag` breaks Python (see
            // `UnidentifiedTag`).
            .sourceIs(module::isModuleSource)
            .indexIn(ranges.toArray(SourceSectionFilter.IndexRange[]::new))
            .build();
    var factory =
        new SamplingEventNodeFactory(
            entryCallTarget, (Timer) timer, List.copyOf(lambdas), counters);
    return env.getInstrumenter().attachExecutionEventFactory(filter, factory);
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
   * The event node on that block keeps the counters (IdExecutionService.
   * Counters) in plain arrays that compiled code reads and writes: how many
   * calls of the lambda run (depth), how many were counted, and at which
   * depth the sampled call runs. A body expression observes only when the
   * innermost running call of its own lambda is the sampled one: two field
   * reads otherwise (Note [A Skipped Call Costs A Field Read]). So a value
   * forced after its call, or during another lambda's call, is never filed
   * under the wrong call. A lambda written inside another sampled lambda is
   * counted only during that lambda's sampled call.
   *
   * Nothing is run in place and nothing is answered from a cache. A tail
   * call leaving the body ends the call as not failed and goes on to the
   * caller's loop; the expression that made it is reported as `tailCall`
   * (its value is not observed). A panic is recorded by each expression it
   * leaves and goes on unchanged. So a selection never changes what one
   * evaluation of the program computes, its stack or its warnings. (A
   * selection or a step does make the context run the lambda's hosts again,
   * with whatever effects they have, as any recompute does; and the values
   * are described, which can run `to_display_text`, after the program.)
   */

  /* Note [The Continuation Of A Sampled Call]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A body that ends in a call often leaves by a TailCallException, not
   * only with `@Tail_Call`: a call in tail position becomes a tail call once
   * the engine's stack-depth profile switches it to looping, and a lambda
   * body ending in `row.map inner` was seen to leave so in every call. The
   * caller's loop then runs the call right after the body has left. Nothing
   * is run in place, so the sampled call has ended when, say, `row.map`
   * calls a selected inner lambda; but those calls are the work of the
   * sampled call. So when the sampled call of a lambda ends by a tail call,
   * the lambdas written in it go on being counted (`continuing`) until the
   * lambda is called again or the program moves on: the regular binding
   * reports an expression of the entered function outside every selected
   * lambda, nested lambdas included (CallSampleRun.onRegularEvent). The
   * expression that made the tail call has no observed value (`tailCall`).
   *
   * Limit: the window is not tied to the caller's loop itself (the
   * instrument API offers no event when that loop returns, and the frame of
   * the loop has no stable identity). A closure that escapes the tail call
   * and is called before the program's next regular event is counted in the
   * sampled call: by library code inside an expression that has no id, or
   * by a library function (`closures.map c-> c 1`) applied to the result of
   * a binding that has no id, so that nothing is reported between the host
   * and that call (pinned by the test "count escaped closures invoked by a
   * library function before the next id"). In the IDE every expression has
   * an id, so the window ends as soon as the expression that returned the
   * closure completes. Tying the window to the loop would need a hook in
   * LoopingCallOptimiserNode, which is the interpreter's code, not the
   * instrument's: a callback there, even one guarded by an Assumption that
   * costs nothing while no lambda is sampled, adds a path to every tail call
   * of every program and an interpreter-to-instrument contract for one
   * limit that the IDE's ids already close; it was left out.
   */

  /* Note [A Skipped Call Costs A Field Read]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A sampled lambda runs once per element of its input; only one of its
   * calls is sampled. Its body expressions read two fields of the counters
   * in compiled code and return when the innermost running call is not the
   * sampled one. Only in the sampled call do they cross a boundary, which
   * checks the thread and the entered function's depth.
   */

  /* Note [The Entered Function's Calls Are Counted, Not Looked For]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Only what runs in the top call of the entered function is reported: a
   * recursive call of it is not what the IDE shows. The regular binding
   * walks the stack for that (isTopFrame); at about 10 microseconds per walk
   * that is too slow for a lambda called once per element. So the sampling
   * binding counts: an event node on the entered function's root block adds
   * one to entryDepth on entry and takes it off on exit (on the owner
   * thread), and an event in a sampled lambda is in the top call when at
   * most one call of the entered function is running.
   */

  /* Note [What The Sampling Binding Observes]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Most nodes of a lambda's body carry AvoidIdInstrumentationTag, so the
   * regular binding leaves them out; but not all: a lambda bound to a name
   * in a body (`inner = r-> ...`) and the suspended branches of an `if` are
   * not tagged, and the regular binding observes them as it does on develop.
   * The sampling binding takes every identified node of a selected lambda's
   * own body, tagged or not, so that the sampled call's values are complete;
   * a node both bindings observe reports through the regular callbacks as
   * without a selection, and is recorded in the sample as well. Outside the
   * selected lambdas' bodies it takes only the entered function's root
   * block.
   */

  /** The factory of the sampling binding ({@link #bindCallSamples}). */
  private static final class SamplingEventNodeFactory implements ExecutionEventNodeFactory {
    private final CallTarget entryCallTarget;
    private final Timer timer;
    private final List<SampledLambda> lambdas;
    private final Counters counters;

    SamplingEventNodeFactory(
        CallTarget entryCallTarget, Timer timer, List<SampledLambda> lambdas, Counters counters) {
      this.entryCallTarget = entryCallTarget;
      this.timer = timer;
      this.lambdas = lambdas;
      this.counters = counters;
    }

    @Override
    public ExecutionEventNode create(EventContext context) {
      var node = context.getInstrumentedNode();
      var isRootBlock =
          context.hasTag(StandardTags.RootTag.class) && !context.hasTag(IdentifiedTag.class);
      if (isRootBlock && node.getRootNode() == entryRoot()) {
        return new EntryEventNode(counters);
      }
      // Note [What The Sampling Binding Observes]
      if (isRootBlock) {
        var lambda = lambdaOfRoot(node);
        return lambda < 0 ? null : new LambdaCallEventNode(counters, lambda);
      }
      var id = nodeId(node);
      if (id == null) {
        return null;
      }
      for (var i = 0; i < lambdas.size(); i++) {
        if (lambdas.get(i).id().equals(id)) {
          return node instanceof ExpressionNode ? new CreatedEventNode(counters, i) : null;
        }
      }
      var lambda = innermostLambda(context.getInstrumentedSourceSection());
      return lambda < 0 ? null : new SampledValueNode(context, counters, timer, lambda, id);
    }

    private RootNode entryRoot() {
      return entryCallTarget instanceof RootCallTarget root ? root.getRootNode() : null;
    }

    /**
     * The sampled lambda whose body a root block is: the root's section starts where the lambda
     * does (Note [Counting The Calls Of A Sampled Lambda]).
     */
    private int lambdaOfRoot(Node node) {
      var root = node.getRootNode();
      var section = root == null ? null : root.getSourceSection();
      if (section == null || !section.isAvailable()) {
        return -1;
      }
      for (var i = 0; i < lambdas.size(); i++) {
        if (lambdas.get(i).start() == section.getCharIndex()) {
          return i;
        }
      }
      return -1;
    }

    /**
     * The sampled lambda an expression belongs to: the innermost lambda it starts in, among the
     * sampled lambdas and the unsampled lambdas nested in them, if that one is sampled.
     */
    private int innermostLambda(SourceSection section) {
      if (section == null || !section.isAvailable()) {
        return -1;
      }
      var start = section.getCharIndex();
      var innermost = Integer.MAX_VALUE;
      var found = -1;
      for (var i = 0; i < lambdas.size(); i++) {
        var lambda = lambdas.get(i);
        if (lambda.contains(start) && lambda.length() < innermost) {
          innermost = lambda.length();
          found = i;
        }
        for (var nested : lambda.unsampled()) {
          if (nested.contains(start) && nested.length() < innermost) {
            innermost = nested.length();
            found = -1;
          }
        }
      }
      return found;
    }

    private static UUID nodeId(Node node) {
      return switch (node) {
        case ExpressionNode n -> n.getId();
        case FunctionCallInstrumentationNode n -> n.getId();
        case null -> null;
        default -> null;
      };
    }
  }

  /** Counts the running calls of the entered function, on its root block. */
  private static final class EntryEventNode extends ExecutionEventNode {
    private final Counters counters;

    EntryEventNode(Counters counters) {
      this.counters = counters;
    }

    @Override
    public void onEnter(VirtualFrame frame) {
      if (Thread.currentThread() == counters.owner) {
        counters.entryDepth++;
      }
    }

    @Override
    public void onReturnValue(VirtualFrame frame, Object result) {
      leave();
    }

    @Override
    public void onReturnExceptional(VirtualFrame frame, Throwable exception) {
      leave();
    }

    private void leave() {
      if (Thread.currentThread() == counters.owner) {
        counters.entryDepth--;
      }
    }
  }

  /** Counts the calls of a sampled lambda, on the lambda's root block. */
  private static final class LambdaCallEventNode extends ExecutionEventNode {
    private final Counters counters;
    private final int lambda;

    LambdaCallEventNode(Counters counters, int lambda) {
      this.counters = counters;
      this.lambda = lambda;
    }

    @Override
    public void onEnter(VirtualFrame frame) {
      counters.enter(lambda);
    }

    @Override
    public void onReturnValue(VirtualFrame frame, Object result) {
      // a panic sentinel is an AbstractTruffleException
      counters.exit(
          lambda,
          result instanceof DataflowError || result instanceof AbstractTruffleException,
          false);
    }

    @Override
    public void onReturnExceptional(VirtualFrame frame, Throwable exception) {
      // Note [The Continuation Of A Sampled Call]: a tail call ends the call, as not failed; the
      // caller's loop runs it
      var tailCall = exception instanceof TailCallException;
      counters.exit(lambda, !tailCall && exception instanceof AbstractTruffleException, tailCall);
    }
  }

  /** Tells the counters that a sampled lambda's own expression was evaluated. */
  private static final class CreatedEventNode extends ExecutionEventNode {
    private final Counters counters;
    private final int lambda;

    CreatedEventNode(Counters counters, int lambda) {
      this.counters = counters;
      this.lambda = lambda;
    }

    @Override
    public void onReturnValue(VirtualFrame frame, Object result) {
      counters.created(lambda);
    }
  }

  /** Observes an expression of a sampled lambda's body during the sampled call. */
  private static final class SampledValueNode extends ExecutionEventNode {
    private final EventContext context;
    private final Counters counters;
    private final Timer timer;
    private final int lambda;
    private final UUID id;

    /*
     * When the expression was entered in the sampled call, for its execution time only. One field
     * per node, not per run, and that is enough: the node belongs to one binding (one run, or one
     * context's session), whose counters sample one call of the lambda at a time and only on the
     * owner thread (`isSampling`), and an expression is evaluated once per call. A recursive call
     * of the lambda inside the sampled call is not sampled, so it does not write the field; a run
     * that adopts the session writes it only after the run before it has stopped.
     */
    private long started;

    SampledValueNode(EventContext context, Counters counters, Timer timer, int lambda, UUID id) {
      this.context = context;
      this.counters = counters;
      this.timer = timer;
      this.lambda = lambda;
      this.id = id;
    }

    @Override
    public void onEnter(VirtualFrame frame) {
      if (counters.isSampling(lambda)) {
        started = timer.getTime();
      }
    }

    @Override
    public void onReturnValue(VirtualFrame frame, Object result) {
      if (counters.isSampling(lambda)) {
        onValue(result, timer.getTime() - started);
      }
    }

    @Override
    public void onReturnExceptional(VirtualFrame frame, Throwable exception) {
      if (counters.isSampling(lambda)) {
        onException(exception);
      }
    }

    @CompilerDirectives.TruffleBoundary
    private void onValue(Object result, long nanos) {
      if (!counters.isOwnTopCall()) {
        return;
      }
      var node = context.getInstrumentedNode();
      if (node instanceof FunctionCallInstrumentationNode) {
        if (result instanceof FunctionCallInstrumentationNode.FunctionCall) {
          counters.listener.recordFunctionCall(lambda, id, result);
        }
      } else if (!(result instanceof UnresolvedConstructor)) {
        counters.listener.record(lambda, id, result, nanos);
      }
    }

    @CompilerDirectives.TruffleBoundary
    private void onException(Throwable exception) {
      if (!counters.isOwnTopCall() || !(context.getInstrumentedNode() instanceof ExpressionNode)) {
        return;
      }
      if (exception instanceof TailCallException) {
        counters.listener.recordTailCall(lambda, id);
      } else if (exception instanceof PanicSentinel sentinel) {
        // recorded, and it goes on unchanged
        counters.listener.record(lambda, id, sentinel, -1);
      } else if (exception instanceof AbstractTruffleException ex) {
        counters.listener.record(
            lambda, id, new PanicSentinel(ex, context.getInstrumentedNode()), -1);
      }
    }
  }
}

package org.enso.polyglot.debugger;

import com.oracle.truffle.api.CallTarget;
import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.instrumentation.EventBinding;
import com.oracle.truffle.api.instrumentation.ExecutionEventNodeFactory;
import com.oracle.truffle.api.interop.TruffleObject;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;

public interface IdExecutionService {
  String INSTRUMENT_ID = "id-value-extractor";

  public abstract class Info {

    /**
     * @return UUID of the node, never {@code null}.
     */
    public abstract UUID getId();

    /**
     * @return associated result or {@code null} if there is no associated result.
     */
    public abstract Object getResult();

    /**
     * @return {@code true} when the result is panic, {@code false} otherwise.
     */
    public abstract boolean isPanic();

    /**
     * @return time (in nanoseconds) needed to compute the result or {@code -1} when not available.
     */
    public abstract long getElapsedTime();

    /**
     * Evaluates given code in the context of current UUID location.
     *
     * @param code the Enso code to evaluate.
     * @return result of the evaluation.
     */
    public abstract Object eval(String code);
  }

  public interface Callbacks {

    /**
     * Finds out previously computed result for given id. If a result is returned, then the
     * execution of given node is skipped and the value is returned back.
     *
     * @param info info with UUID the node to be computed
     * @return {@code null} should the execution of the node be performed; any other value to skip
     *     the execution and return the value as a result.
     */
    Object findCachedResult(Info info);

    /**
     * Notifies when an execution of a node is over.
     *
     * @param info info with node id, {@link Info#getResult()}, {@link Info#isPanic()} and {@link
     *     Info#getElapsedTime()}
     */
    void updateCachedResult(Info info);

    /**
     * Notification when a returned value is a function.
     *
     * @param info with identification of the node and {@link Info#getResult()} info about function
     *     call
     * @return {@code null} should the execution of the node be performed; any other value to skip
     *     the execution and return the value as a result.
     */
    Object onFunctionReturn(Info info);

    /**
     * Returns execution environment with which node should be executed.
     *
     * @param info with identification of the node
     * @return {@link org.enso.interpreter.runtime.state.ExecutionEnvironment} to be used when
     *     executing the node (and all its children), or {@code null} if execution environment
     *     should be simply inherited
     */
    Object getExecutionEnvironment(Info info);

    /**
     * Updates information about an execution environment when entering/exiting a specific node
     * execution.
     *
     * @param uuid identification of the node
     * @param shouldUpdate test returning true if execution environment should be altered
     * @param onSuccess function that takes a stored information about a local execution
     *     environment. Function returns an update value, or {@code null} if per-node information is
     *     safe to remove
     */
    void updateLocalExecutionEnvironment(
        UUID uuid, Predicate<Object> shouldUpdate, Function<Object, Object> onSuccess);
  }

  /**
   * Attach a new event node factory to observe identified nodes within given function.
   *
   * @param module module that contains the code
   * @param entryCallTarget the call target being observed.
   * @param callbacks the interface to receive notifications
   * @param timer the execution timer.
   * @return a reference to the attached event node factory.
   */
  EventBinding<ExecutionEventNodeFactory> bind(
      TruffleObject module, CallTarget entryCallTarget, Callbacks callbacks, Object timer);

  /**
   * A range of characters in a module's source.
   *
   * @param start the index of the first character
   * @param length the number of characters
   */
  record SourceRange(int start, int length) {

    /**
     * @param index a character index
     * @return whether the range holds the character
     */
    public boolean contains(int index) {
      return start <= index && index < start + length;
    }
  }

  /**
   * A lambda whose calls are counted, and one of whose calls is sampled, during an execution
   * (function frames).
   *
   * @param id the id of the lambda expression
   * @param start the index of the lambda's first character in the module's source
   * @param length the number of characters of the lambda, its body included
   * @param parentIndex the index, in the list of sampled lambdas, of the nearest sampled lambda the
   *     lambda is written in, or {@code -1}; the lambda's calls are counted only during that
   *     lambda's sampled call
   * @param unsampled the ranges of the lambdas written inside this one that are not sampled
   *     themselves: their expressions are not observed, as without a selection
   */
  record SampledLambda(
      UUID id, int start, int length, int parentIndex, List<SourceRange> unsampled) {

    public SampledLambda {
      unsampled = List.copyOf(unsampled);
    }

    /**
     * @param index a character index
     * @return whether the lambda's range holds the character
     */
    public boolean contains(int index) {
      return start <= index && index < start + length;
    }
  }

  /**
   * Receives what the sampling binding observes ({@link #bindCallSamples}). Every method is called
   * on the thread that runs the execution, in the execution's top call of the entered function. The
   * lambdas are given by their index in the list of sampled lambdas.
   */
  interface SampleListener {

    /**
     * The lambda's own expression was evaluated: the lambda was created.
     *
     * @param lambda the lambda's index
     */
    void onCreated(int lambda);

    /**
     * The sampled call of the lambda ended.
     *
     * @param lambda the lambda's index
     * @param failed whether the call returned a dataflow error or was left by a panic
     */
    void onSampledCallEnd(int lambda, boolean failed);

    /**
     * An expression of the lambda's body completed during the sampled call.
     *
     * @param lambda the lambda's index
     * @param id the expression's id
     * @param value its value, or a panic sentinel for a panic that left it
     * @param nanos the time it took, or {@code -1}
     */
    void record(int lambda, UUID id, Object value, long nanos);

    /**
     * A function call of the lambda's body is about to run during the sampled call.
     *
     * @param lambda the lambda's index
     * @param id the call's expression id
     * @param functionCall the function call
     */
    void recordFunctionCall(int lambda, UUID id, Object functionCall);

    /**
     * An expression of the lambda's body left it by a tail call during the sampled call, so its
     * value is computed by the caller's loop and not observed.
     *
     * @param lambda the lambda's index
     * @param id the expression's id
     */
    void recordTailCall(int lambda, UUID id);
  }

  /**
   * The call counters of one execution's sampled lambdas, read and written by the sampling
   * binding's nodes (Note [Counting The Calls Of A Sampled Lambda] in the instrument). They are
   * written on the execution's thread ({@link #owner}) only.
   */
  final class Counters {
    /** The selected call of each lambda. */
    public final int[] target;

    /** The index of each lambda's parent, or {@code -1}. */
    public final int[] parent;

    /** How many calls of each lambda were counted. */
    public final int[] total;

    /** How many of the counted calls failed. */
    public final int[] failed;

    /** The number of the first failed call, or {@code 0}. */
    public final int[] firstFailed;

    /** How many calls of each lambda are running, counted or not. */
    public final int[] depth;

    /** The {@link #depth} of the running sampled call, or {@code 0} when none runs. */
    public final int[] sampledDepth;

    /**
     * Whether the lambda's sampled call ended by a tail call that the caller's loop is still
     * running (Note [The Continuation Of A Sampled Call] in the instrument).
     */
    public final boolean[] continuing;

    // per lambda and depth: the number of the running call, or 0 if it is not counted
    private final int[][] numbers;

    /** Receives the creations, the end of the sampled calls and the values. */
    public SampleListener listener;

    /** The thread that runs the execution. */
    public volatile Thread owner;

    /** How many calls of the entered function are running. */
    public int entryDepth;

    /** Above zero while code that is not the program's runs: visualizations. */
    public int paused;

    /**
     * @param target the selected call of each lambda
     * @param parent the index of each lambda's parent, or {@code -1}
     * @param listener receives what is observed
     */
    public Counters(int[] target, int[] parent, SampleListener listener) {
      this.target = target.clone();
      this.parent = parent.clone();
      this.total = new int[target.length];
      this.failed = new int[target.length];
      this.firstFailed = new int[target.length];
      this.depth = new int[target.length];
      this.sampledDepth = new int[target.length];
      this.continuing = new boolean[target.length];
      this.numbers = new int[target.length][8];
      this.listener = listener;
    }

    /**
     * Makes the counters ready for another run of the same lambdas (a sampling session keeps them
     * from one run to the next).
     *
     * @param newTarget the selected call of each lambda
     * @param newListener receives what the run observes
     */
    public void reset(int[] newTarget, SampleListener newListener) {
      System.arraycopy(newTarget, 0, target, 0, target.length);
      java.util.Arrays.fill(total, 0);
      java.util.Arrays.fill(failed, 0);
      java.util.Arrays.fill(firstFailed, 0);
      java.util.Arrays.fill(depth, 0);
      java.util.Arrays.fill(sampledDepth, 0);
      java.util.Arrays.fill(continuing, false);
      entryDepth = 0;
      paused = 0;
      listener = newListener;
    }

    /**
     * @return whether an event happens in the execution's top call of the entered function, on the
     *     execution's thread
     */
    public boolean isOwnTopCall() {
      return Thread.currentThread() == owner && entryDepth <= 1;
    }

    /**
     * @param lambda a lambda's index
     * @return whether the lambda's calls are counted now: no visualization runs, and the lambda has
     *     no parent, or the parent's innermost running call is its sampled call, or the tail call
     *     that ended the parent's sampled call is still running
     */
    public boolean isCounting(int lambda) {
      var p = parent[lambda];
      return paused == 0 && (p < 0 || isSampling(p) || continuing[p]);
    }

    /**
     * Ends the continuations of the sampled calls that ended by a tail call: the program has moved
     * on (Note [The Continuation Of A Sampled Call] in the instrument).
     */
    public void endContinuations() {
      java.util.Arrays.fill(continuing, false);
    }

    /**
     * @param lambda a lambda's index
     * @return whether the innermost running call of the lambda is its sampled call; the caller must
     *     still check {@link #isOwnTopCall()}
     */
    public boolean isSampling(int lambda) {
      var at = sampledDepth[lambda];
      return at > 0 && depth[lambda] == at;
    }

    /**
     * A call of the lambda starts.
     *
     * @param lambda the lambda's index
     */
    public void enter(int lambda) {
      if (!isOwnTopCall()) {
        return;
      }
      // a new call of the lambda: the continuation of its sampled call, if any, has ended
      continuing[lambda] = false;
      var at = ++depth[lambda];
      var running = numbers[lambda];
      if (at >= running.length) {
        running = grow(lambda, at);
      }
      if (isCounting(lambda)) {
        var call = ++total[lambda];
        running[at] = call;
        if (call == target[lambda]) {
          sampledDepth[lambda] = at;
        }
      } else {
        running[at] = 0;
      }
    }

    /**
     * A call of the lambda ends; always paired with {@link #enter(int)}.
     *
     * @param lambda the lambda's index
     * @param failedCall whether it returned a dataflow error or was left by a panic
     * @param tailCall whether it was left by a tail call that the caller's loop runs
     */
    public void exit(int lambda, boolean failedCall, boolean tailCall) {
      if (!isOwnTopCall()) {
        return;
      }
      var at = depth[lambda];
      if (at <= 0) {
        return;
      }
      var call = numbers[lambda][at];
      depth[lambda] = at - 1;
      if (call > 0 && failedCall) {
        failed[lambda]++;
        if (firstFailed[lambda] == 0 || call < firstFailed[lambda]) {
          firstFailed[lambda] = call;
        }
      }
      if (sampledDepth[lambda] == at) {
        sampledDepth[lambda] = 0;
        continuing[lambda] = tailCall;
        sampledCallEnded(lambda, failedCall);
      }
    }

    /**
     * The lambda's own expression was evaluated.
     *
     * @param lambda the lambda's index
     */
    public void created(int lambda) {
      if (isOwnTopCall() && isCounting(lambda)) {
        notifyCreated(lambda);
      }
    }

    @CompilerDirectives.TruffleBoundary
    private void notifyCreated(int lambda) {
      listener.onCreated(lambda);
    }

    @CompilerDirectives.TruffleBoundary
    private void sampledCallEnded(int lambda, boolean failedCall) {
      listener.onSampledCallEnd(lambda, failedCall);
    }

    @CompilerDirectives.TruffleBoundary
    private int[] grow(int lambda, int at) {
      numbers[lambda] = java.util.Arrays.copyOf(numbers[lambda], Math.max(at + 1, at * 2));
      return numbers[lambda];
    }
  }

  /**
   * Attach an event node factory that counts the calls of the given lambdas within the given
   * function and observes the expressions of their bodies during their sampled calls (function
   * frames). An inline lambda's body is left out by {@link #bind}, which keeps loops fast; this
   * binding instruments exactly those nodes, in the lambdas' ranges. It only observes: it never
   * answers from a cache, runs a tail call, changes the execution environment or changes control
   * flow, so the program computes the same with it and without it.
   *
   * @param module module that contains the code
   * @param entryCallTarget the call target of the entered function
   * @param timer the execution timer
   * @param lambdas the sampled lambdas, with their source ranges
   * @param counters the counters of the lambdas, in the same order
   * @return a reference to the attached event node factory
   */
  EventBinding<ExecutionEventNodeFactory> bindCallSamples(
      TruffleObject module,
      CallTarget entryCallTarget,
      Object timer,
      List<SampledLambda> lambdas,
      Counters counters);

  /**
   * Both bindings of a function whose lambdas are sampled ({@link #bind} and {@link
   * #bindCallSamples}), kept from one run to the next by the execution context that samples them,
   * so that the sampled code stays compiled (Note [A Sampling Session Keeps Both Bindings] in the
   * instrument).
   */
  interface SamplingSession extends AutoCloseable {

    /**
     * @return whether the session observes this function with these lambdas
     */
    boolean isFor(TruffleObject module, CallTarget entryCallTarget, List<SampledLambda> lambdas);

    /**
     * @return the counters the session's sampling binding updates
     */
    Counters counters();

    /**
     * Lets a run use the session: its events go to the run's callbacks, on the current thread.
     *
     * @param callbacks the run's callbacks
     * @return {@code false} if another run uses the session
     */
    boolean start(Callbacks callbacks);

    /** Ends the current thread's use of the session: its nodes do nothing until the next start. */
    void stop();

    /** Disposes both bindings. */
    @Override
    void close();
  }

  /**
   * Attaches both bindings of a function whose lambdas are sampled, for a session.
   *
   * @param module module that contains the code
   * @param entryCallTarget the call target of the entered function
   * @param timer the execution timer
   * @param lambdas the sampled lambdas, with their source ranges
   * @param counters the counters of the lambdas, in the same order
   * @return the session; not started
   */
  SamplingSession openSamplingSession(
      TruffleObject module,
      CallTarget entryCallTarget,
      Object timer,
      List<SampledLambda> lambdas,
      Counters counters);

  /** How many sampling sessions are open, in this process (for tests). */
  java.util.concurrent.atomic.AtomicInteger OPEN_SAMPLING_SESSIONS =
      new java.util.concurrent.atomic.AtomicInteger();
}

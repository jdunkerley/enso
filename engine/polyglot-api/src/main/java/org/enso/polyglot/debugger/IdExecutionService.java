package org.enso.polyglot.debugger;

import com.oracle.truffle.api.CallTarget;
import com.oracle.truffle.api.instrumentation.EventBinding;
import com.oracle.truffle.api.instrumentation.ExecutionEventNodeFactory;
import com.oracle.truffle.api.interop.TruffleObject;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;

public interface IdExecutionService {
  String INSTRUMENT_ID = "id-value-extractor";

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
   * A lambda whose calls are sampled during an execution (function frames).
   *
   * @param id the id of the lambda expression
   * @param start the index of the lambda's first character in the module's source
   * @param length the number of characters of the lambda, its body included
   * @param unsampled the ranges of the lambdas written inside this one that are not sampled
   *     themselves: their expressions report nothing, as without a selection
   */
  record SampledLambda(UUID id, int start, int length, List<SourceRange> unsampled) {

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

    /**
     * Whether the node lies in the body of a sampled lambda: it is observed only because a call of
     * that lambda is sampled (function frames), and without the selection it would not be.
     *
     * @return {@code true} for a node of a sampled lambda's body
     */
    public boolean isInSampledLambda() {
      return false;
    }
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

    /**
     * Notification that the body of a sampled lambda starts running: one call of the lambda.
     *
     * @param lambdaId the id of the lambda expression
     */
    default void onLambdaEnter(UUID lambdaId) {}

    /**
     * Notification that the body of a sampled lambda stopped running, normally or not. Always
     * paired with {@link #onLambdaEnter(UUID)}.
     *
     * @param lambdaId the id of the lambda expression
     * @param failed {@code true} if the call returned a dataflow error or was left by a panic
     */
    default void onLambdaExit(UUID lambdaId, boolean failed) {}

    /**
     * Whether the expressions of a sampled lambda's body running now report anything. They do not
     * during a call that is neither the sampled call nor a candidate for it, and are then not
     * observed at all, as without a selection.
     *
     * @return {@code false} to leave the expressions running now alone
     */
    default boolean isReporting() {
      return true;
    }

    /**
     * Whether a tail call leaving the body of the running call of a sampled lambda is run where it
     * was made, or goes on to the caller's loop and so ends the call (Note [A Tail Call Leaving A
     * Sampled Body] in the instrument).
     *
     * @param targetLambdaOrNull the id of the sampled lambda the tail call calls, or {@code null}
     *     if it calls anything else
     * @param reportsValue whether an expression asks, to report the tail call's result as its value
     * @return {@code true} to run the tail call in place
     */
    default boolean runsTailCallInPlace(UUID targetLambdaOrNull, boolean reportsValue) {
      return true;
    }

    /**
     * The running call of a sampled lambda, if it is a candidate: a call before the sampled one,
     * which is sampled only if it turns out to be the last. The expressions of its body record
     * their values in the instrument instead of reporting them (Note [A Candidate Call Records Its
     * Values] in CallSampler), and the values of the one call that is kept are asked for through
     * the {@link CandidateValues} given to {@link #setCandidateValues}.
     *
     * @return a number identifying the running call if it is a candidate, {@code 0} otherwise
     */
    default int candidateCall() {
      return 0;
    }

    /**
     * Gives the callbacks the values the expressions of candidate calls recorded.
     *
     * @param values the recorded values
     */
    default void setCandidateValues(CandidateValues values) {}
  }

  /** The values recorded by the expressions of candidate calls of sampled lambdas. */
  public interface CandidateValues {

    /**
     * The values the expressions recorded during a candidate call and still hold, in the order they
     * were computed. An expression holds only its last value, so a call's values are complete only
     * until an expression of the same lambda runs again.
     *
     * @param call the number of the candidate call, from {@link Callbacks#candidateCall()}
     * @return the values, as for {@link Callbacks#updateCachedResult} (a function call node's value
     *     is a function call, as for {@link Callbacks#onFunctionReturn})
     */
    List<Info> valuesOf(int call);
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
   * One execution's use of a binding kept across executions (Note [The Sampled Binding Outlives An
   * Execution] in IdExecutionInstrument). Closing it ends that use: the binding's nodes do nothing
   * until an execution uses it again.
   */
  interface BindingUse extends AutoCloseable {
    @Override
    void close();
  }

  /**
   * Like {@link #bind}, but reuses the binding an earlier execution of the same function made, and
   * keeps it for the next one. An execution that samples lambdas uses it, so that attaching and
   * disposing the regular binding does not make the sampled lambdas' code run in the interpreter
   * again on every execution.
   *
   * @param module module that contains the code
   * @param entryCallTarget the call target being observed.
   * @param callbacks the interface to receive notifications
   * @param timer the execution timer.
   * @return this execution's use of the binding, to close when the execution ends
   */
  BindingUse bindKept(
      TruffleObject module, CallTarget entryCallTarget, Callbacks callbacks, Object timer);

  /**
   * Attach an event node factory observing the bodies of sampled lambdas within given function, or
   * reuse the one an earlier execution of the same function with the same lambdas attached (Note
   * [The Sampled Binding Outlives An Execution] in IdExecutionInstrument). An inline lambda's body
   * is left out by {@link #bind}, which keeps loops fast; this binding instruments the identified
   * expressions of the given lambdas and counts their calls through {@link Callbacks#onLambdaEnter}
   * and {@link Callbacks#onLambdaExit}.
   *
   * @param module module that contains the code
   * @param entryCallTarget the call target being observed.
   * @param callbacks the interface to receive notifications
   * @param timer the execution timer.
   * @param lambdas the sampled lambdas, with their source ranges
   * @return this execution's use of the binding, to close when the execution ends
   */
  BindingUse bindSampledLambdas(
      TruffleObject module,
      CallTarget entryCallTarget,
      Callbacks callbacks,
      Object timer,
      List<SampledLambda> lambdas);

  /**
   * Disposes the bindings kept for later executions ({@link #bindKept}, {@link
   * #bindSampledLambdas}) that no execution uses: an execution that samples nothing calls it, so
   * that the lambdas run without instrumentation again and the regular binding is made per
   * execution, as without sampling.
   */
  void disposeKeptBindings();
}

package org.enso.interpreter.service;

import com.oracle.truffle.api.source.SourceSection;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.enso.interpreter.instrument.profiling.ExecutionTime;
import org.enso.interpreter.instrument.profiling.ProfilingInfo;
import org.enso.interpreter.node.callable.FunctionCallInstrumentationNode;
import org.enso.interpreter.runtime.Module;
import org.enso.interpreter.runtime.control.ThreadInterruptedException;
import org.enso.interpreter.service.ExecutionService.ExpressionValue;
import org.enso.interpreter.service.ExecutionService.FunctionCallInfo;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.polyglot.debugger.IdExecutionService.Counters;
import org.enso.polyglot.debugger.IdExecutionService.SampledLambda;

/**
 * What one run of an execution context observes of its selected lambdas (function frames). It is
 * made when the run starts, receives the sampling binding's events while the entered function runs,
 * and is discarded when the run ends; it is never stored. Nothing it does changes what the program
 * computes (Note [Counting The Calls Of A Sampled Lambda] in IdExecutionInstrument).
 */
public final class CallSampleRun implements IdExecutionService.SampleListener {
  private static final org.slf4j.Logger LOGGER =
      org.slf4j.LoggerFactory.getLogger(CallSampleRun.class);

  /**
   * A selected lambda, found in a module.
   *
   * @param id the lambda's id
   * @param module the module holding it
   * @param start the lambda's first character, in the runtime's coordinates
   * @param length its length
   * @param unsampled the ranges of the lambdas written in it without a selection of their own
   */
  public record Resolved(
      UUID id,
      Module module,
      int start,
      int length,
      List<IdExecutionService.SourceRange> unsampled) {}

  /**
   * What the run observed of one lambda of the entered function.
   *
   * @param id the lambda's id
   * @param totalCalls how many calls were counted
   * @param failedCalls how many of them failed
   * @param firstFailedCall the first failed call, or {@code 0}
   * @param created whether the lambda's expression was evaluated
   * @param updates the values of the body expressions in the sampled call, as the converter given
   *     to the constructor made them when each expression completed
   * @param rawValues the same values, by id, for visualizations
   * @param tailCalls the ids of the body expressions that left the sampled call by a tail call
   */
  public record Observed(
      UUID id,
      int totalCalls,
      int failedCalls,
      int firstFailedCall,
      boolean created,
      List<Object> updates,
      Map<UUID, Object> rawValues,
      Set<UUID> tailCalls) {}

  /** Where the context keeps its sampling session between runs. */
  public interface SessionSlot {

    /**
     * @return the context's session, or {@code null}
     */
    CallSampleSession get();

    /**
     * Keeps a session for the context's next runs, closing the one it had.
     *
     * @param session the new session, or {@code null} to only close the old one
     */
    void set(CallSampleSession session);
  }

  /** A sampling session as the context keeps it. */
  private record Kept(IdExecutionService.SamplingSession session) implements CallSampleSession {
    @Override
    public void close() {
      session.close();
    }
  }

  private final Map<UUID, Integer> selections;
  private final Supplier<List<Resolved>> resolve;
  private final java.util.function.Function<ExpressionValue, Object> toUpdate;
  private final SessionSlot slot;
  private int[] target;

  // set by enter
  private boolean entered;
  private List<SampledLambda> lambdas = List.of();
  private Module module;
  private Counters counters;
  private boolean[] created;
  private List<Map<UUID, Object>> recorded;
  private List<Map<UUID, Object>> updates;
  private List<Map<UUID, Object>> functionCalls;
  private List<Set<UUID>> tailCalls;
  private List<Observed> observed;

  /**
   * @param selections the selected call of each lambda
   * @param resolve finds the selected lambdas in the modules; called when the run enters the
   *     function (Note [Selections Are Resolved When The Run Enters The Function] in
   *     ProgramExecutionSupport)
   * @param toUpdate turns a body expression's value into the update a client receives, or {@code
   *     null}; called when the expression completes, as a value of the entered function is turned
   *     into its expression update when it completes (Note [A Sampled Value Is Described When It Is
   *     Computed])
   */
  public CallSampleRun(
      Map<UUID, Integer> selections,
      Supplier<List<Resolved>> resolve,
      java.util.function.Function<ExpressionValue, Object> toUpdate,
      SessionSlot slot) {
    this.selections = Map.copyOf(selections);
    this.resolve = resolve;
    this.toUpdate = toUpdate;
    this.slot = slot;
  }

  /**
   * @return the sampling session the context kept from an earlier run, or {@code null}
   */
  public IdExecutionService.SamplingSession keptSession() {
    return slot != null && slot.get() instanceof Kept kept ? kept.session() : null;
  }

  /**
   * Keeps a session for the context's next runs, closing the one it had.
   *
   * @param session the session, or {@code null} to close the old one only
   */
  public void keepSession(IdExecutionService.SamplingSession session) {
    if (slot != null) {
      slot.set(session == null ? null : new Kept(session));
    } else if (session != null) {
      session.close();
    }
  }

  /**
   * Uses the counters of a kept session for this run (Note [A Sampling Session Keeps Both Bindings]
   * in IdExecutionInstrument): they are made ready for this run's calls.
   *
   * @param kept the session's counters, made for the same lambdas
   */
  public void adopt(Counters kept) {
    kept.reset(target, this);
    counters = kept;
  }

  /* Note [A Sampled Value Is Described When It Is Computed]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The update of a sampled body value (type, method call, payload: a
   * panic's message and trace, warnings, function schema) is made when the
   * expression completes, as the regular binding's callbacks make the update
   * of a value of the entered function. A panic in particular goes on
   * through the body after it is recorded (it is not stopped there, so that
   * the program computes the same), and the trace it has by the end of the
   * run takes in frames no update can describe. What the description runs
   * (`to_display_text` of a panic's payload or of a warning) is not counted:
   * the counters are paused meanwhile.
   */

  /**
   * Picks the selected lambdas written in the entered function and makes their counters.
   *
   * @param function the source section of the entered function
   * @return whether any selected lambda is written in it
   */
  public boolean enter(SourceSection function) {
    if (function == null || !function.isAvailable()) {
      return false;
    }
    entered = true;
    var from = function.getCharIndex();
    var to = function.getCharEndIndex();
    var inside = new ArrayList<Resolved>();
    for (var lambda : resolve.get()) {
      if (lambda.module().isModuleSource(function.getSource())
          && from <= lambda.start()
          && lambda.start() < to
          && selections.containsKey(lambda.id())) {
        inside.add(lambda);
        module = lambda.module();
      }
    }
    var sampled = new ArrayList<SampledLambda>();
    var target = new int[inside.size()];
    var parent = new int[inside.size()];
    for (var i = 0; i < inside.size(); i++) {
      var lambda = inside.get(i);
      // the nearest selected lambda this one is written in
      var p = -1;
      for (var j = 0; j < inside.size(); j++) {
        var other = inside.get(j);
        if (j != i
            && other.start() <= lambda.start()
            && lambda.start() + lambda.length() <= other.start() + other.length()
            && other.length() > lambda.length()
            && (p < 0 || other.length() < inside.get(p).length())) {
          p = j;
        }
      }
      target[i] = selections.get(lambda.id());
      parent[i] = p;
      sampled.add(
          new SampledLambda(lambda.id(), lambda.start(), lambda.length(), p, lambda.unsampled()));
    }
    lambdas = List.copyOf(sampled);
    this.target = target;
    counters = new Counters(target, parent, this);
    created = new boolean[inside.size()];
    recorded = new ArrayList<>();
    updates = new ArrayList<>();
    functionCalls = new ArrayList<>();
    tailCalls = new ArrayList<>();
    for (var i = 0; i < inside.size(); i++) {
      recorded.add(new LinkedHashMap<>());
      updates.add(new LinkedHashMap<>());
      functionCalls.add(new HashMap<>());
      tailCalls.add(new HashSet<>());
    }
    return !lambdas.isEmpty();
  }

  /**
   * @return whether the run entered the shown function
   */
  public boolean entered() {
    return entered;
  }

  /**
   * @return the sampled lambdas of the entered function
   */
  public List<SampledLambda> lambdas() {
    return lambdas;
  }

  /**
   * @return the module of the entered function, if it holds a sampled lambda
   */
  public Module module() {
    return module;
  }

  /**
   * @return the counters of the sampled lambdas, or {@code null} before {@link #enter}
   */
  public Counters counters() {
    return counters;
  }

  /**
   * Runs code that is not the program's own, such as a visualization, without counting the calls of
   * the sampled lambdas it makes (Note [Visualization Code Is Not Counted]).
   *
   * @param action the code
   */
  public void runUncounted(Runnable action) {
    var c = counters;
    if (c == null) {
      action.run();
      return;
    }
    c.paused++;
    try {
      action.run();
    } finally {
      c.paused--;
    }
  }

  /* Note [Visualization Code Is Not Counted]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The callbacks of a run evaluate the visualizations of the values they
   * report, on the run's thread, in the middle of the entered function. A
   * visualization can call a sampled lambda (a visualization of `f` that
   * applies it, say). Those calls are not the program's: they are not
   * counted and their expressions are not observed.
   */

  /**
   * The regular binding computed an expression: if it is a selected lambda (one bound to a name,
   * whose expression the regular binding observes too) and its calls are counted now, the lambda
   * was created.
   *
   * @param id the expression's id
   */
  public void onComputed(UUID id) {
    var c = counters;
    if (c == null || !c.isOwnTopCall()) {
      return;
    }
    for (var i = 0; i < lambdas.size(); i++) {
      if (lambdas.get(i).id().equals(id) && c.isCounting(i)) {
        created[i] = true;
      }
    }
  }

  /**
   * The regular binding reported an expression that is not in a selected lambda's body: the program
   * has moved on, so the continuations of the sampled calls have ended (Note [The Continuation Of A
   * Sampled Call] in the instrument).
   */
  public void onRegularEvent() {
    var c = counters;
    if (c != null && c.isOwnTopCall()) {
      c.endContinuations();
    }
  }

  @Override
  public void onCreated(int lambda) {
    created[lambda] = true;
  }

  @Override
  public void onSampledCallEnd(int lambda, boolean failed) {}

  @Override
  public void record(int lambda, UUID id, Object value, long nanos) {
    recorded.get(lambda).put(id, value);
    tailCalls.get(lambda).remove(id);
    var call = functionCalls.get(lambda).get(id);
    var callInfo =
        call instanceof FunctionCallInstrumentationNode.FunctionCall fc
            ? FunctionCallInfo.fromFunctionCall(fc)
            : null;
    var expressionValue =
        new ExpressionValue(
            id,
            value,
            ExecutionCallbacks.typeOf(value),
            null,
            callInfo,
            null,
            new ProfilingInfo[] {nanos >= 0 ? new ExecutionTime(nanos) : ExecutionTime.empty()},
            false,
            -1.0,
            null);
    // Note [A Sampled Value Is Described When It Is Computed]
    var c = counters;
    c.paused++;
    try {
      var update = toUpdate.apply(expressionValue);
      if (update != null) {
        updates.get(lambda).put(id, update);
      } else {
        updates.get(lambda).remove(id);
      }
    } catch (ThreadInterruptedException e) {
      throw e;
    } catch (RuntimeException e) {
      // the program goes on as without a selection; the value is not reported
      LOGGER.warn("Cannot describe the sampled value of {}", id, e);
      updates.get(lambda).remove(id);
    } finally {
      c.paused--;
    }
  }

  @Override
  public void recordFunctionCall(int lambda, UUID id, Object functionCall) {
    functionCalls.get(lambda).put(id, functionCall);
  }

  @Override
  public void recordTailCall(int lambda, UUID id) {
    if (!recorded.get(lambda).containsKey(id)) {
      tailCalls.get(lambda).add(id);
    }
  }

  /** Collects what was observed. Called on the thread that ran the execution, when it ends. */
  void finish() {
    if (counters == null) {
      observed = List.of();
      return;
    }
    var result = new ArrayList<Observed>();
    for (var i = 0; i < lambdas.size(); i++) {
      result.add(
          new Observed(
              lambdas.get(i).id(),
              counters.total[i],
              counters.failed[i],
              counters.firstFailed[i],
              created[i],
              List.copyOf(updates.get(i).values()),
              java.util.Collections.unmodifiableMap(new LinkedHashMap<>(recorded.get(i))),
              Set.copyOf(tailCalls.get(i))));
    }
    observed = List.copyOf(result);
  }

  /**
   * @return what the run observed of each lambda of the entered function; empty if the run did not
   *     enter a function holding a selected lambda
   */
  public List<Observed> observed() {
    return observed == null ? List.of() : observed;
  }
}

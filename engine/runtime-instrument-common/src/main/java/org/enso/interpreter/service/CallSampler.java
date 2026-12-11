package org.enso.interpreter.service;

import com.oracle.truffle.api.source.SourceSection;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;
import org.enso.interpreter.runtime.Module;
import org.enso.polyglot.debugger.IdExecutionService.SampledLambda;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Counts the calls of the sampled lambdas during one execution and decides which call's expressions
 * report their values (function frames). See Note [Sampling One Call Of A Lambda].
 *
 * <p>Not thread safe: an execution runs on one thread.
 */
public final class CallSampler {

  private static final Logger LOGGER = LoggerFactory.getLogger(CallSampler.class);

  /**
   * The calls of a sampled lambda during one execution.
   *
   * @param lambdaId the id of the lambda expression
   * @param requestedCall the selected call, as it was when the sampler was created
   * @param totalCalls how many times the lambda's body ran
   * @param failedCalls how many of those calls failed
   * @param firstFailedCall the number of the first failed call, or {@code null}
   * @param sampledCall the call whose values were reported, or {@code null} if there was none
   */
  public record Sample(
      UUID lambdaId,
      int requestedCall,
      int totalCalls,
      int failedCalls,
      Integer firstFailedCall,
      Integer sampledCall) {}

  /* Note [Sampling One Call Of A Lambda]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The IDE shows the body of a lambda written as an argument (`prices.map
   * item-> ...`) as a frame of nodes, with the values of one chosen call: call
   * N (1-based). Every call of a sampled lambda is counted, in execution
   * order, and while a call runs the expressions of the body report (value
   * update, cache offer, one-shot visualizations) according to the call's
   * mode:
   *
   * - SAMPLED, the call N: they report as usual;
   * - CANDIDATE, a call before N: it may turn out to be the last call, when
   *   there are fewer than N, and the last call is sampled then. Its reports
   *   are kept until the next call starts (which drops them) or until the
   *   calls are over (which sends them);
   * - SKIPPED, a call after N: they report nothing.
   *
   * Nothing is stored for a call that is neither sampled nor a candidate.
   *
   * Calls are counted per scope. The top scope is the whole execution. Each
   * SAMPLED or CANDIDATE call of a sampled lambda opens a scope for the sampled
   * lambdas called inside it, so an inner lambda is counted only within the
   * outer lambda's sampled call and restarts from 1. A sampled lambda entered
   * in a SKIPPED call is not counted at all. A scope closes when its call ends
   * (or, for the top scope, when the execution ends): it then sends the
   * reports of its lambdas' remaining candidates and records their samples.
   * The reports and samples of a scope go to its sink: straight through for
   * the top scope and for a SAMPLED call, into the call's buffer for a
   * CANDIDATE, so that they follow the fate of the call that holds them.
   *
   * A sampled lambda whose expression was evaluated but never called gets a
   * sample with zero calls, so the IDE can tell "no calls" from "not run",
   * unless the run took the expression holding it from the cache (Note [A
   * Run That Takes The Host From The Cache Reports Nothing]).
   */

  /* Note [A Run That Takes The Host From The Cache Reports Nothing]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The expressions holding a lambda (its hosts: `prices.map item-> ...`, and
   * every identified expression around it) are cached like any other. A run
   * that answers a host from the cache does not call the lambda, and that
   * says nothing about its calls: the values the IDE shows are still those
   * of the run that computed the host. Such a run happens after every frame
   * opens (a visualization attached, a recompute, an edit elsewhere), and a
   * host can be answered from the cache even after the lambda expression in
   * it was evaluated: a nested visualization makes the host's expression run
   * again (VisualizationHolder.checkAndClearNestedVisualizations), but the
   * call it makes is still answered by onFunctionReturn. Reporting zero calls
   * then turned the frame to "not run" a few milliseconds after its values
   * arrived. So a lambda that was not called gets no sample at all when a
   * host of it, or the lambda's own value, came from the cache: zero calls
   * are reported only when a host really ran (an empty input).
   */

  /* Note [A Selection Is Answered Once]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A selection asks for an answer: the sample of the selected call and the
   * values of its body. The command that makes it invalidates the host so
   * that the next run computes it, but nothing else guarantees that run:
   * a run already under way when the invalidation happens (one that started
   * without the selection) caches the host again, and a selection made
   * before the module has the lambda's id is answered only once it has.
   * A visualization attached to a body expression needs the sampled call to
   * run again too, since only that call computes its value. So a selection
   * stays unanswered until a run sends its sample
   * (ExecutionContextManager.markCallSamplesAnswered), and a visualization
   * of a body expression makes it unanswered again. While it is unanswered
   * no host of the lambda is answered from the cache. The run that answers
   * it marks it answered, so it does not make the next run compute the host
   * again.
   */

  private enum Mode {
    SAMPLED,
    CANDIDATE,
    SKIPPED
  }

  /** Where reports and samples go: straight through, or into a buffer. */
  private static final class Sink {
    private final List<Runnable> reports;
    private final List<Sample> samples;

    private Sink(List<Runnable> reportsOrNull, List<Sample> samples) {
      this.reports = reportsOrNull;
      this.samples = samples;
    }

    static Sink buffer() {
      return new Sink(new ArrayList<>(), new ArrayList<>());
    }

    void report(Runnable report) {
      if (reports == null) {
        report.run();
      } else {
        reports.add(report);
      }
    }

    void commitTo(Sink target) {
      reports.forEach(target::report);
      target.samples.addAll(samples);
    }
  }

  /** The calls of one lambda within one scope. */
  private static final class Counter {
    private int total;
    private int failed;
    private Integer firstFailed;
    private Call candidate;
  }

  /** The sampled lambdas counted within one scope. */
  private final class Scope {
    private final Sink sink;
    private final Map<UUID, Counter> counters = new LinkedHashMap<>();
    // the counter asked for last: a lambda is usually called many times in a row, with the same id
    // object
    private UUID lastLambdaId;
    private Counter lastCounter;

    Scope(Sink sink) {
      this.sink = sink;
    }

    Counter counter(UUID lambdaId) {
      if (lambdaId != lastLambdaId) {
        lastCounter = counters.computeIfAbsent(lambdaId, id -> new Counter());
        lastLambdaId = lambdaId;
      }
      return lastCounter;
    }

    void close() {
      // the samples first: a candidate's reports run Enso code, which can fail
      counters.forEach(
          (lambdaId, counter) -> {
            if (counter.total == 0 && fromCache.contains(lambdaId)) {
              // Note [A Run That Takes The Host From The Cache Reports Nothing]
              return;
            }
            int requested = selections.get(lambdaId);
            Integer sampled = counter.total == 0 ? null : Math.min(requested, counter.total);
            sink.samples.add(
                new Sample(
                    lambdaId,
                    requested,
                    counter.total,
                    counter.failed,
                    counter.firstFailed,
                    sampled));
          });
      var candidates = new ArrayList<Call>();
      counters.values().forEach(c -> candidates.add(c.candidate));
      counters.clear();
      lastLambdaId = null;
      lastCounter = null;
      for (var candidate : candidates) {
        if (candidate != null) {
          // Note [A Candidate Call Records Its Values]
          var values = candidate.values != null ? candidate.values : valuesOf(candidate);
          if (values != null) {
            sink.report(values);
          }
          if (candidate.sink != null) {
            candidate.sink.commitTo(sink);
          }
        }
      }
    }
  }

  /** A running call of a sampled lambda. */
  private final class Call {
    // the lambda's id
    private final UUID lambdaId;
    // the call's number within its scope, from 1
    private final int number;
    // whether the call reports
    private final Mode mode;
    // the scope the call is counted in, or null if it is not counted
    private final Scope scope;
    // the counter of the lambda in that scope, or null
    private final Counter counter;
    // a CANDIDATE's number for the instrument (candidateCall), unique in the execution; else 0
    private final int stamp;
    // where a CANDIDATE's reports go, made when the first one comes
    private Sink sink;
    // the scope of the sampled lambdas called inside it, made when the first one is
    private Scope inner;
    // a kept CANDIDATE's recorded values, taken when it ended inside another call
    private Runnable values;

    Call(UUID lambdaId, int number, Mode mode, Scope scope, Counter counter, int stamp) {
      this.lambdaId = lambdaId;
      this.number = number;
      this.mode = mode;
      this.scope = scope;
      this.counter = counter;
      this.stamp = stamp;
    }

    /**
     * @return where the call's reports go, or {@code null} if they are dropped
     */
    Sink sink() {
      return switch (mode) {
        case SAMPLED -> scope.sink;
        case CANDIDATE -> {
          if (sink == null) {
            sink = Sink.buffer();
          }
          yield sink;
        }
        case SKIPPED -> null;
      };
    }

    /**
     * @return the scope of the sampled lambdas called inside it, or {@code null} if they are not
     *     counted
     */
    Scope inner() {
      if (mode == Mode.SKIPPED || scope == null) {
        return null;
      }
      if (inner == null) {
        inner = new Scope(sink());
      }
      return inner;
    }
  }

  /* Note [A Candidate Call Records Its Values]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Every call before the selected one is a CANDIDATE, since any of them may
   * turn out to be the last, but at most one per lambda and scope is ever
   * sent: the last. Reporting each of them (a NodeInfo, a materialised frame
   * and a buffered report per expression, a buffer per call) cost a 100,000
   * element map four times its unsampled time at call 50,000. So the
   * expressions of a candidate's own body do not report: each records its
   * value in its event node, with the call's number (candidateCall), in
   * compiled code, and only the one call kept to the end has its values
   * asked for (CandidateValues, through setCandidateValues) and turned into
   * reports, in the order they were computed. An expression keeps only its
   * last value, which is enough: a later call of the same lambda drops the
   * candidate it overwrites. The one case where a kept candidate's values
   * could be overwritten while it is still kept, by the call it was nested
   * in going on (recursion, or a lambda sampled inside another), is covered
   * by taking its values when it ends inside another call; a candidate that
   * ends with no call running is taken when its scope closes. Other reports
   * made during a candidate (those of sampled lambdas nested in it) are
   * buffered as before, in a sink made when the first one comes. The values
   * replayed this way have no evaluation time and no frame, so a one-shot
   * (InFrame) visualization of a body expression gets no value from a call
   * that is sampled only because it was the last.
   */

  /**
   * The reports of a kept candidate's recorded values (Note [A Candidate Call Records Its Values]).
   *
   * @param call the candidate
   * @return the reports, or {@code null} if the instrument records nothing
   */
  private Runnable valuesOf(Call call) {
    return candidateValues == null ? null : candidateValues.apply(call.stamp);
  }

  /**
   * Holds the responses the execution's thread sends while the remaining candidates' reports are
   * replayed, so that an interrupted replay sends none of them.
   */
  public interface Outbox {
    /** Starts holding the responses the current thread sends. */
    void hold();

    /**
     * Stops holding the current thread's responses.
     *
     * @param send whether the held responses are sent or dropped
     */
    void release(boolean send);
  }

  /**
   * A selected lambda, where it is written.
   *
   * @param lambda the lambda's id and source range
   * @param module the module whose source holds the lambda
   * @param hosts the ids of the expressions holding the lambda: those it is written in
   */
  public record Selected(SampledLambda lambda, Module module, Set<UUID> hosts) {
    public Selected {
      hosts = Set.copyOf(hosts);
    }
  }

  /* Note [Only The Entered Function's Lambdas Are Sampled]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A lambda's source range is a pair of character offsets into its module's
   * source, so it means nothing in another module, and the selections of a
   * context outlive the frame they were made in (the IDE may enter another
   * function while a frame is open). An execution therefore samples only the
   * selected lambdas written inside the function it enters: in that
   * function's module and within its source section. Elsewhere the offsets
   * would pick unrelated nodes, and a lambda of the entered function would
   * be counted under the id of a lambda of another one.
   */

  private final Supplier<List<Selected>> resolve;
  private final Map<UUID, Integer> allSelections;
  private final Set<UUID> unanswered;
  private final Outbox outbox;
  // the sampled lambdas held by each host: Note [A Run That Takes The Host From The Cache Reports
  // Nothing]
  private Map<UUID, List<UUID>> lambdasByHost = Map.of();
  // the hosts of the unanswered selections: Note [A Selection Is Answered Once]
  private Set<UUID> computedHosts = Set.of();
  // the lambdas whose host, or own value, came from the cache
  private final Set<UUID> fromCache = new HashSet<>();
  // the selections of the entered function only
  private Map<UUID, Integer> selections = Map.of();
  private List<SampledLambda> lambdas = List.of();
  private Module module;
  private final List<Sample> samples = new ArrayList<>();
  private final Scope top = new Scope(new Sink(null, samples));
  private final ArrayDeque<Call> calls = new ArrayDeque<>();
  // the last stamp given to a CANDIDATE: Note [A Candidate Call Records Its Values]
  private int lastStamp;
  // turns the values recorded during a candidate into its reports
  private java.util.function.IntFunction<Runnable> candidateValues;
  private boolean finished;
  // how many runs of visualization code are under way: Note [Visualization Code Is Not Counted]
  private int uncounted;

  /**
   * Creates a sampler for one execution. Nothing is sampled until {@link #enter(SourceSection)}
   * says which function runs.
   *
   * @param selections the selected call (1-based) of each sampled lambda
   * @param unanswered the selected lambdas no run has answered yet (Note [A Selection Is Answered
   *     Once])
   * @param resolve finds the selected lambdas, with their source ranges and modules, when the
   *     execution enters the function (Note [Selections Are Resolved When The Run Enters The
   *     Function] in ProgramExecutionSupport)
   * @param outbox holds the responses sent by the replay at the end of the execution
   */
  public CallSampler(
      Map<UUID, Integer> selections,
      Set<UUID> unanswered,
      Supplier<List<Selected>> resolve,
      Outbox outbox) {
    this.resolve = resolve;
    this.allSelections = Map.copyOf(selections);
    this.unanswered = Set.copyOf(unanswered);
    this.outbox = outbox;
  }

  /**
   * Restricts sampling to the selected lambdas written inside the function an execution enters
   * (Note [Only The Entered Function's Lambdas Are Sampled]).
   *
   * @param function the source section of the entered function, or {@code null} if it has none
   * @return whether any selected lambda is written inside it
   */
  public boolean enter(SourceSection function) {
    if (function == null || !function.isAvailable()) {
      return false;
    }
    var from = function.getCharIndex();
    var to = function.getCharEndIndex();
    var inside = new ArrayList<SampledLambda>();
    var insideSelections = new HashMap<UUID, Integer>();
    var byHost = new HashMap<UUID, List<UUID>>();
    var computed = new HashSet<UUID>();
    Module owner = null;
    for (var s : resolve.get()) {
      var lambda = s.lambda();
      if (s.module().isModuleSource(function.getSource())
          && from <= lambda.start()
          && lambda.start() < to
          && allSelections.containsKey(lambda.id())) {
        inside.add(lambda);
        insideSelections.put(lambda.id(), allSelections.get(lambda.id()));
        owner = s.module();
        for (var host : s.hosts()) {
          byHost.computeIfAbsent(host, h -> new ArrayList<>()).add(lambda.id());
        }
        if (unanswered.contains(lambda.id())) {
          computed.addAll(s.hosts());
        }
      }
    }
    lambdas = List.copyOf(inside);
    selections = Map.copyOf(insideSelections);
    lambdasByHost = Map.copyOf(byHost);
    computedHosts = Set.copyOf(computed);
    module = owner;
    return !lambdas.isEmpty();
  }

  /**
   * @return the sampled lambdas of the entered function, with their source ranges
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
   * @param expressionId an expression id
   * @return whether it is a sampled lambda
   */
  boolean isSampledLambda(UUID expressionId) {
    return selections.containsKey(expressionId);
  }

  /**
   * Whether the cache may answer an expression: not when it holds a lambda whose selection is
   * unanswered (Note [A Selection Is Answered Once]).
   *
   * @param expressionId the expression's id
   * @return {@code false} if the expression must be computed
   */
  boolean mayAnswerFromCache(UUID expressionId) {
    return !computedHosts.contains(expressionId);
  }

  /**
   * Records that the cache answered an expression: the sampled lambdas it holds, or the lambda it
   * is, are not reported unless they are called (Note [A Run That Takes The Host From The Cache
   * Reports Nothing]).
   *
   * @param expressionId the expression's id
   */
  void onAnsweredFromCache(UUID expressionId) {
    var held = lambdasByHost.get(expressionId);
    if (held != null) {
      fromCache.addAll(held);
    }
    if (selections.containsKey(expressionId)) {
      fromCache.add(expressionId);
    }
  }

  /**
   * @return whether a call of a sampled lambda is running
   */
  boolean inCall() {
    return !calls.isEmpty();
  }

  /**
   * @return whether the expressions evaluated now report: outside the calls of sampled lambdas, or
   *     in a sampled or candidate call
   */
  boolean isReporting() {
    var call = calls.peek();
    return call == null || call.mode != Mode.SKIPPED;
  }

  /**
   * @return the stamp of the running call if it is a CANDIDATE, {@code 0} otherwise (Note [A
   *     Candidate Call Records Its Values])
   */
  int candidateCall() {
    var call = calls.peek();
    return call == null ? 0 : call.stamp;
  }

  /**
   * Gives the sampler what turns the values recorded during a candidate into its reports.
   *
   * @param candidateValues the reports of the values recorded during the candidate with the given
   *     stamp
   */
  void setCandidateValues(java.util.function.IntFunction<Runnable> candidateValues) {
    this.candidateValues = candidateValues;
  }

  /**
   * Whether a tail call leaving the body of the running call runs in place, or goes on to the
   * caller's loop and ends the call (Note [A Tail Call Leaving A Sampled Body] in
   * IdExecutionInstrument).
   *
   * @param targetLambda the sampled lambda the tail call calls, or {@code null}
   * @param reportsValue whether an expression asks, to report the call's result as its value
   * @return {@code true} to run it in place
   */
  boolean runsTailCallInPlace(UUID targetLambda, boolean reportsValue) {
    var call = calls.peek();
    if (call == null) {
      return true;
    }
    if (reportsValue && call.mode == Mode.SAMPLED) {
      // one level more, once per scope, to show the value of the expression that makes it
      return true;
    }
    if (targetLambda != null && isRunning(targetLambda)) {
      // a further call of a running lambda: the loop keeps the stack bounded
      return false;
    }
    // a recursive call lets its tail calls go on, so recursion through other functions loops too
    return !isRunningBelow(call);
  }

  private boolean isRunning(UUID lambdaId) {
    for (var call : calls) {
      if (call.lambdaId.equals(lambdaId)) {
        return true;
      }
    }
    return false;
  }

  private boolean isRunningBelow(Call top) {
    var first = true;
    for (var call : calls) {
      if (first) {
        first = false;
      } else if (call.lambdaId.equals(top.lambdaId)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Records that the expression of a sampled lambda was evaluated, so that it gets a sample even
   * when it is never called.
   *
   * @param lambdaId the lambda's id
   */
  void onLambdaCreated(UUID lambdaId) {
    var scope = currentScope();
    if (scope != null) {
      scope.counter(lambdaId);
    }
  }

  /**
   * A call of a sampled lambda starts.
   *
   * @param lambdaId the lambda's id
   */
  void onLambdaEnter(UUID lambdaId) {
    if (finished || uncounted > 0) {
      // code run by the replay of a candidate's reports (the samples are taken already), or
      // visualization code (Note [Visualization Code Is Not Counted]): a call that is not
      // counted must not report (Note [Sampling One Call Of A Lambda])
      calls.push(ignored(lambdaId));
      return;
    }
    var selected = selections.get(lambdaId);
    // a lambda entered again before its call ends (recursion) makes a further call of the same
    // lambda, counted with the running one: Note [A Sampled Lambda Called Within Itself]
    var running = runningCallOf(lambdaId);
    var scope = running != null ? running.scope : currentScope();
    if (scope == null || selected == null) {
      calls.push(ignored(lambdaId));
      return;
    }
    var counter = running != null ? running.counter : scope.counter(lambdaId);
    var number = ++counter.total;
    // a new call means the previous candidate was not the last call
    counter.candidate = null;
    if (number < selected) {
      calls.push(new Call(lambdaId, number, Mode.CANDIDATE, scope, counter, ++lastStamp));
    } else {
      var mode = number == selected ? Mode.SAMPLED : Mode.SKIPPED;
      calls.push(new Call(lambdaId, number, mode, scope, counter, 0));
    }
  }

  private Call ignored(UUID lambdaId) {
    return new Call(lambdaId, 0, Mode.SKIPPED, null, null, 0);
  }

  /**
   * Runs visualization code: the sampled lambdas it calls are neither counted nor reported (Note
   * [Visualization Code Is Not Counted]).
   *
   * @param code the code
   */
  void runUncounted(Runnable code) {
    uncounted++;
    try {
      code.run();
    } finally {
      uncounted--;
    }
  }

  /* Note [Visualization Code Is Not Counted]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A visualization runs while the program runs: an attached one when its
   * expression's value is reported, a one-shot (InFrame) one in the frame of
   * the expression. It may call a sampled lambda (`b 99` on a body of `a`).
   * Such a call is not one of the program's: counted, it would add a call,
   * and inside a sampled call even a second sample for the lambda, and its
   * body's values would replace those of the sampled call. So while
   * visualization code runs, calls of sampled lambdas are ignored, as after
   * the run's samples are taken.
   */

  /* Note [A Sampled Lambda Called Within Itself]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A lambda can run again before its call ends: a lambda bound to a name
   * that calls itself, or one passed to itself. Each run of the body is a
   * further call of the same lambda, numbered in the order the calls start
   * and counted in the counter of the running call, not in a scope of its
   * own (which would restart from 1 and give several samples for one id).
   * The calls still nest: while the inner call runs, the body's expressions
   * report according to the inner call's mode, and the outer call's mode
   * applies again once it returns. A CANDIDATE that has been overtaken by a
   * later call while it ran is not the last call, so it is not kept.
   */

  private Call runningCallOf(UUID lambdaId) {
    if (calls.isEmpty()) {
      return null;
    }
    for (var call : calls) {
      if (call.counter != null && call.lambdaId.equals(lambdaId)) {
        return call;
      }
    }
    return null;
  }

  /**
   * A call of a sampled lambda ends.
   *
   * @param lambdaId the lambda's id
   * @param failed whether it returned a dataflow error or was left by a panic
   */
  void onLambdaExit(UUID lambdaId, boolean failed) {
    var call = calls.peek();
    if (call == null || !call.lambdaId.equals(lambdaId)) {
      LOGGER.warn("Unbalanced end of a call of {}", lambdaId);
      return;
    }
    calls.pop();
    var counter = call.counter;
    if (counter == null) {
      return;
    }
    if (failed) {
      counter.failed++;
      // with recursion the calls end in the reverse order they started
      if (counter.firstFailed == null || call.number < counter.firstFailed) {
        counter.firstFailed = call.number;
      }
    }
    if (call.inner != null) {
      call.inner.close();
    }
    if (call.mode == Mode.CANDIDATE && call.number == counter.total) {
      // Note [A Sampled Lambda Called Within Itself]
      counter.candidate = call;
      if (!calls.isEmpty()) {
        // Note [A Candidate Call Records Its Values]: the call it ran in may run its body again
        call.values = valuesOf(call);
      }
    }
  }

  /**
   * Sends, keeps or drops a report of an expression evaluated while a call of a sampled lambda
   * runs.
   *
   * @param report the report: updating the cache and sending the value
   */
  void report(Runnable report) {
    var call = calls.peek();
    if (call == null) {
      report.run();
    } else {
      var sink = call.sink();
      if (sink != null) {
        sink.report(report);
      }
    }
  }

  /**
   * Ends the execution: sends the reports of the remaining candidates and records the samples.
   * Called once, on the execution's thread.
   *
   * <p>An interrupted (aborted) execution sends and records nothing: its counts are incomplete and
   * the next execution replaces it. That holds also when the interrupt comes while the remaining
   * candidates' reports are replayed (they run visualizations): the responses the replay sent are
   * held until it ends (the {@link Outbox}), so they are dropped with the samples, and the
   * interrupt goes on.
   *
   * @param interrupted tells whether the execution is interrupted; asked before and after the
   *     replay
   */
  public void finish(BooleanSupplier interrupted) {
    if (finished) {
      return;
    }
    finished = true;
    if (interrupted.getAsBoolean()) {
      calls.clear();
      // an inner scope that closed in a sampled call has already recorded its samples here
      samples.clear();
      return;
    }
    if (!calls.isEmpty()) {
      LOGGER.warn("Execution ended inside {} call(s) of sampled lambdas", calls.size());
      calls.clear();
    }
    var send = false;
    outbox.hold();
    try {
      try {
        top.close();
      } catch (RuntimeException ex) {
        if (interrupted.getAsBoolean()) {
          samples.clear();
          throw ex;
        }
        // a candidate's reports failed otherwise; the counts are kept
        LOGGER.warn("Reporting the sampled call failed", ex);
      }
      if (interrupted.getAsBoolean()) {
        samples.clear();
      } else {
        send = true;
      }
    } finally {
      outbox.release(send);
    }
  }

  /**
   * @return the samples of the execution, once it {@link #finish(boolean) finished}
   */
  public List<Sample> samples() {
    return Collections.unmodifiableList(samples);
  }

  private Scope currentScope() {
    var call = calls.peek();
    return call == null ? top : call.inner();
  }
}

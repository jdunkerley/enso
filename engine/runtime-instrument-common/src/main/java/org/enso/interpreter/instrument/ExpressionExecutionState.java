package org.enso.interpreter.instrument;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;

/** The expressions that are to be evaluated once in an execution environment of their own. */
public final class ExpressionExecutionState {

  /* Note [A Node Is Run Once In Its Own Environment]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The user runs one node in Live, so that it writes. That is no run of its own: the next run of
   * the program evaluates the node in Live, and the rest as ever.
   *
   * The wish is used up when the node is entered, whatever comes of it. It was used up when the
   * value was reported, so a node that did not get to report one, because of an interrupt or a
   * stack overflow, wrote again in the next run, which nobody had asked for (#1220).
   *
   * An edit or a step aborts the run and asks for another one, and the user still waits for the
   * node to write. That holds: a program that has started goes on and comes to the node; one that
   * has not never entered it, so the next run does.
   *
   * The node is invalidated when the wish is made, so that it is evaluated at all. A program that
   * started before that can come to it too: the job of a run is aborted at once, its program goes
   * on (#996). It must not take the wish. It can be of older code, and what it computes is not kept
   * (Note [A Run Writes Nothing That Changed Since It Started] in CallSampleGuard): the run that
   * was asked for then evaluated the node again, in the environment of the project, and the user
   * saw a dry run in place of what was written. So wishes are numbered, and a run knows how many
   * there were when it started.
   *
   * An interrupt is for what runs and for what waits. A wish from before it does not count any
   * more. As commands can run in another order than they arrived in, interrupts are numbered on
   * arrival, and a wish knows how many there were by then. It is asked each time whether it still
   * counts, so nothing has to be taken out, and no wish can come in too late for that. An interrupt
   * is made known before it reaches the program: a node that is entered too early to see it is
   * interrupted.
   */

  private final Map<UUID, Wish> wishes = new HashMap<>();
  private final AtomicLong appliedConfigs = new AtomicLong();

  /** The number of the last wish. */
  private long lastWish = 0;

  /**
   * @param isInterrupted whether an interrupt came after the request
   */
  private record Wish(
      ExecutionEnvironment environment, BooleanSupplier isInterrupted, long number) {}

  /** A run of a program, as far as wishes go. */
  public final class Run {
    private final long wishesBefore;

    /** The environments of expressions that are evaluated for the sake of another one. */
    private final Map<UUID, ExecutionEnvironment> ofThisRun = new HashMap<>();

    private Run(long wishesBefore) {
      this.wishesBefore = wishesBefore;
    }

    /** Evaluates expressions in an environment, if nobody has asked for them in another one. */
    public void evaluateIn(ExecutionEnvironment environment, Iterable<UUID> expressionIds) {
      expressionIds.forEach(id -> ofThisRun.put(id, environment));
    }

    /**
     * Uses up what was asked for an expression, which is entered now, before the run started.
     *
     * @return the environment to evaluate it in, or {@code null} for that of the run
     */
    public ExecutionEnvironment takeExecutionEnvironment(UUID expressionId) {
      var wish = ExpressionExecutionState.this.takeExecutionEnvironment(expressionId, wishesBefore);
      if (wish != null) {
        return wish;
      }
      var environment = ofThisRun.get(expressionId);
      if (environment != null) {
        appliedConfigs.incrementAndGet();
      }
      return environment;
    }

    /**
     * Whether some expression is to be evaluated in an environment that lets it write, if the run
     * comes to it.
     *
     * @param exists whether an expression is still part of the program
     */
    public boolean mayWrite(Predicate<UUID> exists) {
      return ExpressionExecutionState.this.mayWrite(exists, wishesBefore);
    }
  }

  /** The program of a run starts. */
  public synchronized Run startRun() {
    return new Run(lastWish);
  }

  /**
   * @param expressionConfigs the environments, by expression
   * @param isInterrupted whether an interrupt came after the request for them; they do not count
   *     then
   */
  public synchronized void setExpressionConfigs(
      Map<UUID, ExecutionEnvironment> expressionConfigs, BooleanSupplier isInterrupted) {
    expressionConfigs.forEach(
        (id, environment) -> wishes.put(id, new Wish(environment, isInterrupted, ++lastWish)));
  }

  /**
   * How many expressions have been evaluated in an execution environment of their own so far. If it
   * changes during a run, some value of the run was computed in another environment than the run's.
   */
  public long appliedConfigs() {
    return appliedConfigs.get();
  }

  private synchronized boolean mayWrite(Predicate<UUID> exists, long wishesBefore) {
    return wishes.entrySet().stream()
        .filter(wish -> wish.getValue().number <= wishesBefore)
        .filter(wish -> wish.getValue().environment.isOutputEnabled())
        .filter(wish -> !wish.getValue().isInterrupted.getAsBoolean())
        .anyMatch(wish -> exists.test(wish.getKey()));
  }

  private synchronized ExecutionEnvironment takeExecutionEnvironment(
      UUID expressionId, long wishesBefore) {
    var wish = wishes.get(expressionId);
    if (wish == null || wish.number > wishesBefore) {
      return null;
    }
    wishes.remove(expressionId);
    if (wish.isInterrupted.getAsBoolean()) {
      return null;
    }
    appliedConfigs.incrementAndGet();
    return wish.environment;
  }
}

package org.enso.interpreter.instrument;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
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
   * An interrupt is for what runs and for what waits. A wish from before it does not count any
   * more. As commands can run in another order than they arrived in, interrupts are numbered on
   * arrival, and a wish knows how many there were by then. It is asked each time whether it still
   * counts, so nothing has to be taken out, and no wish can come in too late for that. An interrupt
   * is made known before it reaches the program: a node that is entered too early to see it is
   * interrupted.
   */

  private final Map<UUID, Wish> wishes = new HashMap<>();
  private final AtomicLong appliedConfigs = new AtomicLong();

  /**
   * @param isInterrupted whether an interrupt came after the request
   */
  private record Wish(ExecutionEnvironment environment, BooleanSupplier isInterrupted) {}

  /**
   * @param expressionConfigs the environments, by expression
   * @param isInterrupted whether an interrupt came after the request for them; they do not count
   *     then
   */
  public synchronized void setExpressionConfigs(
      Map<UUID, ExecutionEnvironment> expressionConfigs, BooleanSupplier isInterrupted) {
    expressionConfigs.forEach(
        (id, environment) -> wishes.put(id, new Wish(environment, isInterrupted)));
  }

  /**
   * How many expressions have been evaluated in an execution environment of their own so far. If it
   * changes during a run, some value of the run was computed in another environment than the run's.
   */
  public long appliedConfigs() {
    return appliedConfigs.get();
  }

  /**
   * Uses up what was asked for an expression, which is entered now.
   *
   * @return the environment to evaluate it in, or {@code null} for that of the run
   */
  public synchronized ExecutionEnvironment takeExecutionEnvironment(UUID expressionId) {
    var wish = wishes.remove(expressionId);
    if (wish == null || wish.isInterrupted.getAsBoolean()) {
      return null;
    }
    appliedConfigs.incrementAndGet();
    return wish.environment;
  }
}

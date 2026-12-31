package org.enso.interpreter.instrument;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;

/** The expressions that are to be evaluated once in an execution environment of their own. */
public final class ExpressionExecutionState {

  private final Map<UUID, Config> expressionConfigs = new HashMap<>();
  private final AtomicLong appliedConfigs = new AtomicLong();

  /**
   * @param isStopped whether the request was stopped since (Note [A Stop Reaches What Has Not
   *     Started] in {@code ExecuteJob})
   */
  private record Config(ExecutionEnvironment environment, BooleanSupplier isStopped) {}

  /**
   * @param expressionConfigs the environments, by expression
   * @param isStopped whether the request for them was stopped; they do not count then
   */
  public void setExpressionConfigs(
      Map<UUID, ExecutionEnvironment> expressionConfigs, BooleanSupplier isStopped) {
    expressionConfigs.forEach(
        (id, environment) -> this.expressionConfigs.put(id, new Config(environment, isStopped)));
  }

  public void setExpressionExecuted(UUID expressionId) {
    var config = expressionConfigs.remove(expressionId);
    if (config != null && !config.isStopped.getAsBoolean()) {
      appliedConfigs.incrementAndGet();
    }
  }

  /**
   * How many expressions have been evaluated in an execution environment of their own so far. If it
   * changes during a run, some value of the run was computed in another environment than the run's.
   */
  public long appliedConfigs() {
    return appliedConfigs.get();
  }

  /**
   * @return the environment to evaluate the expression in, or {@code null} for that of the run
   */
  public ExecutionEnvironment getExecutionEnvironment(UUID expressionId) {
    var config = expressionConfigs.get(expressionId);
    return config == null || config.isStopped.getAsBoolean() ? null : config.environment;
  }
}

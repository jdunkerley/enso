package org.enso.interpreter.instrument;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;

public final class ExpressionExecutionState {

  private final Map<UUID, ExecutionEnvironment> expressionConfigs;
  private final AtomicLong appliedConfigs = new AtomicLong();

  public ExpressionExecutionState() {
    this.expressionConfigs = new HashMap<>();
  }

  public ExpressionExecutionState(Map<UUID, ExecutionEnvironment> expressionConfigs) {
    this.expressionConfigs = expressionConfigs;
  }

  public void setExpressionConfigs(Map<UUID, ExecutionEnvironment> expressionConfigs) {
    this.expressionConfigs.putAll(expressionConfigs);
  }

  public void setExpressionExecuted(UUID expressionId) {
    if (expressionConfigs.remove(expressionId) != null) {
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

  public ExecutionEnvironment getExecutionEnvironment(UUID expressionId) {
    return expressionConfigs.get(expressionId);
  }
}

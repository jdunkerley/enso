package org.enso.interpreter.instrument.execution;

import java.util.UUID;

public interface ExecutionHooks {

  /**
   * Add a hook to run before the next execution of any context.
   *
   * @param hook the runnable hook
   */
  void add(Runnable hook);

  /**
   * Add a hook to run before the next Live execution of a context. Another execution leaves it
   * (Note [A Live Run Invalidates For Itself] in {@code ExecuteJob}).
   *
   * @param contextId the context
   * @param hook the runnable hook
   */
  void addForLiveRun(UUID contextId, Runnable hook);

  /**
   * Consume and run the stored hooks that an execution is to run.
   *
   * @param contextId the context to be executed
   * @param isLive whether the execution is a Live one
   */
  void run(UUID contextId, boolean isLive);

  /**
   * Whether {@link #run} would run a hook now.
   *
   * @param contextId the context to be executed
   * @param isLive whether the execution is a Live one
   */
  boolean hasHooks(UUID contextId, boolean isLive);
}

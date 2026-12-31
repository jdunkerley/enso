package org.enso.interpreter.instrument.execution;

public interface ExecutionHooks {

  /**
   * Add a hook to run before the next execution of any context.
   *
   * @param hook the runnable hook
   */
  void add(Runnable hook);

  /**
   * Add a hook to run before the Live execution of a request, or of an equal one. Another execution
   * leaves it (Note [A Live Run Invalidates For Itself] in {@code ExecuteJob}).
   *
   * @param request the request
   * @param hook the runnable hook
   */
  void addForLiveRun(LiveRequest request, Runnable hook);

  /**
   * Consume and run the stored hooks that an execution is to run.
   *
   * @param liveRequestOrNull the request of a Live execution, or {@code null} for another one
   */
  void run(LiveRequest liveRequestOrNull);

  /**
   * Whether {@link #run} would run a hook now.
   *
   * @param liveRequestOrNull the request of a Live execution, or {@code null} for another one
   */
  boolean hasHooks(LiveRequest liveRequestOrNull);

  /**
   * Remove the hooks of a Live execution that will not be.
   *
   * @param request the request of the execution
   */
  void drop(LiveRequest request);
}

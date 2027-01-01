package org.enso.interpreter.instrument.execution;

import java.util.UUID;
import org.enso.interpreter.instrument.job.BackgroundJob;
import org.enso.interpreter.instrument.job.Job;

public interface JobProcessor {

  /**
   * Runs a job with the provided context.
   *
   * @param job a job to execute
   * @return the future result of an asynchronous computation
   */
  <T> scala.concurrent.Future<T> run(Job<T> job);

  /**
   * Runs a job with the provided context in the background.
   *
   * @param job a job to execute
   * @return the future result of an asynchronous computation
   */
  <T> void runBackground(BackgroundJob<T> job);

  /**
   * Whether an execution of what a context shows now is waiting to start: in the queue, or for an
   * equal one to end.
   *
   * @param contextId the context
   */
  boolean isExecutionQueued(UUID contextId);

  /** Stops the job processor. */
  void stop();
}

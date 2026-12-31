package org.enso.interpreter.service;

import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * A task on the guest thread that a job asks for and waits for on its own thread, holding its locks
 * (Note [An Aborted Job Compiles Nothing] in {@link ExecutionService}).
 *
 * <p>A task derived from this one ({@code thenApply} and the like) is a plain future, on purpose:
 * giving that one up would leave this one in the queue. Wait for the task itself, and convert its
 * result afterwards.
 */
public final class GuestTask<T> extends CompletableFuture<T> {
  /** Set by the guest thread when it starts the task, or by the job to keep it from doing so. */
  private final AtomicBoolean taken = new AtomicBoolean();

  private GuestTask() {}

  /**
   * Submits a task.
   *
   * @param executor runs it on the guest thread, or at once if called on one
   * @param action what the task does
   */
  static <T> GuestTask<T> submit(
      Function<Supplier<T>, CompletableFuture<T>> executor, Supplier<T> action) {
    var task = new GuestTask<T>();
    executor
        .apply(
            () -> {
              // the gate is here, at the last moment: the guest thread can have picked the task up
              // and not yet have come this far when the job gives it up
              if (!task.taken.compareAndSet(false, true)) {
                throw new CancellationException("The job was aborted");
              }
              return action.get();
            })
        .whenComplete(
            (value, error) -> {
              if (error == null) {
                task.complete(value);
              } else {
                task.completeExceptionally(error);
              }
            });
    return task;
  }

  /** A task that has failed. */
  static <T> GuestTask<T> failed(Throwable error) {
    var task = new GuestTask<T>();
    task.completeExceptionally(error);
    return task;
  }

  /**
   * Gives the task up, unless the guest thread has started it.
   *
   * @return whether it will never start
   */
  boolean revoke() {
    if (taken.compareAndSet(false, true)) {
      cancel(false);
      return true;
    }
    return false;
  }

  /**
   * Waits for the task. If the waiting job is aborted meanwhile, a task that has not started never
   * does; one that has started goes on without the job.
   *
   * @return its result
   */
  public T await() throws InterruptedException, ExecutionException {
    try {
      return get();
    } catch (InterruptedException ex) {
      revoke();
      throw ex;
    }
  }

  /**
   * Waits for the task as {@link #await} does, but if the job is aborted when the task has started,
   * waits on until the task has ended: for a task that needs the locks the job holds.
   *
   * @return its result
   */
  T awaitEnd() throws InterruptedException, ExecutionException {
    try {
      var result = get();
      // an abort can come just as the task ends; whoever waits here must not go on then
      if (Thread.interrupted()) {
        throw new InterruptedException();
      }
      return result;
    } catch (InterruptedException ex) {
      if (!revoke()) {
        while (!isDone()) {
          try {
            get();
          } catch (InterruptedException | ExecutionException | CancellationException ignored) {
            // the first interrupt is the one reported
          }
        }
      }
      throw ex;
    }
  }
}

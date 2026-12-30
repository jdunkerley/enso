package org.enso.interpreter.service;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import org.junit.After;
import org.junit.Test;

/** The tasks of an aborted job (Note [An Aborted Job Compiles Nothing] in ExecutionService). */
public class GuestTaskTest {
  /** A guest thread that takes its next step when the test says so. */
  private static final class Guest {
    private final ArrayList<Runnable> picked = new ArrayList<>();

    /**
     * The guest thread picks the task up at once, but pauses before it calls it: {@link
     * CompletableFuture#supplyAsync} has found the future not cancelled by then.
     */
    <T> CompletableFuture<T> submit(Supplier<T> action) {
      var future = new CompletableFuture<T>();
      picked.add(
          () -> {
            try {
              future.complete(action.get());
            } catch (Throwable ex) {
              future.completeExceptionally(ex);
            }
          });
      return future;
    }

    void goOn() {
      picked.forEach(Runnable::run);
      picked.clear();
    }
  }

  private final Guest guest = new Guest();
  private final AtomicBoolean ran = new AtomicBoolean();

  private GuestTask<String> submit() {
    return GuestTask.submit(
        guest::submit,
        () -> {
          ran.set(true);
          return "value";
        });
  }

  @After
  public void clearInterrupt() {
    Thread.interrupted();
  }

  @Test
  public void aTaskPickedUpBeforeTheAbortDoesNotStartAfterIt() {
    var task = submit();
    Thread.currentThread().interrupt();
    assertThrows(InterruptedException.class, task::await);

    guest.goOn();

    assertFalse("The task of an aborted job ran", ran.get());
    assertTrue(task.isCancelled());
  }

  @Test
  public void awaitEndDoesNotStartATaskAfterTheAbortEither() {
    var task = submit();
    Thread.currentThread().interrupt();
    assertThrows(InterruptedException.class, task::awaitEnd);

    guest.goOn();

    assertFalse("The task of an aborted job ran", ran.get());
  }

  @Test
  public void awaitEndReportsAnAbortThatComesAsTheTaskEnds() {
    var task = submit();
    guest.goOn();
    Thread.currentThread().interrupt();

    assertThrows(InterruptedException.class, task::awaitEnd);
    assertTrue(ran.get());
  }

  @Test
  public void awaitEndWaitsForATaskThatHasStarted() throws Exception {
    var gate = new CompletableFuture<Void>();
    var started = new CompletableFuture<Void>();
    var ended = new AtomicBoolean();
    var task =
        GuestTask.submit(
            CompletableFuture::supplyAsync,
            () -> {
              started.complete(null);
              gate.join();
              ended.set(true);
              return "value";
            });
    var endedBefore = new AtomicReference<Boolean>();
    var job =
        new Thread(
            () -> {
              try {
                task.awaitEnd();
              } catch (InterruptedException ex) {
                endedBefore.set(ended.get());
              } catch (ExecutionException ex) {
                throw new AssertionError(ex);
              }
            });
    started.get();
    job.start();
    job.interrupt();
    // the interrupt is gone once the job has seen it; it waits on, uninterrupted
    while (job.isInterrupted() || job.getState() != Thread.State.WAITING) {
      assertTrue("The job let go of a task that runs", job.isAlive());
      Thread.onSpinWait();
    }
    job.interrupt();
    gate.complete(null);
    job.join();

    assertEquals(Boolean.TRUE, endedBefore.get());
  }

  @Test
  public void aStartedTaskCannotBeRevoked() throws Exception {
    var self = new AtomicReference<GuestTask<String>>();
    self.set(
        GuestTask.submit(
            guest::submit,
            () -> {
              assertFalse(self.get().revoke());
              return "value";
            }));
    guest.goOn();

    assertEquals("value", self.get().await());
  }

  @Test
  public void aFailureKeepsItsCause() {
    var error = new IllegalStateException("failed");
    var task =
        GuestTask.submit(
            CompletableFuture::supplyAsync,
            () -> {
              throw error;
            });

    assertSame(error, assertThrows(ExecutionException.class, task::await).getCause());
    assertSame(
        error,
        assertThrows(ExecutionException.class, GuestTask.failed(error)::await).getCause());
  }
}

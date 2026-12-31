package org.enso.interpreter.runtime;

import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;

import com.oracle.truffle.api.interop.TruffleObject;
import java.time.Duration;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;
import org.enso.common.RuntimeOptions;
import org.enso.runtime.utils.ThreadUtils;
import org.enso.test.utils.ContextUtils;
import org.junit.ClassRule;
import org.junit.Test;

/** Several guest threads (Note [Idle Guest Threads End] in ThreadExecutors). */
public class IdleGuestThreadTest {
  @ClassRule
  public static final ContextUtils ctxRule =
      ContextUtils.newBuilder()
          .withModifiedContext(bldr -> bldr.option(RuntimeOptions.GUEST_PARALLELISM, "2"))
          .build();

  /**
   * The first look-up of a Java class initializes a language, for which Truffle waits until every
   * thread in the context has passed a safepoint, also a guest thread that waits for work.
   */
  @Test
  public void aLanguageIsInitializedBesideAnIdleGuestThread() throws Exception {
    var context = ctxRule.ensoContext();
    var threads = context.getThreadManager();
    // two tasks at once, so that both threads are there; then one of them has nothing to do
    var both = new CyclicBarrier(2);
    var first = threads.submit((Supplier<Thread>) () -> meet(both));
    var second = threads.submit((Supplier<Thread>) () -> meet(both));
    assertNotEquals(first.get(60, TimeUnit.SECONDS), second.get(60, TimeUnit.SECONDS));

    var lookUp =
        threads.submit(
            (Supplier<TruffleObject>) () -> context.lookupJavaClass(null, "java.lang.String"));
    // this thread is in the context as well: it lets safepoints pass while it waits
    if (!ThreadExecutors.waitFor(step -> isDone(lookUp, step), Duration.ofSeconds(30))) {
      var dump = ThreadUtils.dumpAllStacktraces("The look-up is stuck");
      // ends the idle thread, so that the look-up goes on and the context can be closed
      threads.shutdownNow();
      throw new AssertionError(dump);
    }
    assertNotNull(lookUp.get());
  }

  private static boolean isDone(Future<?> future, Duration time) throws InterruptedException {
    try {
      future.get(time.toNanos(), TimeUnit.NANOSECONDS);
      return true;
    } catch (TimeoutException ex) {
      return false;
    } catch (ExecutionException ex) {
      return true;
    }
  }

  private static Thread meet(CyclicBarrier barrier) {
    try {
      barrier.await(60, TimeUnit.SECONDS);
      return Thread.currentThread();
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
  }
}

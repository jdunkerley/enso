package org.enso.interpreter.runtime;

import static org.junit.Assert.assertNotNull;

import com.oracle.truffle.api.interop.TruffleObject;
import java.util.Arrays;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.enso.test.utils.ContextUtils;
import org.junit.Test;

/** Closing a context beside a guest thread (Note [Closing Lets Safepoints Pass]). */
public class ThreadManagerShutdownTest {
  /**
   * The first look-up of a Java class initializes a language, for which Truffle waits until every
   * thread in the context has passed a safepoint, also the one that closes the context.
   */
  @Test
  public void closesWhileTheGuestThreadInitializesALanguage() throws Exception {
    var ctx = ContextUtils.createDefault();
    var ensoContext = ctx.ensoContext();
    var closed = new CompletableFuture<Void>();
    var closing =
        new Thread(
            () -> {
              try {
                ctx.close();
                closed.complete(null);
              } catch (Throwable ex) {
                closed.completeExceptionally(ex);
              }
            },
            "closing");
    closing.setDaemon(true);
    Supplier<TruffleObject> lookUpOnceShuttingDown =
        () -> {
          // also ends if the close fails before it comes to the shutdown
          while (!isShuttingDown(closing) && !closed.isDone()) {
            Thread.onSpinWait();
          }
          return ensoContext.lookupJavaClass(null, "java.lang.String");
        };
    var lookUp = ensoContext.getThreadManager().submit(lookUpOnceShuttingDown);

    closing.start();
    closing.join(TimeUnit.SECONDS.toMillis(60));
    if (closing.isAlive()) {
      var stack = Arrays.toString(closing.getStackTrace());
      // an interrupt ends the wait for the guest thread; that one goes on when the closing thread
      // has left the context, so that neither outlives the test
      closing.interrupt();
      closing.join(TimeUnit.SECONDS.toMillis(30));
      throw new AssertionError(
          "Still closing (ended by an interrupt: " + !closing.isAlive() + "): " + stack);
    }

    closed.get();
    assertNotNull(lookUp.get(1, TimeUnit.SECONDS));
  }

  private static boolean isShuttingDown(Thread closing) {
    return Arrays.stream(closing.getStackTrace())
        .anyMatch(
            frame ->
                frame.getClassName().equals(ThreadExecutors.class.getName())
                    && frame.getMethodName().equals("shutdown"));
  }
}

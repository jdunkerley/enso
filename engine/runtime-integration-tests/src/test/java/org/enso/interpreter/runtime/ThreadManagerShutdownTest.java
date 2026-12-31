package org.enso.interpreter.runtime;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;

import com.oracle.truffle.api.interop.TruffleObject;
import java.util.Arrays;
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
    Supplier<TruffleObject> lookUpOnceShuttingDown =
        () -> {
          while (!isShuttingDown()) {
            Thread.onSpinWait();
          }
          return ensoContext.lookupJavaClass(null, "java.lang.String");
        };
    var lookUp = ensoContext.getThreadManager().submit(lookUpOnceShuttingDown);

    var closing = new Thread(ctx::close, "closing");
    closing.setDaemon(true);
    closing.start();
    closing.join(TimeUnit.SECONDS.toMillis(90));

    assertFalse(
        "Still closing: " + Arrays.toString(closing.getStackTrace()), closing.isAlive());
    assertNotNull(lookUp.get(1, TimeUnit.SECONDS));
  }

  private static boolean isShuttingDown() {
    return Thread.getAllStackTraces().values().stream()
        .flatMap(Arrays::stream)
        .anyMatch(
            frame ->
                frame.getClassName().equals(ThreadExecutors.class.getName())
                    && frame.getMethodName().equals("shutdown"));
  }
}

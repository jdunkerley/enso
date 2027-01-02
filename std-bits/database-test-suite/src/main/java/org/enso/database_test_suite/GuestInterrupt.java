package org.enso.database_test_suite;

import java.lang.reflect.InvocationTargetException;
import java.util.concurrent.Callable;
import java.util.function.Function;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Value;

/**
 * Interrupts running Enso code the way the engine does when an execution is interrupted or a call
 * times out: through its {@code ThreadManager}. An interrupt is not a panic, so {@code Panic.catch}
 * does not see it.
 *
 * <p>The engine's classes are not on this library's class path, hence the reflection.
 */
public final class GuestInterrupt {
  private GuestInterrupt() {}

  /**
   * Runs {@code action} as a guest task, which {@link #interrupt} ends.
   *
   * @return {@code true} if an interrupt ended the action, {@code false} if it ran to its end
   */
  public static boolean endsInterrupted(Function<Object, Value> action) throws Throwable {
    var manager = threadManager();
    Callable<Boolean> task =
        () -> {
          try {
            action.apply(null);
            return false;
          } catch (Throwable e) {
            if ((boolean) call(manager, "isInterrupted")) {
              return true;
            }
            throw e;
          }
        };
    try {
      var runAsTask = manager.getClass().getMethod("runAsTask", Callable.class);
      return (boolean) runAsTask.invoke(manager, task);
    } catch (InvocationTargetException e) {
      throw e.getCause();
    }
  }

  /** Interrupts what {@link #endsInterrupted} runs, at its next safepoint. */
  public static void interrupt() throws ReflectiveOperationException {
    call(threadManager(), "interruptThreads");
  }

  /** The same for a thread that does not run Enso code. To be made on one that does. */
  static Runnable interrupter() throws ReflectiveOperationException {
    var manager = threadManager();
    return () -> {
      try {
        call(manager, "interruptThreads");
      } catch (ReflectiveOperationException e) {
        throw new IllegalStateException(e);
      }
    };
  }

  private static Object threadManager() throws ReflectiveOperationException {
    var context = Context.getCurrent().getBindings("enso").invokeMember("leak_context");
    return call(context.asHostObject(), "getThreadManager");
  }

  private static Object call(Object target, String method) throws ReflectiveOperationException {
    return target.getClass().getMethod(method).invoke(target);
  }
}

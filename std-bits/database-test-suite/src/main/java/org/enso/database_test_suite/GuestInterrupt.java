package org.enso.database_test_suite;

import java.lang.reflect.InvocationTargetException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.function.Function;
import java.util.function.Supplier;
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
   * Runs {@code action} on another guest thread and waits for it. The calling thread is not
   * affected by {@link #interrupt}.
   *
   * @return {@code true} if an interrupt ended the action, {@code false} if it ran to its end
   */
  public static boolean endsInterrupted(Function<Object, Value> action) throws Exception {
    var manager = threadManager();
    Supplier<Boolean> task =
        () -> {
          try {
            action.apply(null);
            return false;
          } catch (Throwable e) {
            if (isInterrupted(manager)) {
              return true;
            }
            throw e;
          }
        };
    var submit = manager.getClass().getMethod("submit", Supplier.class);
    var future = (Future<?>) submit.invoke(manager, task);
    try {
      return (boolean) future.get();
    } catch (ExecutionException e) {
      if (e.getCause() instanceof Exception cause) {
        throw cause;
      }
      throw e;
    }
  }

  /**
   * Interrupts all guest threads that {@link #endsInterrupted} started, at their next safepoint.
   */
  public static void interrupt() {
    try {
      call(threadManager(), "interruptThreads");
    } catch (ReflectiveOperationException e) {
      throw new IllegalStateException("Cannot interrupt the guest threads.", e);
    }
  }

  /** Whether the current thread is a guest thread that was interrupted. */
  private static boolean isInterrupted(Object manager) {
    try {
      return (boolean) call(manager, "isInterrupted");
    } catch (ReflectiveOperationException e) {
      throw new IllegalStateException(e);
    }
  }

  private static Object threadManager() throws ReflectiveOperationException {
    var context = Context.getCurrent().getBindings("enso").invokeMember("leak_context");
    return call(context.asHostObject(), "getThreadManager");
  }

  private static Object call(Object target, String method) throws ReflectiveOperationException {
    try {
      return target.getClass().getMethod(method).invoke(target);
    } catch (InvocationTargetException e) {
      if (e.getCause() instanceof RuntimeException cause) {
        throw cause;
      }
      throw e;
    }
  }
}

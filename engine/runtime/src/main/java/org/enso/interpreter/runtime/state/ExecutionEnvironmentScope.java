package org.enso.interpreter.runtime.state;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.object.DynamicObjectLibrary;
import org.enso.interpreter.runtime.EnsoContext;

/**
 * Remembers the execution environment of the current thread, and puts it back when it is closed.
 *
 * <p>A thread without an environment of its own has that of the engine ({@link
 * EnsoContext#getGlobalExecutionEnvironment}), also after that changes. So if the thread had none,
 * it has none again: to set the one that applied would keep the thread in it.
 */
// DynamicObjectLibrary is deprecated since Truffle 25.1 (GR-36894); see GetStateNode.
@SuppressWarnings("deprecation")
public final class ExecutionEnvironmentScope implements AutoCloseable {
  private final State.Container state;
  private final Object before;

  private ExecutionEnvironmentScope(State.Container state) {
    this.state = state;
    this.before = library().getOrDefault(state, ExecutionEnvironment.class, null);
  }

  /** Remembers the environment of the current thread, and changes nothing. */
  @TruffleBoundary
  public static ExecutionEnvironmentScope open(EnsoContext context) {
    return new ExecutionEnvironmentScope(context.currentState().getContainer());
  }

  /** Remembers the environment of the current thread, and gives it another one. */
  @TruffleBoundary
  public static ExecutionEnvironmentScope open(
      EnsoContext context, ExecutionEnvironment environment) {
    var scope = open(context);
    library().put(scope.state, ExecutionEnvironment.class, environment);
    return scope;
  }

  @TruffleBoundary
  @Override
  public void close() {
    if (before == null) {
      library().removeKey(state, ExecutionEnvironment.class);
    } else {
      library().put(state, ExecutionEnvironment.class, before);
    }
  }

  private static DynamicObjectLibrary library() {
    return DynamicObjectLibrary.getUncached();
  }
}

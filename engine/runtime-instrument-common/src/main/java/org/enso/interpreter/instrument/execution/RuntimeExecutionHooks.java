package org.enso.interpreter.instrument.execution;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class RuntimeExecutionHooks implements ExecutionHooks {

  private final Logger logger = LoggerFactory.getLogger(getClass());
  private final List<Hook> hooks = new ArrayList<>();

  /** Two are never equal: a run removes the one it has taken, not one asked for since. */
  private static final class Hook {
    private final Runnable action;
    private final LiveRequest request;

    /** Whether a run has taken it. Guarded by {@link #hooks}. */
    private boolean isTaken = false;

    /**
     * @param request the request whose Live execution the hook is for, or null if any execution
     *     runs it
     */
    Hook(Runnable action, LiveRequest request) {
      this.action = action;
      this.request = request;
    }

    boolean isFor(LiveRequest liveRequestOrNull) {
      return request == null || request.equals(liveRequestOrNull);
    }

    boolean isSameAs(Hook other) {
      return action.equals(other.action) && Objects.equals(request, other.request);
    }
  }

  public RuntimeExecutionHooks() {}

  @Override
  public void add(Runnable hook) {
    add(new Hook(hook, null));
  }

  @Override
  public void addForLiveRun(LiveRequest request, Runnable hook) {
    add(new Hook(hook, request));
  }

  /**
   * A hook that is there already is not added again, unless a run has taken it: what that run does
   * may be over, and it is not the run that this hook is asked for.
   */
  private void add(Hook hook) {
    synchronized (hooks) {
      if (hooks.stream().noneMatch(other -> !other.isTaken && other.isSameAs(hook))) {
        hooks.add(hook);
      }
    }
  }

  @Override
  public boolean hasHooks(LiveRequest liveRequestOrNull) {
    synchronized (hooks) {
      return hooks.stream().anyMatch(hook -> hook.isFor(liveRequestOrNull));
    }
  }

  @Override
  public void drop(LiveRequest request) {
    synchronized (hooks) {
      hooks.removeIf(hook -> request.equals(hook.request));
    }
  }

  @Override
  public void run(LiveRequest liveRequestOrNull) {
    List<Hook> hooksToRun;
    synchronized (hooks) {
      hooksToRun = hooks.stream().filter(hook -> hook.isFor(liveRequestOrNull)).toList();
      hooksToRun.forEach(hook -> hook.isTaken = true);
    }

    for (Hook hook : hooksToRun) {
      try {
        hook.action.run();
      } catch (Exception e) {
        logger.error("Failed to run execution hook.", e);
      } finally {
        synchronized (hooks) {
          hooks.remove(hook);
        }
      }
    }
  }
}

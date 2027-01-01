package org.enso.interpreter.instrument.execution;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class RuntimeExecutionHooks implements ExecutionHooks {

  private final Logger logger = LoggerFactory.getLogger(getClass());
  private final List<Hook> hooks = new ArrayList<>();

  /** Two are never equal: a run removes the one it has taken, not one asked for since. */
  private static final class Hook {
    private final Runnable action;
    private final UUID liveRunOf;

    /** Whether a run has taken it. Guarded by {@link #hooks}. */
    private boolean isTaken = false;

    /**
     * @param liveRunOf the context whose Live execution the hook is for, or null if any execution
     *     runs it
     */
    Hook(Runnable action, UUID liveRunOf) {
      this.action = action;
      this.liveRunOf = liveRunOf;
    }

    boolean isFor(UUID contextId, boolean isLive) {
      return liveRunOf == null || (isLive && liveRunOf.equals(contextId));
    }

    boolean isSameAs(Hook other) {
      return action.equals(other.action) && Objects.equals(liveRunOf, other.liveRunOf);
    }
  }

  public RuntimeExecutionHooks() {}

  @Override
  public void add(Runnable hook) {
    add(new Hook(hook, null));
  }

  @Override
  public void addForLiveRun(UUID contextId, Runnable hook) {
    add(new Hook(hook, contextId));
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
  public boolean hasHooks(UUID contextId, boolean isLive) {
    synchronized (hooks) {
      return hooks.stream().anyMatch(hook -> hook.isFor(contextId, isLive));
    }
  }

  @Override
  public void run(UUID contextId, boolean isLive) {
    List<Hook> hooksToRun;
    synchronized (hooks) {
      hooksToRun = hooks.stream().filter(hook -> hook.isFor(contextId, isLive)).toList();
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

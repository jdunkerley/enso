package org.enso.interpreter.instrument.execution;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class RuntimeExecutionHooks implements ExecutionHooks {

  private final Logger logger = LoggerFactory.getLogger(getClass());
  private final List<Hook> hooks = new ArrayList<>();

  /**
   * @param liveRunOf the context whose Live execution the hook is for, or null if any execution
   *     runs it
   */
  private record Hook(Runnable action, UUID liveRunOf) {
    boolean isFor(UUID contextId, boolean isLive) {
      return liveRunOf == null || (isLive && liveRunOf.equals(contextId));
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

  /** A hook that is there already is not added again. */
  private void add(Hook hook) {
    synchronized (hooks) {
      if (!hooks.contains(hook)) {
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

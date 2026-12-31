package org.enso.interpreter.instrument.execution;

import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class RuntimeExecutionHooks implements ExecutionHooks {

  private final Logger logger = LoggerFactory.getLogger(getClass());
  private final List<Hook> hooks = new ArrayList<>();

  /**
   * @param request the request whose Live execution the hook is for, or null if any execution runs
   *     it
   */
  private record Hook(Runnable action, LiveRequest request) {
    boolean isFor(LiveRequest liveRequestOrNull) {
      return request == null || request.equals(liveRequestOrNull);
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

  /** A hook that is there already is not added again. */
  private void add(Hook hook) {
    synchronized (hooks) {
      if (!hooks.contains(hook)) {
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

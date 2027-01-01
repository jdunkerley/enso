package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.enso.interpreter.instrument.execution.LiveRequest;
import org.enso.interpreter.instrument.execution.RuntimeExecutionHooks;
import org.junit.Test;

public class RuntimeExecutionHooksTest {

  private final LiveRequest request = new LiveRequest(UUID.randomUUID(), 0);
  private final List<String> ran = new ArrayList<>();
  private final RuntimeExecutionHooks hooks = new RuntimeExecutionHooks();

  @Test
  public void anyRunTakesAnOrdinaryHookOnce() {
    hooks.add(() -> ran.add("hook"));
    hooks.run(null);
    hooks.run(null);
    assertEquals(List.of("hook"), ran);
  }

  // Note [A Live Run Invalidates For Itself] in ExecuteJob
  @Test
  public void onlyTheLiveRunTakesTheHookOfALiveRun() {
    hooks.addForLiveRun(request, () -> ran.add("live"));
    hooks.add(() -> ran.add("any"));

    var ofAnotherContext = new LiveRequest(UUID.randomUUID(), 0);
    var afterAStop = new LiveRequest(request.contextId(), 1);
    hooks.run(null);
    hooks.run(ofAnotherContext);
    hooks.run(afterAStop);
    assertEquals(List.of("any"), ran);
    assertFalse(hooks.hasHooks(null));
    assertFalse(hooks.hasHooks(afterAStop));
    assertTrue(hooks.hasHooks(request));

    hooks.run(new LiveRequest(request.contextId(), 0));
    hooks.run(request);
    assertEquals(List.of("any", "live"), ran);
  }

  @Test
  public void aLiveRunThatWillNotBeLeavesNoHook() {
    hooks.addForLiveRun(request, () -> ran.add("live"));
    hooks.add(() -> ran.add("any"));
    hooks.drop(request);
    hooks.run(request);
    assertEquals(List.of("any"), ran);
  }

  @Test
  public void aHookThatIsThereAlreadyIsNotAddedAgain() {
    Runnable hook = () -> ran.add("hook");
    hooks.add(hook);
    hooks.add(hook);
    hooks.run(null);
    assertEquals(List.of("hook"), ran);
  }

  @Test
  public void aHookAskedForWhileAnEqualOneRunsIsRunToo() {
    hooks.add(new AsksAgain(1));
    hooks.run(null);
    assertEquals(List.of("hook"), ran);
    assertTrue(hooks.hasHooks(null));

    hooks.run(null);
    assertEquals(List.of("hook", "hook"), ran);
    assertFalse(hooks.hasHooks(null));
  }

  @Test
  public void aRunRemovesOnlyTheHookItHasTaken() {
    // The other run takes the hook as well, and ends first. What is asked for after that is equal,
    // but not what this run has taken
    hooks.add(
        new AsksAgain(0) {
          private boolean isTakenTwice;

          @Override
          public void run() {
            if (!isTakenTwice) {
              isTakenTwice = true;
              hooks.run(null);
              hooks.add(new AsksAgain(0));
            }
          }
        });
    hooks.run(null);
    assertTrue(hooks.hasHooks(null));
  }

  /** All of these are equal. The first ones to run ask for another one. */
  private class AsksAgain implements Runnable {
    private int times;

    AsksAgain(int times) {
      this.times = times;
    }

    @Override
    public void run() {
      ran.add("hook");
      if (times-- > 0) {
        hooks.add(new AsksAgain(times));
      }
    }

    @Override
    public boolean equals(Object other) {
      return other instanceof AsksAgain;
    }

    @Override
    public int hashCode() {
      return 1;
    }
  }
}

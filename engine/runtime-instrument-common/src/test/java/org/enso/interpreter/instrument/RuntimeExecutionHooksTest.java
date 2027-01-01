package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.enso.interpreter.instrument.execution.RuntimeExecutionHooks;
import org.junit.Test;

public class RuntimeExecutionHooksTest {

  private final UUID context = UUID.randomUUID();
  private final List<String> ran = new ArrayList<>();
  private final RuntimeExecutionHooks hooks = new RuntimeExecutionHooks();

  @Test
  public void anyRunTakesAnOrdinaryHookOnce() {
    hooks.add(() -> ran.add("hook"));
    hooks.run(context, false);
    hooks.run(context, false);
    assertEquals(List.of("hook"), ran);
  }

  // Note [A Live Run Invalidates For Itself] in ExecuteJob
  @Test
  public void onlyALiveRunOfTheContextTakesTheHookOfALiveRun() {
    hooks.addForLiveRun(context, () -> ran.add("live"));
    hooks.add(() -> ran.add("any"));

    hooks.run(context, false);
    hooks.run(UUID.randomUUID(), true);
    assertEquals(List.of("any"), ran);
    assertFalse(hooks.hasHooks(context, false));
    assertFalse(hooks.hasHooks(UUID.randomUUID(), true));
    assertTrue(hooks.hasHooks(context, true));

    hooks.run(context, true);
    hooks.run(context, true);
    assertEquals(List.of("any", "live"), ran);
  }

  @Test
  public void aHookThatIsThereAlreadyIsNotAddedAgain() {
    Runnable hook = () -> ran.add("hook");
    hooks.add(hook);
    hooks.add(hook);
    hooks.run(context, false);
    assertEquals(List.of("hook"), ran);
  }

  @Test
  public void aHookAskedForWhileAnEqualOneRunsIsRunToo() {
    hooks.add(new AsksAgain(1));
    hooks.run(context, false);
    assertEquals(List.of("hook"), ran);
    assertTrue(hooks.hasHooks(context, false));

    hooks.run(context, false);
    assertEquals(List.of("hook", "hook"), ran);
    assertFalse(hooks.hasHooks(context, false));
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
              hooks.run(context, false);
              hooks.add(new AsksAgain(0));
            }
          }
        });
    hooks.run(context, false);
    assertTrue(hooks.hasHooks(context, false));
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

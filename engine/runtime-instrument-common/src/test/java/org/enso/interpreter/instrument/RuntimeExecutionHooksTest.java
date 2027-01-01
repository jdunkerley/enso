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
}

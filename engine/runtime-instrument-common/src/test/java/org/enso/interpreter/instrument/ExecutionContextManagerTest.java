package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.UUID;
import org.junit.Test;
import scala.Option;

public class ExecutionContextManagerTest {

  private static Option<Object> call(int n) {
    return Option.apply(n);
  }

  @Test
  public void removeCallSamplesForgetsAnUnchangedSelection() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    var other = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(2));
    manager.setCallSample(contextId, other, call(5));

    // the snapshot of the lambda that is gone, without the other one
    var snapshot = manager.getCallSamples(contextId).removed(other);
    manager.removeCallSamples(contextId, snapshot);

    var left = manager.getCallSamples(contextId);
    assertTrue(left.get(lambda).isEmpty());
    assertEquals(Option.apply(5), left.get(other));
  }

  @Test
  public void removeCallSamplesKeepsASelectionMadeAfterTheSnapshot() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(2));

    // a run prunes from a snapshot; the selection is sent again in between
    var snapshot = manager.getCallSamples(contextId);
    manager.setCallSample(contextId, lambda, call(3));
    manager.removeCallSamples(contextId, snapshot);

    assertEquals(Option.apply(3), manager.getCallSamples(contextId).get(lambda));
  }

  @Test
  public void removeCallSamplesKeepsASelectionClearedAndMadeAgain() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(2));

    var snapshot = manager.getCallSamples(contextId);
    manager.setCallSample(contextId, lambda, Option.empty());
    manager.setCallSample(contextId, lambda, call(4));
    manager.removeCallSamples(contextId, snapshot);

    assertEquals(Option.apply(4), manager.getCallSamples(contextId).get(lambda));
  }
}

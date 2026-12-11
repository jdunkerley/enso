package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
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

  @Test
  public void aSelectionIsUnansweredUntilARunAnswersItsCall() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(2));
    assertTrue(manager.getUnansweredCallSamples(contextId).contains(lambda));

    // a run that read call 2 answers it after the selection moved to 3
    manager.setCallSample(contextId, lambda, call(3));
    manager.markCallSamplesAnswered(
        contextId,
        scala.collection.immutable.Map$.MODULE$.<UUID, Object>empty().updated(lambda, 2));
    assertTrue(manager.getUnansweredCallSamples(contextId).contains(lambda));

    manager.markCallSamplesAnswered(
        contextId,
        scala.collection.immutable.Map$.MODULE$.<UUID, Object>empty().updated(lambda, 3));
    assertTrue(manager.getUnansweredCallSamples(contextId).isEmpty());
  }

  @Test
  public void onlyASelectedLambdaIsMarkedUnansweredAgain() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    var other = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(1));
    manager.markCallSamplesAnswered(
        contextId,
        scala.collection.immutable.Map$.MODULE$.<UUID, Object>empty().updated(lambda, 1));

    manager.markCallSampleUnanswered(contextId, lambda);
    manager.markCallSampleUnanswered(contextId, other);
    assertTrue(manager.getUnansweredCallSamples(contextId).contains(lambda));
    assertFalse(manager.getUnansweredCallSamples(contextId).contains(other));

    manager.setCallSample(contextId, lambda, Option.empty());
    assertTrue(manager.getUnansweredCallSamples(contextId).isEmpty());
  }

  @Test
  public void aSelectionAskedAgainDuringARunStaysUnanswered() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(1));
    var answered = scala.collection.immutable.Map$.MODULE$.<UUID, Object>empty().updated(lambda, 1);

    // a run starts, then a visualization of the body is attached and asks again
    var asks = manager.getCallSampleAsks(contextId);
    manager.markCallSampleUnanswered(contextId, lambda);
    // the run had computed the body before: its sample does not answer the new ask
    manager.markCallSamplesAnswered(contextId, answered, asks);
    assertTrue(manager.getUnansweredCallSamples(contextId).contains(lambda));

    // the next run answers it
    manager.markCallSamplesAnswered(contextId, answered, manager.getCallSampleAsks(contextId));
    assertTrue(manager.getUnansweredCallSamples(contextId).isEmpty());
  }

  @Test
  public void aSelectionAskedDuringARunThatServedTheVisualizationIsAnswered() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(1));
    var answered = scala.collection.immutable.Map$.MODULE$.<UUID, Object>empty().updated(lambda, 1);

    // asked during the run, but no visualization of the body waits any more when it ends
    var asks = manager.getCallSampleAsks(contextId);
    manager.markCallSampleUnanswered(contextId, lambda);
    manager.markCallSamplesAnswered(
        contextId, answered, asks, scala.collection.immutable.Set$.MODULE$.<UUID>empty());
    assertTrue(manager.getUnansweredCallSamples(contextId).isEmpty());
  }

  @Test
  public void onlyAnAskOfAnAnsweredUnchangedSelectionIsWithdrawn() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.setCallSample(contextId, lambda, call(2));
    // unanswered because it was selected: nothing to withdraw
    assertTrue(manager.getAskedCallSamples(contextId).isEmpty());

    manager.markCallSamplesAnswered(
        contextId,
        scala.collection.immutable.Map$.MODULE$.<UUID, Object>empty().updated(lambda, 2));
    manager.markCallSampleUnanswered(contextId, lambda);
    // unanswered only because a visualization asked
    assertEquals(Option.apply(2), manager.getAskedCallSamples(contextId).get(lambda));
    manager.withdrawCallSampleAsks(contextId, lambda, 2);
    assertTrue(manager.getUnansweredCallSamples(contextId).isEmpty());

    // a new selection is not withdrawn, even if it comes back to the answered call
    manager.markCallSampleUnanswered(contextId, lambda);
    manager.setCallSample(contextId, lambda, call(3));
    manager.setCallSample(contextId, lambda, call(2));
    assertTrue(manager.getAskedCallSamples(contextId).isEmpty());
    manager.withdrawCallSampleAsks(contextId, lambda, 2);
    assertTrue(manager.getUnansweredCallSamples(contextId).contains(lambda));
  }
}

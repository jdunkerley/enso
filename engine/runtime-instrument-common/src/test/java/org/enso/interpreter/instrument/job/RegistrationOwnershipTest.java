package org.enso.interpreter.instrument.job;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.enso.interpreter.instrument.CallSampleParams;
import org.enso.interpreter.instrument.ExecutionContextManager;
import org.enso.interpreter.instrument.StoredSample;
import org.enso.interpreter.instrument.UnevaluatedVisualization;
import org.enso.interpreter.instrument.Visualization;
import org.enso.interpreter.instrument.VisualizationHolder;
import org.enso.polyglot.runtime.Runtime$Api$CallSample;
import org.enso.polyglot.runtime.Runtime$Api$CallSampleStatus$Sampled;
import org.enso.polyglot.runtime.Runtime$Api$VisualizationConfiguration;
import org.enso.polyglot.runtime.Runtime$Api$VisualizationExpression$Text;
import org.junit.Test;
import scala.Option;
import scala.Tuple2;
import scala.collection.immutable.Map;
import scala.collection.immutable.Map$;
import scala.collection.immutable.Set$;
import scala.collection.immutable.Vector$;
import scala.runtime.BoxedUnit;

/**
 * One owner decides which request for a visualization is current (round 6, item 1; Note [A Body
 * Visualization Shows The Stored Entry] in CallSamplesOfRun).
 */
public class RegistrationOwnershipTest {
  private final ExecutionContextManager manager = new ExecutionContextManager();
  private final UUID contextId = UUID.randomUUID();
  private final UUID lambda = UUID.randomUUID();
  private final UUID expression = UUID.randomUUID();
  private final UUID visualization = UUID.randomUUID();

  private Runtime$Api$VisualizationConfiguration config(String code) {
    return new Runtime$Api$VisualizationConfiguration(
        contextId,
        new Runtime$Api$VisualizationExpression$Text("Main", code, Vector$.MODULE$.empty()),
        "Main");
  }

  private UnevaluatedVisualization pending(String code) {
    return new UnevaluatedVisualization(
        visualization, expression, Option.empty(), contextId, config(code));
  }

  private Visualization evaluated(String code) {
    return new Visualization(
        visualization,
        expression,
        Option.empty(),
        null,
        null,
        config(code),
        Option.empty(),
        null,
        Vector$.MODULE$.empty());
  }

  @SuppressWarnings("unchecked")
  private StoredSample store() {
    Map<UUID, Object> selections = Map$.MODULE$.<UUID, Object>empty();
    selections = selections.$plus(new Tuple2<>(lambda, (Object) 2));
    manager.setCallSamples(contextId, new CallSampleParams(1, selections), 1);
    var sample =
        new Runtime$Api$CallSample(
            lambda,
            2,
            new Runtime$Api$CallSampleStatus$Sampled(),
            1L,
            3,
            0,
            Option.empty(),
            Vector$.MODULE$.empty(),
            Vector$.MODULE$.empty());
    var entry =
        new StoredSample(
            sample,
            true,
            Map$.MODULE$.<UUID, Object>empty(),
            Set$.MODULE$.<UUID>empty(),
            Option.empty(),
            null,
            Map$.MODULE$.<UUID, Object>empty(),
            null);
    Map<UUID, StoredSample> samples = Map$.MODULE$.<UUID, StoredSample>empty();
    samples = samples.$plus(new Tuple2<>(lambda, entry));
    manager.storeSamplesFor(
        contextId, manager.snapshotCallSamples(contextId), samples, Map$.MODULE$.empty());
    return entry;
  }

  private boolean deliver(StoredSample entry, Object registration, List<Object> sent) {
    return manager.deliverIfStored(
        contextId,
        lambda,
        entry,
        visualization,
        expression,
        registration,
        () -> {
          sent.add(registration);
          return BoxedUnit.UNIT;
        });
  }

  private VisualizationHolder holder() {
    return manager.getVisualizationHolder(contextId);
  }

  // Opus I1: a deferred attach answered "no value", then a served modify, then the old deferred
  // registration's evaluation
  @Test
  public void aServedModifyReplacesAnOlderPendingRegistration() {
    manager.create(contextId);
    var entry = store();
    var sent = new ArrayList<Object>();

    // 1. the attach is deferred and told there is no value
    var attach = pending("x -> x.to_text");
    assertTrue(holder().upsertUnevaluatedInRequestOrder(attach, 1));
    assertTrue(deliver(entry, attach, sent));

    // 2. a modify is served at once: it is the current registration, and its outcome is sent
    var modified = evaluated("x -> \"new \" + x.to_text");
    assertTrue(holder().upsertInRequestOrder(modified, 2));
    assertSame(modified, holder().currentRegistration(visualization, expression).get());
    assertTrue(deliver(entry, modified, sent));

    // 3. the attach's deferred evaluation finishes: it is not the latest request, so it is
    // discarded and overwrites nothing
    assertFalse(holder().promote(attach, evaluated("x -> x.to_text")));
    assertSame(modified, holder().currentRegistration(visualization, expression).get());
    assertSame(modified, holder().getById(visualization).get());
    assertEquals(List.of(attach, modified), sent);
  }

  // Sol 1: a run sets up pending A; a modify installs pending B meanwhile; A's set-up finishing
  // must not make A current nor remove B
  @Test
  public void aPendingRegistrationReplacedDuringItsSetUpIsDiscarded() {
    manager.create(contextId);
    var entry = store();
    var sent = new ArrayList<Object>();
    var a = pending("x -> \"a\"");
    assertTrue(holder().upsertUnevaluatedInRequestOrder(a, 1));
    // the run takes A and starts setting it up; B arrives
    var b = pending("x -> \"b\"");
    assertTrue(holder().upsertUnevaluatedInRequestOrder(b, 2));

    var setUpA = evaluated("x -> \"a\"");
    assertFalse(holder().promote(a, setUpA));
    assertFalse(deliver(entry, setUpA, sent));
    assertSame(b, holder().currentRegistration(visualization, expression).get());

    var setUpB = evaluated("x -> \"b\"");
    assertTrue(holder().promote(b, setUpB));
    assertTrue(deliver(entry, setUpB, sent));
    assertEquals(List.of(setUpB), sent);
  }

  // Sol 1: a detach waits for an outcome being handed over, and no outcome follows it
  @Test
  public void aDetachDuringAHandOverWaitsAndNoOutcomeFollowsIt() throws Exception {
    manager.create(contextId);
    var entry = store();
    var registration = evaluated("x -> x.to_text");
    assertTrue(holder().upsertInRequestOrder(registration, 1));
    var sent = Collections.synchronizedList(new ArrayList<Object>());
    var handingOver = new CountDownLatch(1);
    var release = new CountDownLatch(1);

    var publisher =
        new Thread(
            () ->
                manager.deliverIfStored(
                    contextId,
                    lambda,
                    entry,
                    visualization,
                    expression,
                    registration,
                    () -> {
                      handingOver.countDown();
                      try {
                        release.await(10, TimeUnit.SECONDS);
                      } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                      }
                      sent.add("outcome");
                      return BoxedUnit.UNIT;
                    }));
    publisher.start();
    assertTrue(handingOver.await(10, TimeUnit.SECONDS));

    var detached = new boolean[1];
    var detacher =
        new Thread(
            () ->
                detached[0] =
                    manager.detachInRequestOrder(contextId, visualization, expression, 2));
    detacher.start();
    detacher.join(300);
    assertTrue("the detach waits for the hand-over", detacher.isAlive());
    release.countDown();
    publisher.join(10000);
    detacher.join(10000);

    assertTrue(detached[0]);
    assertEquals(List.of("outcome"), sent);
    // after the detach: no registration, no record, no outcome
    assertTrue(holder().currentRegistration(visualization, expression).isEmpty());
    assertFalse(manager.isDelivered(contextId, visualization, registration, entry));
    assertFalse(deliver(entry, registration, new ArrayList<>()));
  }
}

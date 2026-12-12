package org.enso.interpreter.instrument.job;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.enso.interpreter.instrument.CallSampleParams;
import org.enso.interpreter.instrument.ExecutionContextManager;
import org.enso.interpreter.instrument.StoredSample;
import org.enso.polyglot.runtime.Runtime$Api$CallSample;
import org.enso.polyglot.runtime.Runtime$Api$CallSampleStatus$Sampled;
import org.junit.Test;
import scala.Option;
import scala.Tuple2;
import scala.collection.immutable.Map;
import scala.collection.immutable.Map$;
import scala.collection.immutable.Set$;
import scala.collection.immutable.Vector$;

/** The delivery of a body visualization's outcome (round 4, item 1). */
public class GuardedDeliveryTest {

  private static scala.Function0<scala.runtime.BoxedUnit> bump(int[] count) {
    return () -> {
      count[0]++;
      return scala.runtime.BoxedUnit.UNIT;
    };
  }

  @SuppressWarnings("unchecked")
  private static StoredSample stored(UUID lambda, int call) {
    var sample =
        new Runtime$Api$CallSample(
            lambda,
            call,
            new Runtime$Api$CallSampleStatus$Sampled(),
            1L,
            call,
            0,
            Option.empty(),
            Vector$.MODULE$.empty(),
            Vector$.MODULE$.empty());
    return new StoredSample(
        sample,
        true,
        Map$.MODULE$.<UUID, Object>empty(),
        Set$.MODULE$.<UUID>empty(),
        Option.empty(),
        null,
        Map$.MODULE$.<UUID, Object>empty());
  }

  @SuppressWarnings("unchecked")
  private static StoredSample storedIn(ExecutionContextManager manager, UUID contextId, UUID a) {
    Map<UUID, Object> selections = Map$.MODULE$.<UUID, Object>empty();
    selections = selections.$plus(new Tuple2<>(a, (Object) 2));
    manager.setCallSamples(contextId, new CallSampleParams(1, selections), 1);
    var entry = stored(a, 2);
    Map<UUID, StoredSample> samples = Map$.MODULE$.<UUID, StoredSample>empty();
    samples = samples.$plus(new Tuple2<>(a, entry));
    manager.storeSamplesFor(
        contextId, manager.snapshotCallSamples(contextId), samples, Map$.MODULE$.empty());
    return entry;
  }

  // the preparation (guest code: serialising, a failure's type lookup) runs outside the manager's
  // lock: another thread that needs the manager meanwhile is not blocked
  @Test
  public void theOutcomeIsPreparedOutsideTheManagersLock() throws Exception {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    var entry = storedIn(manager, contextId, a);
    var other = new AtomicBoolean();
    var sent = new ArrayList<Object>();

    CallSamplesOfRun.prepareThenDeliverIfStored(
        manager,
        contextId,
        a,
        entry,
        UUID.randomUUID(),
        () -> {
          // a guest task the preparation waits for, which needs the manager
          var guest = new Thread(() -> other.set(manager.getStoredSamples(contextId).nonEmpty()));
          guest.start();
          try {
            guest.join(5000);
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
          return guest.isAlive() ? null : "prepared";
        },
        sent::add);

    assertTrue("the guest task got the manager while the outcome was prepared", other.get());
    assertEquals(java.util.List.of("prepared"), sent);
  }

  // round 4, item 2: at most one outcome per visualization and stored entry
  @Test
  public void aVisualizationGetsOneOutcomePerEntry() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var visualization = UUID.randomUUID();
    manager.create(contextId);
    var entry = storedIn(manager, contextId, a);
    var count = new int[1];

    assertTrue(manager.deliverIfStored(contextId, a, entry, visualization, bump(count)));
    assertFalse(manager.deliverIfStored(contextId, a, entry, visualization, bump(count)));
    assertTrue(manager.deliverIfStored(contextId, a, entry, UUID.randomUUID(), bump(count)));
    // attached or modified again: due an outcome again
    manager.forgetDelivery(contextId, visualization);
    assertTrue(manager.deliverIfStored(contextId, a, entry, visualization, bump(count)));
    assertEquals(3, count[0]);

    // an entry that is not the stored one is never delivered
    assertFalse(
        manager.deliverIfStored(contextId, a, stored(a, 2), UUID.randomUUID(), bump(count)));
  }
}

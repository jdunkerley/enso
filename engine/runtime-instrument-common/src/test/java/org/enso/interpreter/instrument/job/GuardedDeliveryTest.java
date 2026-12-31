package org.enso.interpreter.instrument.job;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.enso.interpreter.instrument.CallSampleParams;
import org.enso.interpreter.instrument.Endpoint;
import org.enso.interpreter.instrument.ExecutionContextManager;
import org.enso.interpreter.instrument.StoredSample;
import org.enso.interpreter.instrument.UnevaluatedVisualization;
import org.enso.polyglot.runtime.Runtime$Api$CallSample;
import org.enso.polyglot.runtime.Runtime$Api$CallSampleStatus$Sampled;
import org.enso.polyglot.runtime.Runtime$Api$Response;
import org.enso.polyglot.runtime.Runtime$Api$VisualizationConfiguration;
import org.enso.polyglot.runtime.Runtime$Api$VisualizationContext;
import org.enso.polyglot.runtime.Runtime$Api$VisualizationExpression$Text;
import org.enso.polyglot.runtime.Runtime$Api$VisualizationUpdate;
import org.enso.polyglot.runtime.serde.ApiSerde;
import org.graalvm.polyglot.io.MessageEndpoint;
import org.junit.Test;
import scala.Option;
import scala.Tuple2;
import scala.collection.immutable.Map;
import scala.collection.immutable.Map$;
import scala.collection.immutable.Set$;
import scala.collection.immutable.Vector$;
import scala.runtime.BoxedUnit;

/**
 * The delivery of a body visualization's outcome: keyed by the registration and the stored entry,
 * by identity (Note [A Body Visualization Shows The Stored Entry] in CallSamplesOfRun).
 */
public class GuardedDeliveryTest {
  private final ExecutionContextManager manager = new ExecutionContextManager();
  private final UUID contextId = UUID.randomUUID();
  private final UUID lambda = UUID.randomUUID();
  private final UUID expression = UUID.randomUUID();
  private final UUID visualization = UUID.randomUUID();

  private static scala.Function0<BoxedUnit> bump(int[] count) {
    return () -> {
      count[0]++;
      return BoxedUnit.UNIT;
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
        Map$.MODULE$.<UUID, Object>empty(),
        null);
  }

  @SuppressWarnings("unchecked")
  private StoredSample storeCall(long revision, int call) {
    Map<UUID, Object> selections = Map$.MODULE$.<UUID, Object>empty();
    selections = selections.$plus(new Tuple2<>(lambda, (Object) call));
    manager.setCallSamples(contextId, new CallSampleParams(revision, selections), revision);
    var entry = stored(lambda, call);
    Map<UUID, StoredSample> samples = Map$.MODULE$.<UUID, StoredSample>empty();
    samples = samples.$plus(new Tuple2<>(lambda, entry));
    manager.storeSamplesFor(
        contextId, manager.snapshotCallSamples(contextId), samples, Map$.MODULE$.empty());
    return entry;
  }

  /** Registers (attaches or modifies) the visualization: a new registration instance. */
  private UnevaluatedVisualization register() {
    var registration =
        new UnevaluatedVisualization(
            visualization,
            expression,
            Option.empty(),
            contextId,
            new Runtime$Api$VisualizationConfiguration(
                contextId,
                new Runtime$Api$VisualizationExpression$Text(
                    "Main", "x -> x", Vector$.MODULE$.empty()),
                "Main"));
    manager.getVisualizationHolder(contextId).upsertUnevaluated(registration);
    return registration;
  }

  private boolean deliver(StoredSample entry, Object registration, int[] count) {
    return manager.deliverIfStored(
        contextId, lambda, entry, visualization, expression, registration, bump(count));
  }

  // round 4, item 1: the outcome is prepared (guest code: serialising, a failure's type lookup)
  // outside the manager's lock, on the production path: prepareThenDeliver around the guarded
  // delivery. Another thread that needs the manager meanwhile is not blocked
  @Test
  public void theOutcomeIsPreparedOutsideTheManagersLock() {
    manager.create(contextId);
    var entry = storeCall(1, 2);
    var registration = register();
    var other = new AtomicBoolean();
    var sent = new ArrayList<Object>();

    CallSamplesOfRun.<String>prepareThenDeliver(
        () -> {
          var guest = new Thread(() -> other.set(manager.getStoredSamples(contextId).nonEmpty()));
          guest.start();
          try {
            guest.join(5000);
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
          return guest.isAlive() ? Option.empty() : Option.apply("prepared");
        },
        send -> {
          manager.deliverIfStored(
              contextId, lambda, entry, visualization, expression, registration, send);
          return BoxedUnit.UNIT;
        },
        message -> {
          sent.add(message);
          return BoxedUnit.UNIT;
        });

    assertTrue("the other thread got the manager while the outcome was prepared", other.get());
    assertEquals(java.util.List.of("prepared"), sent);
  }

  // the manager's lock is held while an outcome is sent, and every command waits for it: a large
  // result is serialized before
  @Test
  public void aPreparedResponseIsSerializedAlready() {
    var sent = new ArrayList<ByteBuffer>();
    var endpoint = new Endpoint(null);
    endpoint.setClient(new RecordingClient(sent));
    var data = "outcome".getBytes(StandardCharsets.UTF_8);
    var update =
        new Runtime$Api$VisualizationUpdate(
            new Runtime$Api$VisualizationContext(visualization, contextId, expression), data);

    var prepared = endpoint.prepare(new Runtime$Api$Response(Option.empty(), update));
    // it would be seen if the response were serialized only now
    Arrays.fill(data, (byte) '-');
    endpoint.sendToClient(prepared);

    assertEquals(1, sent.size());
    var response = (Runtime$Api$Response) ApiSerde.deserializeApiEnvelope(sent.get(0)).get();
    var payload = (Runtime$Api$VisualizationUpdate) response.payload();
    assertEquals("outcome", new String(payload.data(), StandardCharsets.UTF_8));
  }

  private record RecordingClient(List<ByteBuffer> sent) implements MessageEndpoint {
    @Override
    public void sendText(String text) {}

    @Override
    public void sendBinary(ByteBuffer data) {
      sent.add(data);
    }

    @Override
    public void sendPing(ByteBuffer data) {}

    @Override
    public void sendPong(ByteBuffer data) {}

    @Override
    public void sendClose() {}
  }

  // round 5, item 1: one outcome per (registration, entry); a modify is a new registration, and
  // the old one's late outcome is dropped
  @Test
  public void aRegistrationGetsOneOutcomePerEntryAndAModifyReplacesIt() {
    manager.create(contextId);
    var entry = storeCall(1, 2);
    var first = register();
    var count = new int[1];

    assertTrue(deliver(entry, first, count));
    assertFalse(deliver(entry, first, count));

    // modified: the new registration is due, the old one is not any more
    var second = register();
    assertFalse(deliver(entry, first, count));
    assertTrue(deliver(entry, second, count));
    assertFalse(deliver(entry, second, count));

    // an entry that is not the stored one is never delivered
    assertFalse(deliver(stored(lambda, 2), second, count));
    assertEquals(2, count[0]);
  }

  // round 5, s6: recorded only once handed over
  @Test
  public void aFailedHandOverIsNotRecorded() {
    manager.create(contextId);
    var entry = storeCall(1, 2);
    var registration = register();
    try {
      manager.deliverIfStored(
          contextId,
          lambda,
          entry,
          visualization,
          expression,
          registration,
          () -> {
            throw new IllegalStateException("endpoint down");
          });
    } catch (IllegalStateException expected) {
      // the failure reaches the caller
    }
    assertFalse(manager.isDelivered(contextId, visualization, registration, entry));
    var count = new int[1];
    assertTrue(deliver(entry, registration, count));
  }

  // round 5, s2: the records go with a detach and with their entry
  @Test
  public void theRecordsGoWithADetachAndWithTheirEntry() {
    manager.create(contextId);
    var entry = storeCall(1, 2);
    var registration = register();
    var count = new int[1];
    assertTrue(deliver(entry, registration, count));
    assertTrue(manager.isDelivered(contextId, visualization, registration, entry));

    manager.forgetDelivery(contextId, visualization);
    assertFalse(manager.isDelivered(contextId, visualization, registration, entry));

    assertTrue(deliver(entry, registration, count));
    storeCall(2, 3);
    assertFalse(manager.isDelivered(contextId, visualization, registration, entry));
  }
}

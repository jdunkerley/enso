package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.UUID;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.polyglot.runtime.Runtime$Api$CallSample;
import org.enso.polyglot.runtime.Runtime$Api$CallSampleStatus$Sampled;
import org.enso.polyglot.runtime.Runtime$Api$StackItem$LocalCall;
import org.junit.Test;
import scala.Option;
import scala.Tuple2;
import scala.collection.immutable.Map;
import scala.collection.immutable.Map$;
import scala.collection.immutable.Set$;
import scala.collection.immutable.Vector$;

/** The call-sample state of a context (function frames): parameters and stored samples. */
public class ExecutionContextManagerTest {

  @SuppressWarnings("unchecked")
  private static Map<UUID, Object> selections(Object... idsAndCalls) {
    Map<UUID, Object> map = Map$.MODULE$.<UUID, Object>empty();
    for (var i = 0; i < idsAndCalls.length; i += 2) {
      map = map.$plus(new Tuple2<>((UUID) idsAndCalls[i], idsAndCalls[i + 1]));
    }
    return map;
  }

  private static CallSampleParams params(long revision, Object... idsAndCalls) {
    return new CallSampleParams(revision, selections(idsAndCalls));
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
        Option.empty());
  }

  /** Applies a set in the order of its revision. */
  private static Option<Object> set(
      ExecutionContextManager manager, UUID contextId, CallSampleParams params) {
    return manager.setCallSamples(contextId, params, params.revision());
  }

  @SuppressWarnings("unchecked")
  private static Map<UUID, StoredSample> samples(StoredSample... samples) {
    Map<UUID, StoredSample> map = Map$.MODULE$.<UUID, StoredSample>empty();
    for (var s : samples) {
      map = map.$plus(new Tuple2<>(s.sample().expressionId(), s));
    }
    return map;
  }

  @Test
  public void setCallSamplesReplacesTheWholeSet() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var b = UUID.randomUUID();
    manager.create(contextId);

    assertEquals(Option.apply(true), set(manager, contextId, params(1, a, 2, b, 5)));
    assertEquals(Option.apply(true), set(manager, contextId, params(2, b, 3)));

    var now = manager.getCallSampleParams(contextId);
    assertEquals(2L, now.revision());
    assertEquals(selections(b, 3), now.selections());
    assertEquals(Option.empty(), set(manager, UUID.randomUUID(), params(3, a, 1)));
  }

  @Test
  public void removingSelectionsChangesNothingToRun() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var b = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2, b, 5));

    assertEquals(Option.apply(false), set(manager, contextId, params(2, a, 2)));
    assertEquals(Option.apply(false), set(manager, contextId, params(3)));
  }

  @Test
  public void aChangedCallDropsItsStoredSample() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    manager.storeSamples(contextId, samples(stored(a, 2)));
    assertTrue(manager.getStoredSamples(contextId).contains(a));

    set(manager, contextId, params(2, a, 3));

    assertFalse(manager.getStoredSamples(contextId).contains(a));
  }

  @Test
  public void anUnchangedCallKeepsItsStoredSample() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var b = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    manager.storeSamples(contextId, samples(stored(a, 2)));

    set(manager, contextId, params(2, a, 2, b, 1));

    assertTrue(manager.getStoredSamples(contextId).contains(a));
  }

  @Test
  public void aRemovedSelectionDropsItsStoredSample() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var b = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2, b, 1));
    manager.storeSamples(contextId, samples(stored(a, 2), stored(b, 1)));

    set(manager, contextId, params(2, b, 1));

    assertFalse(manager.getStoredSamples(contextId).contains(a));
    assertTrue(manager.getStoredSamples(contextId).contains(b));
  }

  @Test
  public void aSampleOfAnOlderCallIsNotStored() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    // a run started with call 2; the selection moved to 3 while it ran
    set(manager, contextId, params(1, a, 3));

    manager.storeSamples(contextId, samples(stored(a, 2)));

    assertFalse(manager.getStoredSamples(contextId).contains(a));
  }

  @Test
  public void pushAndPopClearTheStoreNotTheSelections() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    manager.storeSamples(contextId, samples(stored(a, 2)));

    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));
    assertTrue(manager.getStoredSamples(contextId).isEmpty());
    assertEquals(selections(a, 2), manager.getCallSampleParams(contextId).selections());

    manager.storeSamples(contextId, samples(stored(a, 2)));
    manager.pop(contextId);
    assertTrue(manager.getStoredSamples(contextId).isEmpty());
    assertEquals(selections(a, 2), manager.getCallSampleParams(contextId).selections());
  }

  private static final class StubSession implements IdExecutionService.SamplingSession {
    int closed;

    @Override
    public boolean isFor(
        com.oracle.truffle.api.interop.TruffleObject module,
        com.oracle.truffle.api.CallTarget entryCallTarget,
        java.util.List<IdExecutionService.SampledLambda> lambdas) {
      return false;
    }

    @Override
    public IdExecutionService.Counters counters() {
      return null;
    }

    @Override
    public boolean start(IdExecutionService.Callbacks callbacks) {
      return false;
    }

    @Override
    public void stop() {}

    @Override
    public void close() {
      closed++;
    }
  }

  // I6: requests are applied in the order they were received
  @Test
  public void anOlderSetReceivedLaterIsDropped() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);

    assertEquals(Option.apply(true), manager.setCallSamples(contextId, params(13, a, 3), 2));
    assertEquals(Option.apply(false), manager.setCallSamples(contextId, params(12, a, 2), 1));

    assertEquals(13L, manager.getCallSampleParams(contextId).revision());
    assertEquals(selections(a, 3), manager.getCallSampleParams(contextId).selections());
  }

  @Test
  public void aChangedSelectionSupersedesTheRunningJob() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    var generation = manager.getCallSampleGeneration(contextId);
    var before = generation.get();

    set(manager, contextId, params(1, a, 2));
    assertEquals(before + 1, generation.get());
    // removing a selection supersedes nothing
    set(manager, contextId, params(2));
    assertEquals(before + 1, generation.get());
  }

  @Test
  public void destroyClosesTheSession() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    manager.create(contextId);
    var session = new StubSession();
    assertTrue(manager.setCallSampleSession(contextId, Option.apply(session)));

    manager.destroy(contextId);

    assertEquals(1, session.closed);
  }

  @Test
  public void aStackChangeClosesTheSession() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    manager.create(contextId);
    var session = new StubSession();
    manager.setCallSampleSession(contextId, Option.apply(session));

    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));

    assertEquals(1, session.closed);
    assertTrue(manager.getCallSampleSession(contextId).isEmpty());
  }

  @Test
  public void aSessionOfAContextThatIsGoneIsClosed() {
    var manager = new ExecutionContextManager();
    var session = new StubSession();

    assertFalse(manager.setCallSampleSession(UUID.randomUUID(), Option.apply(session)));

    assertEquals(1, session.closed);
  }
}

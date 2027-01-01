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

/**
 * The call-sample state of a context (function frames): parameters and stored samples, and which
 * one-shot expressions a push takes.
 */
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
        Option.empty(),
        null,
        Map$.MODULE$.<UUID, Object>empty(),
        null);
  }

  /** Stores samples as a run that started now would. */
  private static void store(
      ExecutionContextManager manager, UUID contextId, Map<UUID, StoredSample> samples) {
    manager.storeSamplesFor(
        contextId, manager.snapshotCallSamples(contextId), samples, Map$.MODULE$.empty());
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

  private static OneshotExpression oneshot(UUID contextId, long requestOrder) {
    return new OneshotExpression(
        UUID.randomUUID(), UUID.randomUUID(), contextId, "x", requestOrder, null);
  }

  /**
   * One asked for after a push can be registered before the push takes effect; it is for the frames
   * pushed, and stays.
   */
  @Test
  public void onlyOneshotExpressionsAskedBeforeARequestAreTakenForIt() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    manager.create(contextId);
    var before = oneshot(contextId, 1);
    var after = oneshot(contextId, 3);
    manager.addOneshotExpression(contextId, after);
    manager.addOneshotExpression(contextId, before);

    var taken = manager.takeOneshotExpressionsAskedBefore(contextId, 2);

    assertEquals(1, taken.size());
    assertEquals(before, taken.head());
    var waiting = manager.getVisualizationHolder(contextId).waitingOneshotExpressions();
    assertEquals(1, waiting.size());
    assertEquals(after, waiting.head());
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
    store(manager, contextId, samples(stored(a, 2)));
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
    store(manager, contextId, samples(stored(a, 2)));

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
    store(manager, contextId, samples(stored(a, 2), stored(b, 1)));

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
    set(manager, contextId, params(1, a, 2));
    var snapshot = manager.snapshotCallSamples(contextId);
    set(manager, contextId, params(2, a, 3));

    manager.storeSamplesFor(contextId, snapshot, samples(stored(a, 2)), samples());

    assertFalse(manager.getStoredSamples(contextId).contains(a));
  }

  // round 4, item 3: a run that started before the client stepped away and back stores nothing
  @Test
  public void aRunFromBeforeASteppingAwayAndBackStoresNothing() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    var snapshot = manager.snapshotCallSamples(contextId);
    set(manager, contextId, params(2, a, 3));
    set(manager, contextId, params(3, a, 2));

    assertTrue(
        manager.storeSamplesFor(contextId, snapshot, samples(stored(a, 2)), samples()).isEmpty());
    assertFalse(manager.getStoredSamples(contextId).contains(a));

    // an identical set keeps the generation: a run from before it still stores
    var later = manager.snapshotCallSamples(contextId);
    set(manager, contextId, params(4, a, 2));
    assertFalse(
        manager.storeSamplesFor(contextId, later, samples(stored(a, 2)), samples()).isEmpty());
  }

  @SuppressWarnings("unchecked")
  private static StoredSample storedWithin(UUID lambda, int call, UUID outer, int outerCall) {
    var plain = stored(lambda, call);
    return new StoredSample(
        plain.sample(),
        true,
        Map$.MODULE$.<UUID, Object>empty(),
        Set$.MODULE$.<UUID>empty(),
        Option.empty(),
        null,
        selections(outer, outerCall),
        null);
  }

  // CodeRabbit (second review): an inner entry counted within an outer call goes when that outer
  // selection is removed or changed, and is not stored once it has been
  @Test
  public void anInnerEntryGoesWithItsOuterSelection() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var inner = UUID.randomUUID();
    var outer = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, outer, 2, inner, 1));
    var snapshot = manager.snapshotCallSamples(contextId);
    store(manager, contextId, samples(storedWithin(inner, 1, outer, 2)));
    assertTrue(manager.getStoredSamples(contextId).contains(inner));

    // the outer selection is removed: the inner entry goes
    set(manager, contextId, params(2, inner, 1));
    assertFalse(manager.getStoredSamples(contextId).contains(inner));

    // a run from before the removal stores nothing for it
    assertTrue(
        manager
            .storeSamplesFor(
                contextId, snapshot, samples(storedWithin(inner, 1, outer, 2)), samples())
            .isEmpty());
    assertFalse(manager.getStoredSamples(contextId).contains(inner));
  }

  @Test
  public void pushAndPopClearTheStoreNotTheSelections() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    store(manager, contextId, samples(stored(a, 2)));

    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));
    assertTrue(manager.getStoredSamples(contextId).isEmpty());
    assertEquals(selections(a, 2), manager.getCallSampleParams(contextId).selections());

    store(manager, contextId, samples(stored(a, 2)));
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
  public void aSnapshotTakesTheSelectionsAndNumbersTheRun() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));

    var first = manager.snapshotCallSamples(contextId);
    var second = manager.snapshotCallSamples(contextId);

    assertEquals(params(1, a, 2), first.params());
    assertTrue(second.run() > first.run());
    assertTrue(first.guard() == second.guard());
  }

  @Test
  public void destroyClosesTheSession() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    manager.create(contextId);
    var session = new StubSession();
    assertTrue(
        manager.keepCallSampleSession(
            contextId, manager.snapshotCallSamples(contextId), Option.apply(session)));

    manager.destroy(contextId);

    assertEquals(1, session.closed);
  }

  @Test
  public void aStackChangeClosesTheSession() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    manager.create(contextId);
    var session = new StubSession();
    manager.keepCallSampleSession(
        contextId, manager.snapshotCallSamples(contextId), Option.apply(session));

    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));

    assertEquals(1, session.closed);
    assertTrue(manager.getCallSampleSession(contextId).isEmpty());
  }

  // round 2, item 3: a run keeps its session for the context only if the set it started with is
  // still the context's
  @Test
  public void aSessionIsKeptOnlyForTheSetTheRunStartedWith() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    var snapshot = manager.snapshotCallSamples(contextId);

    // unchanged: kept
    var kept = new StubSession();
    assertTrue(manager.keepCallSampleSession(contextId, snapshot, Option.apply(kept)));
    assertEquals(Option.apply(kept), manager.getCallSampleSession(contextId));

    // changed since the snapshot: not kept, not closed (the run owns it), the context's untouched
    set(manager, contextId, params(2, a, 3));
    var own = new StubSession();
    assertFalse(manager.keepCallSampleSession(contextId, snapshot, Option.apply(own)));
    assertEquals(0, own.closed);
    assertFalse(manager.getCallSampleSession(contextId).contains(own));

    // a stack change since the snapshot: not kept either
    var later = manager.snapshotCallSamples(contextId);
    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));
    var stale = new StubSession();
    assertFalse(manager.keepCallSampleSession(contextId, later, Option.apply(stale)));
    assertEquals(0, stale.closed);
  }

  // round 2, item 4: only what the context still selects is stored, and only that may be published
  @Test
  public void onlyTheSamplesOfTheSetInForceAreStored() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var b = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2, b, 1));
    var snapshot = manager.snapshotCallSamples(contextId);
    set(manager, contextId, params(2, a, 3, b, 1));

    var stored =
        manager.storeSamplesFor(
            contextId, snapshot, samples(stored(a, 2), stored(b, 1)), samples());

    assertEquals(Set$.MODULE$.<UUID>empty().$plus(b), stored);
    assertEquals(samples(stored(b, 1)).keySet(), manager.getStoredSamples(contextId).keySet());
  }

  // round 2, item 4: a replayed entry may be published only while the context still stores it
  @Test
  public void aReplayedEntryIsEligibleOnlyWhileStillStored() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2));
    var entry = stored(a, 2);
    store(manager, contextId, samples(entry));
    var snapshot = manager.snapshotCallSamples(contextId);

    assertEquals(
        Set$.MODULE$.<UUID>empty().$plus(a),
        manager.storeSamplesFor(contextId, snapshot, samples(), samples(entry)));

    set(manager, contextId, params(2));
    assertTrue(manager.storeSamplesFor(contextId, snapshot, samples(), samples(entry)).isEmpty());
  }

  // round 2, item 8: the body ids are kept per context, for the selected lambdas only
  @Test
  public void theBodyIdsAreKeptForTheSelectedLambdasOnly() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var a = UUID.randomUUID();
    var b = UUID.randomUUID();
    var ir = new Object();
    manager.create(contextId);
    set(manager, contextId, params(1, a, 2, b, 1));
    manager.bodyIdsOf(contextId, a, ir, () -> Set$.MODULE$.<UUID>empty());
    manager.bodyIdsOf(contextId, b, ir, () -> Set$.MODULE$.<UUID>empty());
    assertEquals(2, manager.bodyIdCacheSize(contextId));

    set(manager, contextId, params(2, a, 2));
    assertEquals(1, manager.bodyIdCacheSize(contextId));

    // the module IR is not held once its lambda's selection goes
    set(manager, contextId, params(3));
    assertEquals(0, manager.bodyIdCacheSize(contextId));

    manager.bodyIdsOf(contextId, a, ir, () -> Set$.MODULE$.<UUID>empty());
    manager.destroy(contextId);
    assertEquals(0, manager.bodyIdCacheSize(contextId));
  }

  @Test
  public void aSessionOfAContextThatIsGoneStaysWithTheRun() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    manager.create(contextId);
    var snapshot = manager.snapshotCallSamples(contextId);
    manager.destroy(contextId);
    var session = new StubSession();

    // not taken: the run closes it once it has stopped it
    assertFalse(manager.keepCallSampleSession(contextId, snapshot, Option.apply(session)));
    assertEquals(0, session.closed);
  }

  // Note [A Run Of A Function That Was Left] in ExecuteJob
  @Test
  public void aRunOfFramesThatAreNotShownAnswersNoSelection() {
    var manager = new ExecutionContextManager();
    var contextId = UUID.randomUUID();
    var lambda = UUID.randomUUID();
    manager.create(contextId);
    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));
    set(manager, contextId, params(1, lambda, 2));
    var main = manager.getStack(contextId).toList();
    manager.push(contextId, new Runtime$Api$StackItem$LocalCall(UUID.randomUUID()));
    var entered = manager.getStack(contextId).toList();
    set(manager, contextId, params(2, lambda, 2));

    assertTrue(manager.isShown(contextId, entered));
    assertFalse(manager.isShown(contextId, main));
    assertFalse(manager.snapshotCallSamples(contextId, entered).params().selections().isEmpty());
    assertTrue(manager.snapshotCallSamples(contextId, main).params().selections().isEmpty());

    manager.destroy(contextId);
    assertFalse(manager.isShown(contextId, entered));
  }
}

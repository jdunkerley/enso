package org.enso.interpreter.service;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

/** The cache writes of superseded runs (Note [A Superseded Run Writes No Cache]). */
public class CallSampleGuardTest {

  private static boolean put(
      CallSampleGuard guard, ConcurrentHashMap<UUID, String> cache, UUID key, long generation) {
    return guard.write(
        key,
        generation,
        () -> {
          cache.put(key, "value");
          return true;
        },
        () -> false);
  }

  // round 2, N6: a run that is not aborted keeps every write but those of the hosts a newer run
  // invalidated
  @Test
  public void anOlderRunLosesOnlyTheWritesOfTheProtectedHosts() {
    var guard = new CallSampleGuard();
    var cache = new ConcurrentHashMap<UUID, String>();
    var host = UUID.randomUUID();
    var other = UUID.randomUUID();
    guard.protect(2, Set.of(host), () -> cache.remove(host));

    assertFalse(put(guard, cache, host, 1));
    assertTrue(put(guard, cache, other, 1));
    assertTrue(put(guard, cache, host, 2));
    assertEquals(Set.of(host, other), cache.keySet());
  }

  // round 3, item 6: run 2 protects X, run 3 replays X's selection and protects only Y; run 1 must
  // still not write X back while run 2 counts
  @Test
  public void aLaterProtectionDoesNotLiftAnEarlierOne() {
    var guard = new CallSampleGuard();
    var cache = new ConcurrentHashMap<UUID, String>();
    var x = UUID.randomUUID();
    var y = UUID.randomUUID();
    guard.protect(2, Set.of(x), () -> cache.remove(x));
    guard.protect(3, Set.of(y), () -> cache.remove(y));

    assertFalse(put(guard, cache, x, 1));
    assertFalse(put(guard, cache, y, 2));
    assertTrue(put(guard, cache, x, 2));
    assertEquals(Set.of(x), cache.keySet());
  }

  @Test
  public void aProtectionEndsWithItsRun() {
    var guard = new CallSampleGuard();
    var cache = new ConcurrentHashMap<UUID, String>();
    var x = UUID.randomUUID();
    guard.protect(2, Set.of(x), () -> cache.remove(x));
    assertFalse(put(guard, cache, x, 1));

    guard.release(2);
    assertTrue(put(guard, cache, x, 1));
  }

  @Test
  public void aContextWithoutProtectionWritesEverything() {
    var guard = new CallSampleGuard();
    var cache = new ConcurrentHashMap<UUID, String>();
    var key = UUID.randomUUID();
    assertTrue(put(guard, cache, key, 0));
    assertEquals(Set.of(key), cache.keySet());
  }

  // round 2, item 2: a write that passed the check cannot land after the newer run's invalidation
  @Test
  public void aWriteUnderWayFinishesBeforeTheInvalidation() throws Exception {
    var guard = new CallSampleGuard();
    var cache = new ConcurrentHashMap<UUID, String>();
    var host = UUID.randomUUID();
    var inside = new CountDownLatch(1);
    var release = new CountDownLatch(1);
    var writer =
        new Thread(
            () ->
                guard.write(
                    host,
                    1,
                    () -> {
                      inside.countDown();
                      try {
                        release.await(10, TimeUnit.SECONDS);
                      } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                      }
                      cache.put(host, "stale");
                      return true;
                    },
                    () -> false));
    writer.start();
    assertTrue(inside.await(10, TimeUnit.SECONDS));

    var protector = new Thread(() -> guard.protect(2, Set.of(host), () -> cache.remove(host)));
    protector.start();
    // the protection waits for the write under way
    protector.join(300);
    assertTrue(protector.isAlive());
    release.countDown();
    writer.join(10000);
    protector.join(10000);

    assertFalse(cache.containsKey(host));
    assertFalse(put(guard, cache, host, 1));
    assertFalse(cache.containsKey(host));
  }
}

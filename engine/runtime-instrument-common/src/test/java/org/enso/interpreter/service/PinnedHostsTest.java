package org.enso.interpreter.service;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.lang.ref.Reference;
import java.lang.ref.WeakReference;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.Test;

/**
 * The host values a replay depends on stay held until the run ends (round 5, item 4). The cache is
 * modelled by a store that keeps only weak references, which, unlike the cache's soft ones, the
 * collector clears as soon as nothing else holds the value.
 */
public class PinnedHostsTest {

  private static void collect(WeakReference<?> until) {
    for (var i = 0; i < 50 && until.get() != null; i++) {
      System.gc();
      try {
        Thread.sleep(20);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
    }
  }

  private static Map<UUID, WeakReference<Object>> store(UUID host, Object value) {
    var cache = new ConcurrentHashMap<UUID, WeakReference<Object>>();
    cache.put(host, new WeakReference<>(value));
    return cache;
  }

  @Test
  public void aPinnedHostValueSurvivesACollection() {
    var host = UUID.randomUUID();
    // the fixture value is held strongly until the pin has read it
    var value = new Object();
    var cache = store(host, value);
    var pinned = PinnedHosts.of(List.of(host), id -> cache.get(id).get());
    Reference.reachabilityFence(value);
    value = null;
    assertTrue(pinned.allPresent());

    collect(new WeakReference<>(new Object()));
    assertNotNull("the value the replay was decided on is still there", cache.get(host).get());

    // released when the run ends: the value can go
    pinned.release();
    var reference = cache.get(host);
    collect(reference);
    assertNull(reference.get());
    // the holder itself was alive: release() is what let the value go
    Reference.reachabilityFence(pinned);
  }

  @Test
  public void aHostWithoutAValueIsNotPresent() {
    var host = UUID.randomUUID();
    var pinned = PinnedHosts.of(List.of(host), id -> null);
    assertFalse(pinned.allPresent());
  }
}

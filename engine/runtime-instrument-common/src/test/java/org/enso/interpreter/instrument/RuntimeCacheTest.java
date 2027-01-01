package org.enso.interpreter.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.lang.ref.Reference;
import java.lang.ref.WeakReference;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.enso.common.CachePreferences;
import org.enso.interpreter.service.CallSampleGuard;
import org.enso.interpreter.service.ExecutionService;
import org.junit.Test;

public class RuntimeCacheTest {

  @Test
  public void cacheItems() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var obj = 42;

    assertFalse(cache.offer(key, obj).canCache());
    assertNull(cache.get(key));

    cache.setPreferences(of(key, CachePreferences.Kind.BINDING_EXPRESSION));
    assertTrue(cache.offer(key, obj).canCache());
    assertEquals(obj, cache.get(key));
  }

  @Test
  public void removeItems() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var obj = new Object();

    cache.setPreferences(of(key, CachePreferences.Kind.BINDING_EXPRESSION));
    assertTrue(cache.offer(key, obj).canCache());
    assertEquals(obj, cache.remove(key));
    assertNull(cache.get(key));
  }

  @Test
  public void invalidationOfAnExpressionWithoutAValueIsCounted() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var other = UUID.randomUUID();

    var before = cache.invalidations();
    assertFalse(cache.isInvalidatedSince(key, before));

    cache.remove(key);
    assertTrue(cache.isInvalidatedSince(key, before));
    assertFalse(cache.isInvalidatedSince(other, before));

    var between = cache.invalidations();
    assertFalse(cache.isInvalidatedSince(key, between));

    cache.clear();
    assertTrue(cache.isInvalidatedSince(key, between));
    assertTrue(cache.isInvalidatedSince(other, between));
  }

  @Test
  public void cacheTypes() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var obj = TypeInfo.ofType("Number");

    assertNull(cache.putType(key, obj));
    assertTypesEquals(obj, cache.putType(key, obj));

    cache.removeType(key);
    assertNull(cache.putType(key, obj));
  }

  @Test
  public void cacheAllExpressions() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var exprKey = UUID.randomUUID();
    var obj = new Object();

    cache.setPreferences(of(key, CachePreferences.Kind.BINDING_EXPRESSION));

    assertFalse(
        "Not inserted, as the value isn't in the map yet", cache.offer(exprKey, obj).canCache());
    assertNull("No UUID for exprKey in cache", cache.get(exprKey));
    assertEquals("obj inserted into expressions", obj, cache.getAnyValue(exprKey));
    assertEquals("obj inserted into expressions", obj, cache.apply(exprKey.toString()));

    assertTrue("key is inserted, as it has associated weight", cache.offer(key, obj).canCache());

    assertFalse(
        "obj is already associated with key, will be associated with exprKey",
        cache.offer(exprKey, obj).canCache());
    assertEquals("obj inserted", obj, cache.apply(exprKey.toString()));
  }

  @Test
  public void cleanupOfCachedExpressions() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var exprKey = UUID.randomUUID();
    var obj = new Object();

    cache.setPreferences(of(key, CachePreferences.Kind.BINDING_EXPRESSION));

    assertFalse(
        "Not inserted, as the value isn't in the map yet", cache.offer(exprKey, obj).canCache());
    assertNull("No UUID for exprKey in cache", cache.get(exprKey));
    assertEquals("obj inserted into expressions", obj, cache.getAnyValue(exprKey));

    assertTrue("key is inserted, as it has associated weight", cache.offer(key, obj).canCache());

    assertFalse(
        "obj is already associated with key, will be associated with exprKey",
        cache.offer(exprKey, obj).canCache());
    assertEquals("obj inserted", obj, cache.apply(exprKey.toString()));

    var ref = new WeakReference<>(obj);
    obj = null;

    assertGC("Cached object is unlikely to disappear before eviction from the cache", false, ref);

    cache.remove(key);

    assertGC("Cached object can disappear after eviction from the cache", true, ref);
  }

  @Test
  public void cleanupOfNotCachedExpressions() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var exprKey = UUID.randomUUID();
    var obj = new Object();

    cache.setPreferences(of(key, CachePreferences.Kind.BINDING_EXPRESSION));

    assertFalse(
        "Not inserted, as the value isn't in the map yet", cache.offer(exprKey, obj).canCache());
    assertNull("No UUID for exprKey in cache", cache.get(exprKey));
    assertEquals("obj inserted into expressions", obj, cache.getAnyValue(exprKey));

    var ref = new WeakReference<>(obj);
    obj = null;

    assertGC("Local only values are eligible for GC", true, ref);
  }

  /** */
  @Test
  public void runQueryWithCallback() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var key2 = UUID.randomUUID();
    var obj = new Object();

    var queried = new HashSet<UUID>();

    var result =
        cache.runQuery(
            queried::add,
            (query) -> {
              cache.apply(key.toString());
              cache.apply(key2.toString());
              return obj;
            });
    assertEquals(obj, result);

    assertEquals("Two queries to the cache: " + queried, 2, queried.size());
    assertTrue("Two queries to the cache: " + queried, queried.contains(key));
    assertTrue("Two queries to the cache: " + queried, queried.contains(key2));
  }

  private static void assertGC(String msg, boolean expectGC, Reference<?> ref) {
    for (var i = 1; i < Integer.MAX_VALUE / 2; i *= 2) {
      if (ref.get() == null) {
        break;
      }
      System.gc();
    }
    var obj = ref.get();
    if (expectGC) {
      assertNull(msg + " ref still alive", obj);
    } else {
      assertNotNull(msg + " ref has been cleaned", obj);
    }
  }

  private static boolean assertTypesEquals(TypeInfo a, TypeInfo b) {
    return Arrays.equals(a.visibleType(), b.visibleType())
        && Arrays.equals(a.hiddenType(), b.hiddenType());
  }

  private static CachePreferences of(UUID key, CachePreferences.Kind value) {
    var preferences = CachePreferences.empty();
    preferences.set(key, value);
    return preferences;
  }

  /** Note [A Run Writes Nothing That Changed Since It Started] in CallSampleGuard. */
  @Test
  public void aRunWritesNothingThatWasInvalidatedSinceItStarted() {
    var cache = new RuntimeCacheImpl();
    var key = UUID.randomUUID();
    var other = UUID.randomUUID();
    cache.setPreferences(
        new CachePreferences(
            Map.of(
                key, CachePreferences.Kind.BINDING_EXPRESSION,
                other, CachePreferences.Kind.BINDING_EXPRESSION)));
    var guard = new CallSampleGuard();
    var old = guard.guard(cache, 1);
    old.offer(key, "old");
    assertEquals("old", cache.get(key));

    cache.remove(key);
    old.offer(key, "old");
    old.offer(other, "kept");
    assertNull("The value of before the invalidation came back", cache.get(key));
    assertEquals("kept", cache.get(other));

    var next = guard.guard(cache, 2);
    next.offer(key, "new");
    old.offer(key, "old");
    assertEquals("new", cache.get(key));

    cache.clear();
    next.offer(other, "old");
    assertNull("All were invalidated", cache.get(other));
  }

  /** An aborted program may add keys while the job of an edit goes through them (#996). */
  @Test
  public void keysCanBeAddedWhileTheyAreIterated() {
    var cache = new RuntimeCacheImpl();
    var keys = List.of(UUID.randomUUID(), UUID.randomUUID());
    var added = UUID.randomUUID();
    var preferences = new HashMap<UUID, CachePreferences.Kind>();
    keys.forEach(key -> preferences.put(key, CachePreferences.Kind.BINDING_EXPRESSION));
    preferences.put(added, CachePreferences.Kind.BINDING_EXPRESSION);
    cache.setPreferences(new CachePreferences(preferences));
    var call = new ExecutionService.FunctionCallInfo(null, new int[0], null);
    for (var key : keys) {
      cache.offer(key, key);
      cache.putCall(key, call);
    }

    var seen = new HashSet<UUID>();
    for (var key : cache.getKeys()) {
      cache.offer(added, added);
      seen.add(key);
    }
    assertEquals(Set.copyOf(keys), seen);
    assertEquals(added, cache.get(added));

    seen.clear();
    for (var key : cache.getCalls()) {
      cache.putCall(added, call);
      seen.add(key);
    }
    assertEquals(Set.copyOf(keys), seen);
  }
}

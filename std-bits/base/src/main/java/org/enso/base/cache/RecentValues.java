package org.enso.base.cache;

import java.lang.ref.SoftReference;
import java.util.LinkedHashMap;
import java.util.Map;
import org.graalvm.polyglot.Value;

/**
 * The last few Enso values that were costly to work out, by the text that says what each belongs
 * to.
 *
 * <p>The references are soft: the garbage collector may drop a value when memory runs short, and it
 * is then worked out again.
 */
public final class RecentValues {
  /** How the table visualization shows the long lists it was asked for: a few names each. */
  public static final RecentValues LIST_LAYOUTS = new RecentValues(16);

  /** The orders of the long lists that were sorted: a number per item each. */
  public static final RecentValues LIST_ORDERS = new RecentValues(3);

  /** Those orders without the items that a filter leaves out: a number per item left. */
  public static final RecentValues LIST_FILTERED = new RecentValues(3);

  /** The orders of the in-memory tables that were sorted: a number per row each. */
  public static final RecentValues TABLE_ORDERS = new RecentValues(3);

  private final Map<String, SoftReference<Value>> values;

  private RecentValues(int size) {
    // In the order they were used, the latest one last.
    values =
        new LinkedHashMap<>(size, 0.75f, true) {
          @Override
          protected boolean removeEldestEntry(Map.Entry<String, SoftReference<Value>> eldest) {
            return size() > size;
          }
        };
  }

  /** The value kept for {@code key}, or null. */
  public synchronized Value get(String key) {
    var reference = values.get(key);
    return reference == null ? null : reference.get();
  }

  /** Keeps {@code value}, in place of the one that was not used for longest. */
  public synchronized void put(String key, Value value) {
    values.put(key, new SoftReference<>(value));
  }
}

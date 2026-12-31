package org.enso.base.cache;

import java.lang.ref.SoftReference;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.function.Predicate;
import org.graalvm.polyglot.Value;

/**
 * The last few Enso values that were costly to work out, such as the order of a long list that a
 * visualization shows a page of at a time.
 *
 * <p>Enso finds one by looking at each ({@link #find}), so it can tell what a value belongs to by
 * the identity of an Enso object, for which there is no key on this side. The references are soft:
 * the garbage collector may drop a value when memory runs short, and it is then worked out again.
 */
public final class RecentValues {
  /** Visualizations on screen at a time that each need a value kept, with room to spare. */
  private static final int SIZE = 8;

  /** What the table visualization knows of the long lists it shows. */
  public static final RecentValues LISTS = new RecentValues();

  /** The latest one used first. */
  private final Deque<SoftReference<Value>> values = new ArrayDeque<>();

  private RecentValues() {}

  /** The first value that {@code matches}, or null. */
  public Value find(Predicate<Value> matches) {
    // `matches` is Enso code: it is not called while the monitor is held.
    for (var reference : snapshot()) {
      var value = reference.get();
      if (value != null && matches.test(value)) {
        use(reference);
        return value;
      }
    }
    return null;
  }

  /** Keeps {@code value}, in place of the one that was not used for longest. */
  public void add(Value value) {
    use(new SoftReference<>(value));
  }

  private synchronized List<SoftReference<Value>> snapshot() {
    values.removeIf(reference -> reference.get() == null);
    return List.copyOf(values);
  }

  private synchronized void use(SoftReference<Value> reference) {
    values.remove(reference);
    values.addFirst(reference);
    while (values.size() > SIZE) {
      values.removeLast();
    }
  }
}

package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import java.util.TreeMap;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;

/**
 * Collects warnings and keeps the oldest ones, up to a limit. See Note [The Oldest Warnings Are
 * Kept] in {@link MergeWarningsNode}. This is the slow path, for more warnings than the limit.
 */
public final class OldestWarnings {
  private final int limit;
  private final TreeMap<Long, Warning> kept = new TreeMap<>();
  // the values made from one value with warnings, such as the items of a vector, share its map
  private EnsoHashMap last;

  private OldestWarnings(int limit) {
    this.limit = limit;
  }

  /**
   * @param limit how many warnings to keep
   */
  @TruffleBoundary
  public static OldestWarnings create(int limit) {
    return new OldestWarnings(limit);
  }

  /**
   * @param warning a warning to keep, if it is among the oldest so far
   */
  @TruffleBoundary
  public void add(Warning warning) {
    var id = warning.getSequenceId();
    if (kept.size() < limit) {
      kept.put(id, warning);
    } else if (limit > 0 && id < kept.lastKey() && !kept.containsKey(id)) {
      kept.pollLastEntry();
      kept.put(id, warning);
    }
  }

  /**
   * @param warnings warnings to keep, those that are among the oldest so far
   */
  @TruffleBoundary
  public void addAll(EnsoHashMap warnings) {
    if (warnings == last) {
      return;
    }
    last = warnings;
    for (var warning : warnings.getValues()) {
      add((Warning) warning);
    }
  }

  /**
   * @return the warnings kept, by their sequence ids
   */
  @TruffleBoundary
  public EnsoHashMap toMap() {
    return EnsoHashMap.of(kept);
  }
}

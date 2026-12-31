package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.Set;
import java.util.TreeSet;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;

/**
 * Collects warnings and keeps the oldest ones, up to a limit. See Note [The Oldest Warnings Are
 * Kept] in {@link MergeWarningsNode}. This is the slow path, for more warnings than the limit.
 */
public final class OldestWarnings {
  /** The oldest first. */
  public static final Comparator<Warning> BY_AGE =
      Comparator.comparingLong(Warning::getAge).thenComparingLong(Warning::getSequenceId);

  private final int limit;
  private final TreeSet<Warning> kept = new TreeSet<>(BY_AGE);
  // the values made from one value with warnings, such as the items of a vector, share its map
  private final Set<EnsoHashMap> seen = Collections.newSetFromMap(new IdentityHashMap<>());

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
    addBounded(kept, warning, limit);
  }

  /**
   * @param warnings warnings to keep, those that are among the oldest so far
   */
  @TruffleBoundary
  public void addAll(EnsoHashMap warnings) {
    if (seen.add(warnings)) {
      for (var warning : warnings.getValues()) {
        add((Warning) warning);
      }
    }
  }

  /**
   * @return the warnings kept, by their sequence ids
   */
  @TruffleBoundary
  public EnsoHashMap toMap() {
    var byId = new LinkedHashMap<Long, Warning>();
    for (var warning : kept) {
      byId.put(warning.getSequenceId(), warning);
    }
    return EnsoHashMap.of(byId);
  }

  /**
   * @param warnings warnings by their sequence ids
   * @return the warnings, the oldest first
   */
  @TruffleBoundary
  public static Warning[] byAge(EnsoHashMap warnings) {
    var values = warnings.getValues();
    var ordered = Arrays.copyOf(values, values.length, Warning[].class);
    Arrays.sort(ordered, BY_AGE);
    return ordered;
  }

  /**
   * Adds an element to a set that keeps its first ones.
   *
   * @param kept the set
   * @param element the element
   * @param limit how many elements the set may have
   * @return whether the element is in the set
   */
  @TruffleBoundary
  public static <T> boolean addBounded(TreeSet<T> kept, T element, int limit) {
    if (kept.size() < limit) {
      kept.add(element);
      return true;
    }
    if (limit == 0 || kept.comparator().compare(element, kept.last()) > 0) {
      return false;
    }
    if (kept.add(element)) {
      kept.pollLast();
    }
    return true;
  }
}

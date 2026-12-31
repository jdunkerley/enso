package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.dsl.Cached;
import com.oracle.truffle.api.dsl.GenerateUncached;
import com.oracle.truffle.api.dsl.NeverDefault;
import com.oracle.truffle.api.dsl.Specialization;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.nodes.Node;
import java.util.Arrays;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;
import org.enso.interpreter.runtime.data.hash.HashMapInsertAllNode;
import org.enso.interpreter.runtime.data.hash.HashMapSizeNode;

/** Puts the warnings of two values together, up to a limit. */
@GenerateUncached
public abstract class MergeWarningsNode extends Node {
  MergeWarningsNode() {}

  /* Note [The Oldest Warnings Are Kept]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A value has at most EnsoContext.getWarningsLimit warnings. When there are
   * more, the oldest are kept, by the sequence id a warning gets when it is
   * made (`Warning.getAge`). An old warning is nearer to the cause: the later
   * ones often follow from it.
   *
   * It also makes the result independent of the way the warnings came
   * together. The oldest N of the oldest N of A and B, and of C, are the oldest
   * N of all three, in any order. So `a + b` and `b + a` have the same warnings,
   * and so do a function called in a loop of tail calls, called plainly, or
   * called by the id instrument.
   *
   * A vector wraps the warnings of its items in a Map_Error if it is asked to.
   * That makes new warnings, with new sequence ids, but they are as old as the
   * ones they were made from. So they compare by age, and the wrapped warnings
   * of a value are those that it has without wrapping, unless one warning is on
   * several items: it is then wrapped once for each.
   *
   * Everything that puts warnings together has to go through this node, or
   * through OldestWarnings when it has more than two maps.
   */

  @NeverDefault
  public static MergeWarningsNode build() {
    return MergeWarningsNodeGen.create();
  }

  public static MergeWarningsNode getUncached() {
    return MergeWarningsNodeGen.getUncached();
  }

  /**
   * @param frame the current frame
   * @param warnings warnings by their sequence ids, not more than {@code limit}
   * @param added warnings by their sequence ids; these too not more than {@code limit}, if they are
   *     the same map
   * @param limit how many warnings to keep
   * @return the warnings of both, the oldest ones if there are more than {@code limit}
   */
  public abstract EnsoHashMap execute(
      VirtualFrame frame, EnsoHashMap warnings, EnsoHashMap added, int limit);

  @Specialization
  EnsoHashMap doMerge(
      VirtualFrame frame,
      EnsoHashMap warnings,
      EnsoHashMap added,
      int limit,
      @Cached HashMapSizeNode sizeNode,
      @Cached HashMapInsertAllNode insertAllNode) {
    if (warnings == added) {
      // two values made from the same one
      return warnings;
    }
    var size = sizeNode.execute(warnings);
    var addedSize = sizeNode.execute(added);
    if (size + addedSize > limit) {
      return mergeOldest(warnings, added, limit);
    }
    return size == 0 ? added : insertAllNode.executeInsertAll(frame, warnings, added);
  }

  /**
   * Operands that are full of warnings meet again and again in a computation, so this returns one
   * of the maps where it can: making a new one costs many times more than looking at them.
   */
  @TruffleBoundary
  private static EnsoHashMap mergeOldest(EnsoHashMap warnings, EnsoHashMap added, int limit) {
    if (areFullAndOlder(warnings, added, limit)) {
      return warnings;
    }
    if (areFullAndOlder(added, warnings, limit)) {
      return added;
    }
    var ordered = OldestWarnings.byAge(warnings);
    var addedOrdered = OldestWarnings.byAge(added);
    if (isOldest(ordered, addedOrdered, limit)) {
      return warnings;
    }
    if (isOldest(addedOrdered, ordered, limit)) {
      return added;
    }
    var oldest = OldestWarnings.create(limit);
    oldest.addAll(warnings);
    oldest.addAll(added);
    return oldest.toMap();
  }

  /**
   * Whether there are {@code limit} warnings, all of them older than all the others. The usual
   * case, and seen without sorting them.
   */
  private static boolean areFullAndOlder(EnsoHashMap warnings, EnsoHashMap others, int limit) {
    var values = warnings.getValues();
    if (values.length != limit) {
      return false;
    }
    var youngest = Long.MIN_VALUE;
    for (var warning : values) {
      youngest = Math.max(youngest, ((Warning) warning).getAge());
    }
    for (var other : others.getValues()) {
      if (((Warning) other).getAge() <= youngest) {
        return false;
      }
    }
    return true;
  }

  /** Whether {@code all} are the {@code limit} oldest ones of both; both have the oldest first. */
  private static boolean isOldest(Warning[] all, Warning[] others, int limit) {
    if (all.length != limit) {
      return false;
    }
    for (var other : others) {
      if (limit == 0 || OldestWarnings.BY_AGE.compare(other, all[limit - 1]) > 0) {
        return true;
      }
      if (Arrays.binarySearch(all, other, OldestWarnings.BY_AGE) < 0) {
        return false;
      }
    }
    return true;
  }
}

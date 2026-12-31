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
   * made. An old warning is nearer to the cause: the later ones often follow
   * from it.
   *
   * It also makes the result independent of the way the warnings came
   * together. The oldest N of the oldest N of A and B, and of C, are the oldest
   * N of all three, in any order. So `a + b` and `b + a` have the same warnings,
   * and so do a function called in a loop of tail calls, called plainly, or
   * called by the id instrument.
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
   * @param added warnings by their sequence ids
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
    var ids = sequenceIds(warnings);
    var addedIds = sequenceIds(added);
    if (isOldest(ids, addedIds, limit)) {
      return warnings;
    }
    if (isOldest(addedIds, ids, limit)) {
      return added;
    }
    var oldest = OldestWarnings.create(limit);
    oldest.addAll(warnings);
    oldest.addAll(added);
    return oldest.toMap();
  }

  /** The sequence ids of the warnings, in ascending order. */
  private static long[] sequenceIds(EnsoHashMap warnings) {
    var values = warnings.getValues();
    var ids = new long[values.length];
    for (var i = 0; i < ids.length; i++) {
      ids[i] = ((Warning) values[i]).getSequenceId();
    }
    Arrays.sort(ids);
    return ids;
  }

  /** Whether {@code ids} are the {@code limit} oldest ones of both; both are in ascending order. */
  private static boolean isOldest(long[] ids, long[] others, int limit) {
    if (ids.length != limit) {
      return false;
    }
    for (var other : others) {
      if (limit == 0 || other > ids[limit - 1]) {
        return true;
      }
      if (Arrays.binarySearch(ids, other) < 0) {
        return false;
      }
    }
    return true;
  }
}

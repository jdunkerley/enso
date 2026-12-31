package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.dsl.Cached;
import com.oracle.truffle.api.dsl.Cached.Shared;
import com.oracle.truffle.api.dsl.GenerateUncached;
import com.oracle.truffle.api.dsl.NeverDefault;
import com.oracle.truffle.api.dsl.Specialization;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.interop.InvalidArrayIndexException;
import com.oracle.truffle.api.library.CachedLibrary;
import com.oracle.truffle.api.nodes.Node;
import com.oracle.truffle.api.profiles.ConditionProfile;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;
import org.enso.interpreter.runtime.data.hash.HashMapInsertNode;
import org.enso.interpreter.runtime.data.hash.HashMapSizeNode;
import org.enso.interpreter.runtime.data.vector.ArrayLikeAtNode;
import org.enso.interpreter.runtime.data.vector.ArrayLikeLengthNode;
import org.enso.interpreter.runtime.error.DataflowError;
import org.enso.interpreter.runtime.error.PanicSentinel;

@GenerateUncached
public abstract class AppendWarningNode extends Node {

  @NeverDefault
  public static AppendWarningNode build() {
    return AppendWarningNodeGen.create();
  }

  public static AppendWarningNode getUncached() {
    return AppendWarningNodeGen.getUncached();
  }

  /**
   * Appends a warning to the given object.
   *
   * @param object Object that will have the warning appended
   * @param warnings Either an array-like object containing warnings to append, or a single warning.
   *     It is expected that all the elements in the container are of {@link Warning} class.
   * @return A wrapped object with warnings
   */
  public abstract Object executeAppend(VirtualFrame frame, Object object, Object warnings);

  @Specialization(guards = "!isError(object)")
  WithWarnings doSingleWarning(
      VirtualFrame frame,
      Object object,
      Warning warning,
      @Cached HashMapInsertNode mapInsertNode,
      @Shared @Cached MergeWarningsNode mergeNode,
      @Shared @Cached HashMapSizeNode sizeNode,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    var warnings =
        mapInsertNode.execute(frame, EnsoHashMap.empty(), warning.getSequenceId(), warning);
    return append(frame, object, warnings, mergeNode, sizeNode, isWithWarnsProfile);
  }

  @Specialization(guards = "!isError(object)")
  WithWarnings doMultipleWarningsArray(
      VirtualFrame frame,
      Object object,
      Warning[] warnings,
      @Shared @Cached MergeWarningsNode mergeNode,
      @Shared @Cached HashMapSizeNode sizeNode,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    var oldest = OldestWarnings.create(EnsoContext.get(this).getWarningsLimit());
    for (var warning : warnings) {
      oldest.add(warning);
    }
    return append(frame, object, oldest.toMap(), mergeNode, sizeNode, isWithWarnsProfile);
  }

  /** This specialization should be the most frequent. */
  @Specialization(guards = "!isError(object)")
  WithWarnings doMultipleWarningsHashMap(
      VirtualFrame frame,
      Object object,
      EnsoHashMap warnings,
      @Shared @Cached MergeWarningsNode mergeNode,
      @Shared @Cached HashMapSizeNode sizeNode,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    return append(frame, object, warnings, mergeNode, sizeNode, isWithWarnsProfile);
  }

  @Specialization(
      guards = {"interop.hasArrayElements(warnings)", "!isError(object)", "!isWarnArray(warnings)"})
  WithWarnings doMultipleWarningsInterop(
      VirtualFrame frame,
      Object object,
      Object warnings,
      @CachedLibrary(limit = "3") InteropLibrary interop,
      @Cached ArrayLikeAtNode atNode,
      @Cached ArrayLikeLengthNode lengthNode,
      @Shared @Cached MergeWarningsNode mergeNode,
      @Shared @Cached HashMapSizeNode sizeNode,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    assert !(warnings instanceof Warning[]);
    var oldest = OldestWarnings.create(EnsoContext.get(this).getWarningsLimit());
    for (long i = 0; i < lengthNode.executeLength(warnings); i++) {
      try {
        oldest.add((Warning) atNode.executeAt(warnings, i));
      } catch (InvalidArrayIndexException e) {
        throw CompilerDirectives.shouldNotReachHere(e);
      } catch (ClassCastException e) {
        throw EnsoContext.get(this).raiseAssertionPanic(this, "Expected warning object", e);
      }
    }
    return append(frame, object, oldest.toMap(), mergeNode, sizeNode, isWithWarnsProfile);
  }

  /** Note [The Oldest Warnings Are Kept] in {@link MergeWarningsNode}. */
  private WithWarnings append(
      VirtualFrame frame,
      Object object,
      EnsoHashMap added,
      MergeWarningsNode mergeNode,
      HashMapSizeNode sizeNode,
      ConditionProfile isWithWarnsProfile) {
    var limit = EnsoContext.get(this).getWarningsLimit();
    if (isWithWarnsProfile.profile(object instanceof WithWarnings)) {
      var withWarnings = (WithWarnings) object;
      var warnings = mergeNode.execute(frame, withWarnings.warnings, added, limit);
      return new WithWarnings(withWarnings.value, limit, withWarnings.limitReached, warnings);
    } else {
      // the usual case: no map is made
      var warnings =
          sizeNode.execute(added) <= limit
              ? added
              : mergeNode.execute(frame, EnsoHashMap.empty(), added, limit);
      return new WithWarnings(object, limit, false, warnings);
    }
  }

  @Specialization(guards = "isError(object)")
  Object dontAnnotateError(Object object, Object ignoreWarnings) {
    return object;
  }

  static boolean isWarnArray(Object obj) {
    return obj instanceof Warning[];
  }

  /**
   * Errors take no warnings. That includes the value the instrument gives an expression that
   * panicked: wrapped in warnings, it would no longer be seen as a panic, and {@code Panic.catch}
   * would miss it.
   */
  static boolean isError(Object obj) {
    return obj instanceof DataflowError || obj instanceof PanicSentinel;
  }
}

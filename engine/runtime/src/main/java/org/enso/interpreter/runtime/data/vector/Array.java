package org.enso.interpreter.runtime.data.vector;

import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.dsl.Cached;
import com.oracle.truffle.api.dsl.Cached.Shared;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.interop.InvalidArrayIndexException;
import com.oracle.truffle.api.interop.UnsupportedMessageException;
import com.oracle.truffle.api.library.CachedLibrary;
import com.oracle.truffle.api.library.ExportLibrary;
import com.oracle.truffle.api.library.ExportMessage;
import com.oracle.truffle.api.profiles.BranchProfile;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.TreeSet;
import org.enso.interpreter.dsl.Builtin;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.builtin.BuiltinObject;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;
import org.enso.interpreter.runtime.data.hash.HashMapInsertNode;
import org.enso.interpreter.runtime.data.hash.HashMapSizeNode;
import org.enso.interpreter.runtime.warning.AppendWarningNode;
import org.enso.interpreter.runtime.warning.MergeWarningsNode;
import org.enso.interpreter.runtime.warning.OldestWarnings;
import org.enso.interpreter.runtime.warning.Warning;
import org.enso.interpreter.runtime.warning.WarningsLibrary;

/** A primitive boxed array type for use in the runtime. */
@ExportLibrary(InteropLibrary.class)
@ExportLibrary(WarningsLibrary.class)
@Builtin(pkg = "mutable", stdlibName = "Standard.Base.Data.Array.Array")
final class Array extends BuiltinObject {
  private final Object[] items;

  /** If true, some elements contain warning, and thus, this Array contains warning. */
  private Boolean withWarnings;

  private EnsoHashMap cachedWarningsWrapped;

  private EnsoHashMap cachedWarningsUnwrapped;

  /**
   * Creates a new array
   *
   * @param items the element values
   */
  private Array(Object... items) {
    this.items = items;
  }

  static Array wrap(Object... items) {
    assert noNulls(items);
    return new Array(items);
  }

  static Array allocate(long size) {
    var arr = new Object[Math.toIntExact(size)];
    return new Array(arr);
  }

  private static boolean noNulls(Object[] arr) {
    for (Object o : arr) {
      if (o == null) {
        return false;
      }
    }
    return true;
  }

  /**
   * @return the elements of this array as a java array.
   */
  final Object[] getItems() {
    return items;
  }

  @Override
  protected String builtinName() {
    return "Array";
  }

  /**
   * Marks the object as array-like for Polyglot APIs.
   *
   * @return {@code true}
   */
  @ExportMessage
  boolean hasArrayElements() {
    return true;
  }

  /**
   * Handles reading an element by index through the polyglot API.
   *
   * @param index the index to read
   * @return the element value at the provided index
   * @throws InvalidArrayIndexException when the index is out of bounds.
   */
  @ExportMessage
  Object readArrayElement(
      long index,
      @CachedLibrary(limit = "3") WarningsLibrary warnings,
      @Cached BranchProfile errProfile,
      @Cached BranchProfile hasWarningsProfile,
      @Cached AppendWarningNode appendWarningNode,
      @Cached BranchProfile shouldWrapProfile,
      @Cached HashMapSizeNode mapSizeNode,
      @Cached MergeWarningsNode mergeNode)
      throws InvalidArrayIndexException, UnsupportedMessageException {
    if (index >= items.length || index < 0) {
      errProfile.enter();
      throw InvalidArrayIndexException.create(index);
    }

    var v = items[(int) index];
    if (this.hasWarnings(warnings)) {
      hasWarningsProfile.enter();
      var extractedWarnsMap =
          this.getWarnings(false, warnings, shouldWrapProfile, mapSizeNode, mergeNode);
      if (warnings.hasWarnings(v)) {
        v = warnings.removeWarnings(v);
      }
      return appendWarningNode.executeAppend(null, v, extractedWarnsMap);
    }

    return v;
  }

  long length() {
    return items.length;
  }

  /**
   * Exposes the size of this collection through the polyglot API.
   *
   * @return the size of this array
   */
  @ExportMessage
  long getArraySize() {
    return items.length;
  }

  /**
   * Exposes an index validity check through the polyglot API.
   *
   * @param index the index to check
   * @return {@code true} if the index is valid, {@code false} otherwise.
   */
  @ExportMessage
  boolean isArrayElementReadable(long index) {
    return index < getArraySize() && index >= 0;
  }

  @ExportMessage
  @TruffleBoundary
  @Override
  public String toDisplayString(boolean b) {
    return toString();
  }

  @Override
  @CompilerDirectives.TruffleBoundary
  public String toString() {
    return Arrays.toString(items);
  }

  private boolean hasWarningElements(Object[] items, WarningsLibrary warnings) {
    for (Object item : items) {
      if (warnings.hasWarnings(item)) {
        return true;
      }
    }
    return false;
  }

  @ExportMessage
  boolean hasWarnings(@Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warnings) {
    if (withWarnings == null) {
      withWarnings = hasWarningElements(items, warnings);
    }
    return withWarnings;
  }

  @ExportMessage
  EnsoHashMap getWarnings(
      boolean shouldWrap,
      @Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warnings,
      @Shared @Cached BranchProfile shouldWrapProfile,
      @Shared @Cached HashMapSizeNode mapSizeNode,
      @Shared @Cached MergeWarningsNode mergeNode)
      throws UnsupportedMessageException {
    var cache = shouldWrap ? cachedWarningsWrapped : cachedWarningsUnwrapped;
    if (cache == null) {
      var warnLimit = EnsoContext.get(warnings).getWarningsLimit();
      if (shouldWrap) {
        shouldWrapProfile.enter();
        cachedWarningsWrapped = collectWrappedWarnings(warnings, warnLimit);
        cache = cachedWarningsWrapped;
      } else {
        cachedWarningsUnwrapped = collectWarnings(warnings, mergeNode, warnLimit, mapSizeNode);
        cache = cachedWarningsUnwrapped;
      }
    }
    assert cache != null;
    return cache;
  }

  private EnsoHashMap collectWarnings(
      WarningsLibrary warningsLib,
      MergeWarningsNode mergeNode,
      int limit,
      HashMapSizeNode mapSizeNode)
      throws UnsupportedMessageException {
    var collected = EnsoHashMap.empty();
    // for all items from the one that passes the limit on: any of them can have older warnings
    // (Note [The Oldest Warnings Are Kept] in MergeWarningsNode)
    OldestWarnings oldest = null;
    for (var item : items) {
      if (warningsLib.hasWarnings(item)) {
        var added = warningsLib.getWarnings(item, false);
        if (oldest == null) {
          if (mapSizeNode.execute(collected) + mapSizeNode.execute(added) <= limit) {
            collected = mergeNode.execute(null, collected, added, limit);
            continue;
          }
          oldest = OldestWarnings.create(limit);
          oldest.addAll(collected);
        }
        oldest.addAll(added);
      }
    }
    return oldest == null ? collected : oldest.toMap();
  }

  private record ItemWarning(Warning warning, int item) {}

  private EnsoHashMap collectWrappedWarnings(WarningsLibrary warningsLib, int limit)
      throws UnsupportedMessageException {
    CompilerDirectives.transferToInterpreter();
    // items made from one value with warnings share its map
    var byAge = new IdentityHashMap<EnsoHashMap, Warning[]>();
    var oldest =
        new TreeSet<>(
            Comparator.comparingLong((ItemWarning found) -> found.warning().getAge())
                .thenComparingInt(ItemWarning::item)
                .thenComparingLong(found -> found.warning().getSequenceId()));
    for (var i = 0; i < items.length; i++) {
      if (warningsLib.hasWarnings(items[i])) {
        var ofItem =
            byAge.computeIfAbsent(warningsLib.getWarnings(items[i], true), OldestWarnings::byAge);
        for (var warning : ofItem) {
          if (!OldestWarnings.addBounded(oldest, new ItemWarning(warning, i), limit)) {
            // nor are the younger ones among the oldest
            break;
          }
        }
      }
    }
    // A wrapped warning is a new one. They are made item by item, those of an item from the oldest
    // on, so that their sequence ids tell that order.
    var kept = new ArrayList<>(oldest);
    kept.sort(Comparator.comparingInt(ItemWarning::item));
    var wrapped = new Warning[kept.size()];
    for (var i = 0; i < wrapped.length; i++) {
      wrapped[i] = Warning.wrapMapError(warningsLib, kept.get(i).warning(), kept.get(i).item());
    }
    return Warning.fromArrayToMap(wrapped, HashMapInsertNode.getUncached());
  }

  @ExportMessage
  Array removeWarnings(@Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warnings)
      throws UnsupportedMessageException {
    Object[] items = new Object[this.items.length];
    for (int i = 0; i < this.items.length; i++) {
      if (warnings.hasWarnings(this.items[i])) {
        items[i] = warnings.removeWarnings(this.items[i]);
      } else {
        items[i] = this.items[i];
      }
    }
    return new Array(items);
  }

  @ExportMessage
  boolean isLimitReached(
      @Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warnsLib,
      @Shared @Cached MergeWarningsNode mergeNode,
      @Shared @Cached HashMapSizeNode mapSizeNode,
      @Shared @Cached BranchProfile shouldWrapProfile) {
    try {
      int limit = EnsoContext.get(warnsLib).getWarningsLimit();
      var ourWarnings = getWarnings(false, warnsLib, shouldWrapProfile, mapSizeNode, mergeNode);
      return (int) mapSizeNode.execute(ourWarnings) >= limit;
    } catch (UnsupportedMessageException e) {
      return false;
    }
  }
}

package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.CompilerDirectives;
import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.dsl.Bind;
import com.oracle.truffle.api.dsl.Cached;
import com.oracle.truffle.api.dsl.Cached.Shared;
import com.oracle.truffle.api.interop.ArityException;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.interop.TruffleObject;
import com.oracle.truffle.api.interop.UnsupportedMessageException;
import com.oracle.truffle.api.library.CachedLibrary;
import com.oracle.truffle.api.library.ExportLibrary;
import com.oracle.truffle.api.library.ExportMessage;
import com.oracle.truffle.api.library.Message;
import com.oracle.truffle.api.library.ReflectionLibrary;
import com.oracle.truffle.api.nodes.Node;
import java.util.HashSet;
import java.util.LinkedHashMap;
import org.enso.interpreter.Constants;
import org.enso.interpreter.node.callable.InteropMethodCallNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.callable.UnresolvedSymbol;
import org.enso.interpreter.runtime.data.EnsoObject;
import org.enso.interpreter.runtime.data.Type;
import org.enso.interpreter.runtime.data.hash.EnsoHashMap;
import org.enso.interpreter.runtime.data.hash.HashMapSizeNode;
import org.enso.interpreter.runtime.data.text.Text;
import org.enso.interpreter.runtime.error.PanicException;
import org.enso.interpreter.runtime.error.PanicSentinel;
import org.enso.interpreter.runtime.library.dispatch.TypesLibrary;
import org.enso.interpreter.runtime.state.State;

/**
 * Represents a typical Enso <em>value with warnings</em>. As much of care as possible is taken to
 * delegate all operations to the underlaying {@code value}. Warnings are considered {@link
 * InteropLibrary#isException exceptional values} - e.g. one can check for them in Java polyglot
 * code as:
 *
 * <pre>
 *  Value value = ...;
 *  if (value.fitsInLong() && value.isException()) {
 *    // probably an Integer with a warning
 *    try {
 *      warningMulti.throwException();
 *    } catch (PolyglotException ex) {
 *      System.out.println("Warnings attached to " + value.asLong() + " are " + ex.getMessage());
 *    }
 *  }
 * </pre>
 */
@ExportLibrary(TypesLibrary.class)
@ExportLibrary(WarningsLibrary.class)
@ExportLibrary(ReflectionLibrary.class)
@ExportLibrary(value = InteropLibrary.class, delegateTo = "value")
public final class WithWarnings extends EnsoObject {
  final Object value;

  /**
   * Internal storage for warnings is a PE-friendly hash map. The key is a sequence ID (gathered
   * from {@link EnsoContext#nextSequenceId()} and the value is the warning itself. Note that it is
   * essential that sequenceId is the key so that the warnings are not duplicated.
   */
  final EnsoHashMap warnings;

  /** Whether there are as many warnings as the limit allows, or some were left out. */
  final boolean limitReached;

  /**
   * {@link #warnings} together with those {@link #value} has itself, such as the ones of the items
   * of a vector: plain, and wrapped. Computed when first asked for. Several threads can do that:
   * they come to equal results.
   */
  private EnsoHashMap allWarnings;

  private EnsoHashMap allWarningsWrapped;

  /**
   * Creates a new instance of value wrapped in warnings.
   *
   * @param value value to be wrapped in warnings
   * @param limit the warnings limit of the context
   * @param limitReached whether some warnings were left out already
   * @param warningsMap warnings originally attached to a value, not more than the limit
   */
  WithWarnings(Object value, int limit, boolean limitReached, EnsoHashMap warningsMap) {
    assert isAcceptableValue(value);
    var size = HashMapSizeNode.getUncached().execute(warningsMap);
    assert size <= limit;
    this.value = value;
    this.limitReached = limitReached || size >= limit;
    this.warnings = warningsMap;
  }

  /**
   * Explicit creation of WithWarnings. Use nodes like {@link AppendWarningNode} instead, unless
   * some warnings are left out before they get here.
   *
   * @param ctx the context, whose warnings limit applies
   * @param value value to be wrapped in warnings
   * @param isSomeLeftOut whether there were more warnings than these; the limit then counts as
   *     reached, but other warnings can still be added
   * @param warnings array of warnings to be attached to the {@code value}
   */
  @TruffleBoundary
  public static WithWarnings create(
      EnsoContext ctx, Object value, boolean isSomeLeftOut, Warning... warnings) {
    var limit = ctx.getWarningsLimit();
    var oldest = OldestWarnings.create(limit);
    for (var warning : warnings) {
      oldest.add(warning);
    }
    return new WithWarnings(value, limit, isSomeLeftOut, oldest.toMap());
  }

  private static boolean isAcceptableValue(Object value) {
    assert value != null;
    assert !(value instanceof WithWarnings) : "Trying to double wrap WithWarnings " + value;
    assert !(value instanceof PanicSentinel) : "Warnings would hide a panic: " + value;
    boolean goodValue =
        value instanceof TruffleObject
            || value instanceof Long
            || value instanceof Double
            || value instanceof Boolean;
    assert goodValue : "Unexpected value floating around " + value + " type: " + value.getClass();
    return goodValue;
  }

  public Object getValue() {
    return value;
  }

  /**
   * The value's own warnings that it does not have wrapped as well. A vector can have the warnings
   * of its items itself, too.
   */
  @TruffleBoundary
  private EnsoHashMap notWrapped(EnsoHashMap wrapped) {
    var ages = new HashSet<Long>();
    for (var warning : wrapped.getValues()) {
      ages.add(((Warning) warning).getAge());
    }
    var rest = new LinkedHashMap<Long, Warning>();
    for (var value : warnings.getValues()) {
      var warning = (Warning) value;
      if (!ages.contains(warning.getAge())) {
        rest.put(warning.getSequenceId(), warning);
      }
    }
    return rest.size() == HashMapSizeNode.getUncached().execute(warnings)
        ? warnings
        : EnsoHashMap.of(rest);
  }

  /**
   * Slow version of {@link #getWarningsArray(boolean, WarningsLibrary, MergeWarningsNode,
   * InteropLibrary)} that uses uncached version of nodes and libraries parameters.
   */
  public Warning[] getWarningsArray(boolean shouldWrap) {
    return getWarningsArray(
        shouldWrap,
        WarningsLibrary.getUncached(),
        MergeWarningsNode.getUncached(),
        InteropLibrary.getUncached());
  }

  public Warning[] getWarningsArray(
      boolean shouldWrap,
      WarningsLibrary warningsLibrary,
      MergeWarningsNode mergeNode,
      InteropLibrary interop) {
    return Warning.fromMapToArray(getWarnings(shouldWrap, warningsLibrary, mergeNode), interop);
  }

  @CompilerDirectives.TruffleBoundary
  private PanicException asException(Node where) {
    var warnsMap =
        this.getWarnings(false, WarningsLibrary.getUncached(), MergeWarningsNode.getUncached());
    var text = warningsToText(warnsMap, where, null);
    return new PanicException(text, where);
  }

  @CompilerDirectives.TruffleBoundary
  public static Text warningsToText(EnsoHashMap warnsMap, Node where, Text prefix)
      throws PanicException {
    var warns = Warning.fromMapToArray(warnsMap);
    var ctx = EnsoContext.get(where);
    var scopeOfToText = ctx.getBuiltins().textExtensions().getDefinitionScope();
    var toText = UnresolvedSymbol.build(Constants.Names.TO_TEXT, scopeOfToText);
    var node = InteropMethodCallNode.getUncached();
    var state = State.create(ctx);
    var text = Text.empty();
    for (var w : warns) {
      try {
        var wText = node.execute(toText, state, new Object[] {w.getValue()});
        if (wText instanceof Text t) {
          if (prefix != null) {
            text = text.add(prefix);
          }
          text = text.add(t);
        }
      } catch (ArityException e) {
        throw ctx.raiseAssertionPanic(where, null, e);
      }
    }
    return text;
  }

  @ExportMessage
  Object send(Message message, Object[] args, @CachedLibrary(limit = "3") ReflectionLibrary lib)
      throws Exception {
    return lib.send(value, message, args);
  }

  @ExportMessage
  boolean hasWarnings() {
    return true;
  }

  /**
   * All warnings that {@link #removeWarnings} takes away: those of the value itself, such as the
   * ones of the items of a vector, as well.
   */
  @ExportMessage
  EnsoHashMap getWarnings(
      boolean shouldWrap,
      @Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warningsLibrary,
      @Shared @Cached MergeWarningsNode mergeNode) {
    if (!warningsLibrary.hasWarnings(value)) {
      return warnings;
    }
    var all = shouldWrap ? allWarningsWrapped : allWarnings;
    if (all != null) {
      return all;
    }
    try {
      var ofValue = warningsLibrary.getWarnings(value, shouldWrap);
      var limit = EnsoContext.get(warningsLibrary).getWarningsLimit();
      if (shouldWrap) {
        all = mergeNode.execute(null, notWrapped(ofValue), ofValue, limit);
        allWarningsWrapped = all;
      } else {
        all = mergeNode.execute(null, warnings, ofValue, limit);
        allWarnings = all;
      }
      return all;
    } catch (UnsupportedMessageException e) {
      throw EnsoContext.get(warningsLibrary).raiseAssertionPanic(warningsLibrary, null, e);
    }
  }

  @ExportMessage
  Object removeWarnings(@Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warnings)
      throws UnsupportedMessageException {
    if (warnings.hasWarnings(value)) {
      return warnings.removeWarnings(value);
    } else {
      return value;
    }
  }

  /** Whether the limit is reached, by the warnings of the value itself, or together with them. */
  @ExportMessage
  boolean isLimitReached(
      @Shared("warnsLib") @CachedLibrary(limit = "3") WarningsLibrary warningsLibrary,
      @Shared @Cached MergeWarningsNode mergeNode,
      @Cached HashMapSizeNode sizeNode) {
    if (limitReached) {
      return true;
    }
    if (!warningsLibrary.hasWarnings(value)) {
      return false;
    }
    return warningsLibrary.isLimitReached(value)
        || sizeNode.execute(getWarnings(false, warningsLibrary, mergeNode))
            >= EnsoContext.get(warningsLibrary).getWarningsLimit();
  }

  @ExportMessage
  boolean hasType(@Shared("typesLib") @CachedLibrary(limit = "3") TypesLibrary types) {
    return types.hasType(value);
  }

  @ExportMessage
  Type getType(@Shared("typesLib") @CachedLibrary(limit = "3") TypesLibrary types) {
    return types.getType(value);
  }

  @ExportMessage
  boolean hasSpecialDispatch() {
    return true;
  }

  @ExportMessage
  boolean isException() {
    return true;
  }

  @ExportMessage
  RuntimeException throwException(@Bind Node node) {
    throw asException(node);
  }

  @TruffleBoundary
  @Override
  @ExportMessage.Ignore
  public Object toDisplayString(boolean allowSideEffects) {
    return toDisplayString(allowSideEffects, InteropLibrary.getUncached());
  }

  @ExportMessage
  public Object toDisplayString(
      boolean allowSideEffects, @CachedLibrary("this.value") InteropLibrary interop) {
    return interop.toDisplayString(value, allowSideEffects);
  }

  @Override
  public String toString() {
    return "WithWarnings{"
        + value
        + " has "
        + HashMapSizeNode.getUncached().execute(warnings)
        + " warnings"
        + (limitReached ? " (warnings limit reached)}" : "}");
  }
}

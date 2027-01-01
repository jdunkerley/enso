package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.dsl.Cached;
import com.oracle.truffle.api.dsl.Cached.Shared;
import com.oracle.truffle.api.dsl.NeverDefault;
import com.oracle.truffle.api.dsl.Specialization;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.interop.InvalidArrayIndexException;
import com.oracle.truffle.api.interop.UnsupportedMessageException;
import com.oracle.truffle.api.library.CachedLibrary;
import com.oracle.truffle.api.nodes.Node;
import com.oracle.truffle.api.profiles.ConditionProfile;
import org.enso.interpreter.dsl.AcceptsWarning;
import org.enso.interpreter.dsl.BuiltinMethod;
import org.enso.interpreter.runtime.EnsoContext;

@BuiltinMethod(
    type = "Warning",
    name = "set_array",
    description = "Sets all the warnings associated with the value.")
public abstract class SetWarningsNode extends Node {
  private static SetWarningsNode uncached;

  @Child private WarningsLibrary warningsLib;

  SetWarningsNode(WarningsLibrary lib) {
    this.warningsLib = lib;
  }

  @NeverDefault
  public static SetWarningsNode build() {
    return SetWarningsNodeGen.create(WarningsLibrary.getFactory().createDispatched(3));
  }

  @NeverDefault
  public static SetWarningsNode getUncached() {
    if (uncached == null) {
      uncached = SetWarningsNodeGen.create(WarningsLibrary.getUncached());
    }
    return uncached;
  }

  /**
   * Cleans all warnings from the provided value and attaches new ones.
   *
   * @param frame frame with local variables
   * @param value value (potentially with some warnings) to get {@code warnings} attached
   * @param warnings warnings to attach to {@code value}
   * @return value with <strong>only</strong> those provided warnings attached
   */
  public final Object execute(VirtualFrame frame, @AcceptsWarning Object value, Object warnings) {
    Object pure;
    try {
      pure = warningsLib.removeWarnings(value);
    } catch (UnsupportedMessageException ex) {
      pure = value;
    }
    return executeAttach(frame, pure, warnings);
  }

  abstract Object executeAttach(VirtualFrame frame, Object value, Object warnings);

  @Specialization(guards = "isEmpty(warnings, interop)")
  Object doEmpty(
      VirtualFrame frame,
      Object object,
      Object warnings,
      @Shared @CachedLibrary(limit = "3") InteropLibrary interop,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    if (isWithWarnsProfile.profile(object instanceof WithWarnings)) {
      return ((WithWarnings) object).value;
    } else {
      return object;
    }
  }

  @Specialization(guards = "!isEmpty(warnings, interop)")
  Object doSetArray(
      VirtualFrame frame,
      Object object,
      Warning[] warnings,
      @Shared @CachedLibrary(limit = "3") InteropLibrary interop,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    var oldest = OldestWarnings.create(EnsoContext.get(this).getWarningsLimit());
    for (var warning : warnings) {
      oldest.add(warning);
    }
    return set(object, oldest, isWithWarnsProfile);
  }

  @Specialization(guards = {"!isEmpty(warnings, interop)", "!isWarnArray(warnings)"})
  Object doSetInteropArray(
      VirtualFrame frame,
      Object object,
      Object warnings,
      @Shared @CachedLibrary(limit = "3") InteropLibrary interop,
      @Shared @Cached ConditionProfile isWithWarnsProfile) {
    assert !(warnings instanceof Warning[]);
    var ctx = EnsoContext.get(this);
    try {
      var oldest = OldestWarnings.create(ctx.getWarningsLimit());
      var size = interop.getArraySize(warnings);
      for (long i = 0; i < size; i++) {
        oldest.add((Warning) interop.readArrayElement(warnings, i));
      }
      return set(object, oldest, isWithWarnsProfile);
    } catch (ClassCastException | UnsupportedMessageException | InvalidArrayIndexException e) {
      throw ctx.raiseAssertionPanic(this, "Expected Warning, got something else", e);
    }
  }

  private Object set(Object object, OldestWarnings oldest, ConditionProfile isWithWarnsProfile) {
    var plain =
        isWithWarnsProfile.profile(object instanceof WithWarnings)
            ? ((WithWarnings) object).value
            : object;
    var limit = EnsoContext.get(this).getWarningsLimit();
    return new WithWarnings(plain, limit, false, oldest.toMap());
  }

  protected static boolean isEmpty(Object warns, InteropLibrary interop) {
    if (warns instanceof Warning[] warnsArray) {
      return warnsArray.length == 0;
    }
    if (interop.hasArrayElements(warns)) {
      try {
        return interop.getArraySize(warns) == 0;
      } catch (UnsupportedMessageException e) {
        return false;
      }
    }
    return false;
  }

  protected static boolean isWarnArray(Object obj) {
    return obj instanceof Warning[];
  }
}

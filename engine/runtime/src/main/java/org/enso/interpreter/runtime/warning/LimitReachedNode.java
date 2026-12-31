package org.enso.interpreter.runtime.warning;

import com.oracle.truffle.api.dsl.Specialization;
import com.oracle.truffle.api.library.CachedLibrary;
import com.oracle.truffle.api.nodes.Node;
import org.enso.interpreter.dsl.AcceptsWarning;
import org.enso.interpreter.dsl.BuiltinMethod;

@BuiltinMethod(
    type = "Warning",
    name = "limit_reached",
    description =
        "Returns `true` if the maximal number of warnings has been reached, `false` otherwise.")
/**
 * This counts a warning once, as {@code Warning.get_all} does. With {@code wrap_errors=True}, a
 * warning that is on several items of a vector is in the list once for each of them, so that list
 * can be cut at the limit although the value does not have that many warnings, and this is {@code
 * false}. That is intended: it says whether the value has lost warnings.
 */
public abstract class LimitReachedNode extends Node {
  public static LimitReachedNode build() {
    return LimitReachedNodeGen.create();
  }

  public abstract boolean execute(@AcceptsWarning Object value);

  @Specialization
  boolean doIt(Object value, @CachedLibrary(limit = "3") WarningsLibrary warnsLib) {
    return warnsLib.hasWarnings(value) && warnsLib.isLimitReached(value);
  }
}

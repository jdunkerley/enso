package org.enso.interpreter.node.expression.builtin.runtime;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.nodes.Node;
import org.enso.interpreter.dsl.BuiltinMethod;
import org.enso.interpreter.runtime.EnsoContext;

@BuiltinMethod(
    type = "Context",
    name = "write_state_builtin",
    description = "Says that an undoable write was undone, or cannot be any more.")
final class WriteStateNode extends Node {

  Object execute(boolean isUndone) {
    var ctx = EnsoContext.get(this);
    log(ctx, isUndone);
    return ctx.getBuiltins().nothing();
  }

  @TruffleBoundary
  private static void log(EnsoContext ctx, boolean isUndone) {
    if (isUndone) {
      ctx.getWriteLog().undone();
    } else {
      ctx.getWriteLog().finalStep();
    }
  }
}

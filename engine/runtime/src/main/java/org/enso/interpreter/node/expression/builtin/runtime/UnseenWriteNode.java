package org.enso.interpreter.node.expression.builtin.runtime;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.nodes.Node;
import org.enso.interpreter.dsl.BuiltinMethod;
import org.enso.interpreter.dsl.Suspend;
import org.enso.interpreter.node.BaseNode;
import org.enso.interpreter.node.callable.thunk.ThunkExecutorNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;
import org.enso.interpreter.runtime.state.GetStateNode;
import org.enso.interpreter.runtime.state.HasContextEnabledNode;

@BuiltinMethod(
    type = "Context",
    name = "unseen_write_builtin",
    description = "Runs an action that writes only to a place of its own.",
    inlineable = true)
final class UnseenWriteNode extends Node {
  private @Child GetStateNode getNode = GetStateNode.create();
  private @Child HasContextEnabledNode hasContextEnabledNode = HasContextEnabledNode.create();
  private @Child ThunkExecutorNode thunkExecutorNode = ThunkExecutorNode.build();

  Object execute(VirtualFrame frame, boolean onlyDryRun, @Suspend Object action) {
    var ctx = EnsoContext.get(this);
    var isUnseen = !onlyDryRun || !isOutputEnabled(ctx);
    if (isUnseen) {
      enter(ctx);
    }
    try {
      return thunkExecutorNode.executeThunk(
          frame, action, ctx.currentState(), BaseNode.TailStatus.NOT_TAIL);
    } finally {
      if (isUnseen) {
        exit(ctx);
      }
    }
  }

  private boolean isOutputEnabled(EnsoContext ctx) {
    var environment =
        getNode.forClass(ExecutionEnvironment.class, EnsoContext::getGlobalExecutionEnvironment);
    var output = ctx.getBuiltins().context().getOutput();
    return hasContextEnabledNode.executeHasContextEnabled(environment, output);
  }

  @TruffleBoundary
  private static void enter(EnsoContext ctx) {
    ctx.getWriteLog().enterUnseenRegion();
  }

  @TruffleBoundary
  private static void exit(EnsoContext ctx) {
    ctx.getWriteLog().exitRegion(true);
  }
}

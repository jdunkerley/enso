package org.enso.interpreter.node.expression.builtin.runtime;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.nodes.Node;
import org.enso.interpreter.dsl.BuiltinMethod;
import org.enso.interpreter.dsl.Suspend;
import org.enso.interpreter.node.BaseNode;
import org.enso.interpreter.node.callable.thunk.ThunkExecutorNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.control.ThreadInterruptedException;
import org.enso.interpreter.runtime.error.DataflowError;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;
import org.enso.interpreter.runtime.state.GetStateNode;
import org.enso.interpreter.runtime.state.HasContextEnabledNode;

@BuiltinMethod(
    type = "Context",
    name = "undoable_write_builtin",
    description = "Runs a write that undoes itself if it does not get to its end.",
    inlineable = true)
final class UndoableWriteNode extends Node {
  private @Child GetStateNode getNode = GetStateNode.create();
  private @Child HasContextEnabledNode hasContextEnabledNode = HasContextEnabledNode.create();
  private @Child ThunkExecutorNode thunkExecutorNode = ThunkExecutorNode.build();

  Object execute(VirtualFrame frame, boolean undoneIfInterrupted, @Suspend Object action) {
    var ctx = EnsoContext.get(this);
    var environment =
        getNode.forClass(ExecutionEnvironment.class, EnsoContext::getGlobalExecutionEnvironment);
    var output = ctx.getBuiltins().context().getOutput();
    enter(ctx, hasContextEnabledNode.executeHasContextEnabled(environment, output));
    var isComplete = false;
    try {
      var result =
          thunkExecutorNode.executeThunk(
              frame, action, ctx.currentState(), BaseNode.TailStatus.NOT_TAIL);
      isComplete = !(result instanceof DataflowError);
      return result;
    } catch (ThreadInterruptedException e) {
      if (undoneIfInterrupted) {
        undone(ctx);
      }
      throw e;
    } finally {
      exit(ctx, isComplete);
    }
  }

  @TruffleBoundary
  private static void enter(EnsoContext ctx, boolean isAllowed) {
    ctx.getWriteLog().enterRegion(isAllowed);
  }

  @TruffleBoundary
  private static void undone(EnsoContext ctx) {
    ctx.getWriteLog().undone();
  }

  @TruffleBoundary
  private static void exit(EnsoContext ctx, boolean isComplete) {
    ctx.getWriteLog().exitRegion(isComplete);
  }
}

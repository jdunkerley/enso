package org.enso.interpreter.node.callable;

import com.oracle.truffle.api.CompilerDirectives.TruffleBoundary;
import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.nodes.ExplodeLoop;
import com.oracle.truffle.api.nodes.NodeInfo;
import com.oracle.truffle.api.profiles.BranchProfile;
import org.enso.interpreter.node.ExpressionNode;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.interpreter.runtime.data.vector.ArrayLikeHelpers;
import org.enso.interpreter.runtime.error.DataflowError;
import org.enso.interpreter.runtime.error.PanicSentinel;

@NodeInfo(shortName = "[]", description = "Creates a vector from given expressions.")
public final class SequenceLiteralNode extends ExpressionNode {
  /* Note [Whose List Has The Error]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A list with an error in it is that error. In a user's code it is wrapped in a `Map_Error` with
   * the index of the item, as `Vector.map` and `Vector.new` do, so that the user sees which item
   * failed. In the code of the standard library it is the plain error: an index into a list that
   * the user never wrote says nothing to them ("Error at index 0: The table has no existing
   * ordering"), and their code could no longer read the fields of the error that the function gives.
   *
   * What counts is where the list is written, not who calls: the namespace of the package of its
   * module, asked once, when the list is compiled (`IrToTruffle`). So a list that the user passes
   * to a library function keeps its index. The test projects and the libraries outside the
   * namespace `Standard` count as the user's code.
   */

  private @Children ExpressionNode[] items;

  /**
   * Whether an error is wrapped with the index of its item. See Note [Whose List Has The Error].
   */
  private final boolean isIndexShown;

  /** Until an item is an error, compiled code keeps no `errorAt` from item to item. */
  private final BranchProfile errorProfile = BranchProfile.create();

  private SequenceLiteralNode(ExpressionNode[] items, boolean isIndexShown) {
    this.items = items;
    this.isIndexShown = isIndexShown;
  }

  /**
   * Creates a new instance of this node.
   *
   * @param items the expressions evaluating to the vector elements.
   * @param isIndexShown whether an error among the items is wrapped with its index. See Note [Whose
   *     List Has The Error].
   * @return a new instance of this node.
   */
  public static SequenceLiteralNode build(ExpressionNode[] items, boolean isIndexShown) {
    return new SequenceLiteralNode(items, isIndexShown);
  }

  /**
   * Executes the node. All items are evaluated, also those after a dataflow error.
   *
   * @param frame the stack frame for execution.
   * @return a vector containing the results of evaluating child expressions, or the first dataflow
   *     error among them.
   */
  @Override
  @ExplodeLoop
  public Object executeGeneric(VirtualFrame frame) {
    Object[] itemValues = new Object[items.length];
    int errorAt = -1;
    for (int i = 0; i < items.length; i++) {
      itemValues[i] = items[i].executeGeneric(frame);
      if (itemValues[i] instanceof PanicSentinel sentinel) {
        throw sentinel;
      }
      if (itemValues[i] instanceof DataflowError) {
        errorProfile.enter();
        if (errorAt < 0) {
          errorAt = i;
        }
      }
    }
    if (errorAt >= 0) {
      return errorOfItem(errorAt, (DataflowError) itemValues[errorAt]);
    }
    return ArrayLikeHelpers.asVectorWithCheckAt(itemValues);
  }

  @TruffleBoundary
  private DataflowError errorOfItem(int index, DataflowError error) {
    if (!isIndexShown || error == DataflowError.UNINITIALIZED) {
      return error;
    }
    var payload =
        EnsoContext.get(this).getBuiltins().error().makeMapError(index, error.getPayload());
    return DataflowError.withDefaultTrace(payload, this);
  }
}

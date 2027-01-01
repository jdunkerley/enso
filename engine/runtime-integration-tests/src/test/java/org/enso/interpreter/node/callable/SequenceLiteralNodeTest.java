package org.enso.interpreter.node.callable;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.fail;

import com.oracle.truffle.api.frame.VirtualFrame;
import org.enso.interpreter.node.ExpressionNode;
import org.enso.interpreter.node.expression.literal.LiteralNode;
import org.enso.interpreter.runtime.data.atom.Atom;
import org.enso.interpreter.runtime.data.atom.StructsLibrary;
import org.enso.interpreter.runtime.error.DataflowError;
import org.enso.interpreter.runtime.error.PanicException;
import org.enso.interpreter.runtime.error.PanicSentinel;
import org.enso.test.utils.ContextUtils;
import org.junit.ClassRule;
import org.junit.Test;

public class SequenceLiteralNodeTest {
  @ClassRule public static final ContextUtils ctxRule = ContextUtils.createDefault();

  public SequenceLiteralNodeTest() {}

  @Test
  public void propagatePanicSentinelImpl() {
    var sentinel = new PanicSentinel(new PanicException(0L, null), null);

    var one = LiteralNode.build(1);
    var two = LiteralNode.build(2);
    var three = LiteralNode.build(sentinel);
    var four = LiteralNode.build(4);
    var seq = SequenceLiteralNode.build(new ExpressionNode[] {one, two, three, four}, true);

    try {
      var res = seq.executeGeneric(null);
      fail("Unexpected result. PanicSentinel should have been thrown: " + res);
    } catch (PanicSentinel ex) {
      if (sentinel != ex) {
        fail("The right exception should have been propagated!");
      }
    }
  }

  @Test
  public void firstDataflowErrorIsTheResultWithItsIndex() {
    var first = DataflowError.withDefaultTrace("first", null);
    var result = (DataflowError) evaluateWithErrors(first, true);
    var payload = (Atom) result.getPayload();
    assertEquals("Map_Error", payload.getConstructor().getType().getName());
    var structs = StructsLibrary.getUncached();
    assertEquals(1L, structs.getField(payload, 0));
    assertSame(first.getPayload(), structs.getField(payload, 1));
  }

  @Test
  public void firstDataflowErrorIsTheResultAsItIsInTheStandardLibrary() {
    var first = DataflowError.withDefaultTrace("first", null);
    assertSame(first, evaluateWithErrors(first, false));
  }

  /** The result of a list with {@code first} at index 1, and another error after it. */
  private static Object evaluateWithErrors(DataflowError first, boolean isIndexShown) {
    var second = DataflowError.withDefaultTrace("second", null);
    var evaluated = new int[1];
    var last =
        new ExpressionNode() {
          @Override
          public Object executeGeneric(VirtualFrame frame) {
            evaluated[0]++;
            return 4L;
          }
        };
    var items =
        new ExpressionNode[] {
          LiteralNode.build(1), LiteralNode.build(first), LiteralNode.build(second), last
        };
    var result = SequenceLiteralNode.build(items, isIndexShown).executeGeneric(null);
    assertEquals("The items after the error are evaluated, too", 1, evaluated[0]);
    return result;
  }
}

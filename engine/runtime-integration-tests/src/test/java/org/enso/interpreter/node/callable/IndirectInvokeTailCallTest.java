package org.enso.interpreter.node.callable;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;

import com.oracle.truffle.api.Truffle;
import com.oracle.truffle.api.frame.FrameDescriptor;
import com.oracle.truffle.api.frame.MaterializedFrame;
import java.util.Arrays;
import org.enso.common.MethodNames;
import org.enso.interpreter.node.BaseNode;
import org.enso.interpreter.runtime.Module;
import org.enso.interpreter.runtime.callable.UnresolvedSymbol;
import org.enso.interpreter.runtime.callable.argument.CallArgumentInfo;
import org.enso.interpreter.runtime.control.TailCallException;
import org.enso.interpreter.runtime.warning.Warning;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Value;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;

/**
 * The calls of the uncached flow add the warnings of what they call, or call on, to a tail call
 * that leaves through them.
 */
public class IndirectInvokeTailCallTest {
  @ClassRule public static final ContextUtils ctxRule = ContextUtils.createDefault();

  private static Value module;

  @BeforeClass
  public static void initModule() {
    module =
        ctxRule.eval(
            "enso",
            """
            from Standard.Base import all

            type Cell
                Value v

                doubled_plainly self = @Tail_Call double self.v

            double x = x * 2

            warned msg value = Warning.attach msg value
            """);
  }

  @AfterClass
  public static void disposeModule() {
    module = null;
  }

  private static Value eval(String expression) {
    return module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, expression);
  }

  @Test
  public void theIndirectCall() {
    var function = ctxRule.unwrapValue(eval("warned 'f' (x-> @Tail_Call double x)"));
    assertTailCallKeepsWarning(
        () ->
            IndirectInvokeCallableNodeGen.getUncached()
                .execute(
                    function,
                    emptyFrame(),
                    ctxRule.ensoContext().currentState(),
                    new Object[] {1L},
                    positional(1),
                    InvokeCallableNode.DefaultsExecutionMode.EXECUTE,
                    InvokeCallableNode.ArgumentsExecutionMode.PRE_EXECUTED,
                    BaseNode.TailStatus.TAIL_DIRECT));
  }

  @Test
  public void theIndirectMethodCall() {
    var self = ctxRule.unwrapValue(eval("warned 'self' (Cell.Value 1)"));
    var scope = ((Module) ctxRule.unwrapValue(module)).getScope();
    assertTailCallKeepsWarning(
        () ->
            IndirectInvokeMethodNodeGen.getUncached()
                .execute(
                    emptyFrame(),
                    ctxRule.ensoContext().currentState(),
                    UnresolvedSymbol.build("doubled_plainly", scope),
                    self,
                    new Object[] {self},
                    positional(1),
                    InvokeCallableNode.DefaultsExecutionMode.EXECUTE,
                    InvokeCallableNode.ArgumentsExecutionMode.PRE_EXECUTED,
                    BaseNode.TailStatus.TAIL_DIRECT,
                    0));
  }

  private static void assertTailCallKeepsWarning(ThrowingRunnable call) {
    var tailCall = assertThrows(TailCallException.class, call);
    assertNotNull("The tail call carries warnings", tailCall.getWarnings());
    assertEquals(1, Warning.fromMapToArray(tailCall.getWarnings()).length);
  }

  private static CallArgumentInfo[] positional(int count) {
    var schema = new CallArgumentInfo[count];
    Arrays.setAll(schema, i -> new CallArgumentInfo());
    return schema;
  }

  private static MaterializedFrame emptyFrame() {
    return Truffle.getRuntime()
        .createMaterializedFrame(new Object[0], FrameDescriptor.newBuilder().build());
  }
}

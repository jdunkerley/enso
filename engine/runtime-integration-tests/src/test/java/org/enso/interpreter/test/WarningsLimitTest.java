package org.enso.interpreter.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.enso.common.MethodNames;
import org.enso.common.RuntimeOptions;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Value;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;

/** A value made of several values with warnings has no more of them than the limit. */
public class WarningsLimitTest {
  private static final int LIMIT = 10;

  @ClassRule
  public static final ContextUtils ctxRule =
      ContextUtils.newBuilder()
          .withModifiedContext(
              bldr -> bldr.option(RuntimeOptions.WARNINGS_LIMIT, Integer.toString(LIMIT)))
          .build();

  private static Value module;

  @BeforeClass
  public static void initModule() {
    module =
        ctxRule.eval(
            "enso",
            """
            from Standard.Base import all

            type Pair_Of
                Value a b

            many prefix value n = if n == 0 then value else
                many prefix (Warning.attach prefix+n.to_text value) n-1
            """);
  }

  @AfterClass
  public static void disposeModule() {
    module = null;
  }

  private static Value eval(String expression) {
    return module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, expression);
  }

  private static void assertLimited(String expression) {
    assertEquals(LIMIT, eval("(Warning.get_all (" + expression + ")).length").asInt());
    assertTrue(eval("Warning.limit_reached (" + expression + ")").asBoolean());
  }

  @Test
  public void fieldsOfAnAtom() {
    assertLimited("Pair_Of.Value (many 'a' 1 8) (many 'b' 2 8)");
  }

  @Test
  public void bothSidesOfAnEquality() {
    assertLimited("(many 'a' 1 8) == (many 'b' 1 8)");
    assertLimited("(many 'a' (Pair_Of.Value 1 2) 8) == (many 'b' (Pair_Of.Value 1 2) 8)");
  }

  @Test
  public void equalityOfAtomsWithWarningsInTheirFields() {
    assertLimited("(Pair_Of.Value (many 'a' 1 8) 2) == (Pair_Of.Value (many 'b' 1 8) 2)");
  }

  @Test
  public void argumentsOfABuiltin() {
    assertLimited("[1, 2, 3].slice (many 'a' 0 8) (many 'b' 2 8)");
    assertLimited("'abc'.replace (many 'a' 'a' 8) (many 'b' 'b' 8)");
  }

  @Test
  public void itemsOfAVector() {
    assertLimited("[many 'a' 1 8, many 'b' 2 8]");
  }

  @Test
  public void aVectorAndItsItems() {
    assertEquals(LIMIT, eval("(Warning.get_all (many 'v' [many 'a' 1 8] 8)).length").asInt());
  }

  @Test
  public void wrappedWarningsOfAVector() {
    assertEquals(
        LIMIT,
        eval("(Warning.get_all [many 'a' 1 8, many 'b' 2 8] wrap_errors=True).length").asInt());
  }
}

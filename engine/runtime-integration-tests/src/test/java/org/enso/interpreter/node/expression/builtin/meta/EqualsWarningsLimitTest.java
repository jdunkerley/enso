package org.enso.interpreter.node.expression.builtin.meta;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.enso.common.MethodNames;
import org.enso.common.RuntimeOptions;
import org.enso.interpreter.runtime.warning.Warning;
import org.enso.test.utils.ContextUtils;
import org.junit.ClassRule;
import org.junit.Test;

/**
 * The warnings of an equality are limited too. In a program, {@code ==} takes the warnings off its
 * left side first (see {@code WarningsLimitTest}); here both sides still have them.
 */
public class EqualsWarningsLimitTest {
  private static final int LIMIT = 10;

  @ClassRule
  public static final ContextUtils ctxRule =
      ContextUtils.newBuilder()
          .withModifiedContext(
              bldr -> bldr.option(RuntimeOptions.WARNINGS_LIMIT, Integer.toString(LIMIT)))
          .build();

  @Test
  public void bothSidesWithWarnings() {
    var module =
        ctxRule.eval(
            "enso",
            """
            from Standard.Base import all

            many prefix value n = if n == 0 then value else
                many prefix (Warning.attach prefix+n.to_text value) n-1
            """);
    var left = module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, "many 'a' 1 8");
    var right = module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, "many 'b' 1 8");
    var equals =
        EqualsNode.getUncached()
            .execute(null, ctxRule.unwrapValue(left), ctxRule.unwrapValue(right));
    assertTrue(equals.isTrue());
    assertEquals(LIMIT, Warning.fromMapToArray(equals.getWarnings()).length);
  }
}

package org.enso.compiler.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.PolyglotException;
import org.junit.After;
import org.junit.ClassRule;
import org.junit.Test;

/**
 * A parameter of a function type may be named: {@code (item : Any) -> Any}. The name is descriptive
 * only; the type resolves as if it were {@code Any -> Any}.
 */
public class NamedFunctionTypesTest {
  @ClassRule public static final ContextUtils ctx = ContextUtils.createDefault();

  @After
  public void resetOut() {
    ctx.resetOut();
  }

  @Test
  public void namedParametersInAscriptionsAndSignatures() {
    var code =
        """
        from Standard.Base import all

        type My
            Value v

            apply self (function : (item : Any) -> Any) = function self.v

            apply2 self (function : (index : Integer) -> (item : Any) -> Any) = function 0 self.v

        my_map : Vector -> ((item : Any) -> Any) -> Vector
        my_map vec function = vec.map function

        main =
            IO.println ((My.Value 3).apply x-> x+1)
            IO.println ((My.Value 3).apply2 i-> x-> x+i)
            IO.println (my_map [1, 2] (x-> x*2))
        """;
    ctx.evalModule(code, "named_function_types", "main");
    assertEquals("4\n3\n[2, 4]\n", ctx.getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParameterInASignatureLineOfAnAccumulator() {
    var code =
        """
        from Standard.Base import all

        my_fold : Any -> ((accumulator : Any) -> (item : Any) -> Any) -> Vector -> Any
        my_fold init function vec = vec.fold init function

        main = my_fold 10 (acc-> x-> acc+x) [1, 2, 3]
        """;
    var res = ctx.evalModule(code, "named_fold", "main");
    assertEquals(16, res.asInt());
  }

  @Test
  public void namedParametersInAConstructorFieldAndALocalFunction() {
    var code =
        """
        from Standard.Base import all

        type Holder
            Value (function : (item : Any) -> Any)

            run self x = self.function x

        main =
            item = 10
            apply (f : (item : Integer) -> Integer) = f item
            IO.println ((Holder.Value (x-> x*3)).run 2)
            IO.println (apply (x-> x+1))
        """;
    ctx.evalModule(code, "named_constructor", "main");
    assertEquals("6\n11\n", ctx.getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParameterInAUnion() {
    var code =
        """
        from Standard.Base import all

        type My
            Value v

            check self (condition : Text | ((item : Any) -> Boolean)) = case condition of
                t : Text -> t
                f -> f self.v

        main =
            IO.println ((My.Value 3).check (x-> x > 2))
            IO.println ((My.Value 3).check "t")
        """;
    ctx.evalModule(code, "named_union", "main");
    assertEquals("True\nt\n", ctx.getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void theTypeOfANamedParameterIsStillResolved() {
    var code =
        """
        from Standard.Base import all

        type My
            Value v

            apply self (function : (item : Missing_Type) -> Any) = function self.v

        main = (My.Value 3).apply x-> x+1
        """;
    try {
      var res = ctx.evalModule(code, "named_missing", "main");
      fail("Expecting a compilation failure, not: " + res);
    } catch (PolyglotException e) {
      assertTrue("It is a syntax error: " + e.getMessage(), e.isSyntaxError());
      var out = ctx.getOut();
      assertTrue(
          "Reports the missing type: " + out,
          out.contains("The name `Missing_Type` could not be found"));
      assertTrue("Does not report the parameter name: " + out, !out.contains("`item`"));
    }
  }

  @Test
  public void aNonFunctionFailsAsForAnUnnamedFunctionType() {
    var unnamed = failureOfApplyingTo("(function : Any -> Any)", "named_cmp_unnamed");
    var named = failureOfApplyingTo("(function : (item : Any) -> Any)", "named_cmp_named");
    assertEquals(unnamed, named);
    assertTrue("It fails: " + named, named.startsWith("exception: "));
  }

  @Test
  public void aNonFunctionFailsAsForAnUnnamedFunctionTypeOnASignatureLine() {
    var unnamed = failureOfSignatureApplyingTo("(Any -> Any)", "named_sig_unnamed");
    var named = failureOfSignatureApplyingTo("((item : Any) -> Any)", "named_sig_named");
    assertEquals(unnamed, named);
    assertTrue("It fails: " + named, named.startsWith("exception: "));
  }

  private static String failureOfApplyingTo(String argument, String moduleName) {
    var code =
        """
        from Standard.Base import all

        type My
            Value v

            apply self %s = function self.v

        main = (My.Value 3).apply 42
        """
            .formatted(argument);
    return failureMessage(code, moduleName);
  }

  private static String failureOfSignatureApplyingTo(String type, String moduleName) {
    var code =
        """
        from Standard.Base import all

        apply : %s -> Any
        apply function = function 3

        main = apply 42
        """
            .formatted(type);
    return failureMessage(code, moduleName);
  }

  private static String failureMessage(String code, String moduleName) {
    try {
      var res = ctx.evalModule(code, moduleName, "main");
      return "value: " + res;
    } catch (PolyglotException e) {
      return "exception: " + e.getMessage();
    }
  }
}

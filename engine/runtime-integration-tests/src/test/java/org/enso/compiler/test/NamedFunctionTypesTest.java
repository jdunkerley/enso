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

  /**
   * A signature line adds no run-time check, so a non-function is passed through to the call
   * (`function 3`) and fails only there, named or not. This verifies equal behaviour, not that the
   * signature line checks anything.
   */
  @Test
  public void aSignatureLineBehavesAsForAnUnnamedFunctionType() {
    var unnamed = failureOfSignatureApplyingTo("(Any -> Any)", "named_sig_unnamed");
    var named = failureOfSignatureApplyingTo("((item : Any) -> Any)", "named_sig_named");
    assertEquals(unnamed, named);
    assertTrue("It fails: " + named, named.startsWith("exception: "));
  }

  @Test
  public void theTypeOfANamedParameterIsStillResolvedOnASignatureLine() {
    var code =
        """
        from Standard.Base import all

        my_map : ((item : Missing_Type) -> Any) -> Any
        my_map function = function 3

        main = my_map (x-> x+1)
        """;
    var out = compilationFailure(code, "named_sig_missing");
    assertTrue(
        "Reports the missing type: " + out,
        out.contains("The name `Missing_Type` could not be found"));
    assertTrue("Does not report the parameter name: " + out, !out.contains("`item`"));
  }

  /**
   * An ascription anywhere but directly in the parameters of a function type keeps its meaning (the
   * name is looked up as a type name). The outcome is the one of the compiler before named
   * parameters existed: ``The name `x` could not be found``.
   */
  @Test
  public void anAscriptionOutsideTheParametersKeepsItsMeaning() {
    var resultOnASignatureLine =
        compilationFailure(
            """
            from Standard.Base import all

            foo : Integer -> (x : Integer)
            foo a = a

            main = foo 1
            """,
            "named_result_ascription");
    assertTrue(
        resultOnASignatureLine, resultOnASignatureLine.contains("The name `x` could not be found"));

    var resultInAnArgument =
        compilationFailure(
            """
            from Standard.Base import all

            type My
                Value v

                apply self (function : Integer -> (x : Integer)) = function self.v

            main = (My.Value 3).apply x-> x
            """,
            "named_result_ascription_arg");
    assertTrue(resultInAnArgument, resultInAnArgument.contains("The name `x` could not be found"));
  }

  /** A parameter spelled like a type is not a name: the old meaning, an unknown type, is kept. */
  @Test
  public void aParameterNamedLikeATypeIsNotANamedParameter() {
    var onASignatureLine =
        compilationFailure(
            """
            from Standard.Base import all

            foo : (Foo : Any) -> Any
            foo a = a

            main = foo 1
            """,
            "named_upper_sig");
    assertTrue(onASignatureLine, onASignatureLine.contains("The name `Foo` could not be found"));

    var inAnArgument =
        compilationFailure(
            """
            from Standard.Base import all

            type My
                Value v

                apply self (function : (Foo : Any) -> Any) = function self.v

            main = (My.Value 3).apply x-> x
            """,
            "named_upper_arg");
    assertTrue(inAnArgument, inAnArgument.contains("The name `Foo` could not be found"));
  }

  /** {@code (x : Suspended)} suspends the argument exactly as {@code Suspended} does. */
  @Test
  public void aNamedSuspendedParameterIsNotEvaluatedWhenUnused() {
    var code =
        """
        from Standard.Base import all

        ignore_unnamed : Suspended -> Integer
        ignore_unnamed x = 1

        ignore_named : (x : Suspended) -> Integer
        ignore_named x = 1

        ignore_second : Integer -> (x : Suspended) -> Integer
        ignore_second n x = n

        main =
            IO.println (ignore_unnamed (IO.println "evaluated unnamed"))
            IO.println (ignore_named (IO.println "evaluated named"))
            IO.println (ignore_named (Panic.throw "unused"))
            IO.println (ignore_second 2 (IO.println "evaluated second"))
        """;
    ctx.evalModule(code, "named_suspended", "main");
    // The unused arguments are reported as warnings; only the program's output matters.
    var output =
        ctx.getStdOut().replace("\r\n", "\n").lines().filter(l -> !l.contains("warning:")).toList();
    assertEquals(java.util.List.of("1", "1", "1", "2"), output);
  }

  private static String compilationFailure(String code, String moduleName) {
    // The context is shared: without this a second compilation in the same test would also see
    // the first one's diagnostics.
    ctx.resetOut();
    try {
      var res = ctx.evalModule(code, moduleName, "main");
      fail("Expecting a compilation failure, not: " + res);
      return null;
    } catch (PolyglotException e) {
      assertTrue("It is a syntax error: " + e.getMessage(), e.isSyntaxError());
      return ctx.getOut();
    }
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

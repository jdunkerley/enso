package org.enso.compiler.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.TreeSet;
import org.enso.common.MethodNames;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.Type;
import org.enso.compiler.pass.resolve.TypeSignatures;
import org.enso.compiler.pass.resolve.TypeSignatures$;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.PolyglotException;
import org.graalvm.polyglot.Source;
import org.junit.After;
import org.junit.ClassRule;
import org.junit.Test;

/**
 * A parameter of a function type may carry a label: {@code (item : Any) -> Any}. The label is
 * descriptive only; the type resolves as if it were {@code Any -> Any}. See Note [Named Parameters
 * In Function Types].
 */
public class NamedFunctionTypesTest {
  @ClassRule public static final ContextUtils ctx = ContextUtils.createDefault();

  /** The context the tests run in; {@link NamedFunctionTypesStaticAnalysisTest} replaces it. */
  protected ContextUtils ctx() {
    return ctx;
  }

  @After
  public void resetOut() {
    ctx().resetOut();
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
    ctx().evalModule(code, "named_function_types", "main");
    assertEquals("4\n3\n[2, 4]\n", ctx().getStdOut().replace("\r\n", "\n"));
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
    var res = ctx().evalModule(code, "named_fold", "main");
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
    ctx().evalModule(code, "named_constructor", "main");
    assertEquals("6\n11\n", ctx().getStdOut().replace("\r\n", "\n"));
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
    ctx().evalModule(code, "named_union", "main");
    assertEquals("True\nt\n", ctx().getStdOut().replace("\r\n", "\n"));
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
      var res = ctx().evalModule(code, "named_missing", "main");
      fail("Expecting a compilation failure, not: " + res);
    } catch (PolyglotException e) {
      assertTrue("It is a syntax error: " + e.getMessage(), e.isSyntaxError());
      var out = ctx().getOut();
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
   * A labelled result is rejected with its own message. (Before labels existed, the name was looked
   * up as a type: ``The name `x` could not be found``.)
   */
  @Test
  public void aLabelledResultIsRejected() {
    var resultOnASignatureLine =
        compilationFailure(
            """
            from Standard.Base import all

            foo : Integer -> (x : Integer)
            foo a = a

            main = foo 1
            """,
            "named_result_ascription");
    assertTrue(resultOnASignatureLine, resultOnASignatureLine.contains(ONLY_PARAMETERS));
    assertTrue(resultOnASignatureLine, !resultOnASignatureLine.contains("`x`"));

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
    assertTrue(resultInAnArgument, resultInAnArgument.contains(ONLY_PARAMETERS));
  }

  /**
   * A label spelled like a type is rejected with its own message. (Before labels existed: ``The
   * name `Foo` could not be found``.)
   */
  @Test
  public void aLabelSpelledLikeATypeIsRejected() {
    var onASignatureLine =
        compilationFailure(
            """
            from Standard.Base import all

            foo : (Foo : Any) -> Any
            foo a = a

            main = foo 1
            """,
            "named_upper_sig");
    assertTrue(onASignatureLine, onASignatureLine.contains(LOWER_CASE));
    assertTrue(onASignatureLine, !onASignatureLine.contains("`Foo`"));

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
    assertTrue(inAnArgument, inAnArgument.contains(LOWER_CASE));
  }

  /**
   * A label spelled like a type is rejected even when that name resolves. On {@code develop} before
   * labels this compiled: {@code Integer : Text} was looked up as a type and meant nothing. This
   * differs from {@code develop} on purpose: Note [Named Parameters In Function Types].
   */
  @Test
  public void aLabelSpelledLikeAResolvedTypeIsRejected() {
    var res =
        compilationFailure(
            """
            from Standard.Base import all

            f : (Integer : Text) -> Integer
            f x = 1

            main = f "a"
            """,
            "named_upper_resolved");
    assertTrue(res, res.contains(LOWER_CASE));
  }

  /**
   * A labelled result is rejected even when a binding of that name exists. On {@code develop}
   * before labels this compiled: {@code x} was looked up and found the module binding. This differs
   * from {@code develop} on purpose: Note [Named Parameters In Function Types].
   */
  @Test
  public void aLabelledResultIsRejectedEvenWhenItsNameIsBound() {
    var res =
        compilationFailure(
            """
            from Standard.Base import all

            x = 0

            foo : Integer -> (x : Integer)
            foo a = a

            main = foo 1
            """,
            "named_result_bound");
    assertTrue(res, res.contains(ONLY_PARAMETERS));
  }

  /**
   * Whether a label is spelled like a type is the parser's own classification, so an upper-case
   * letter outside the Basic Multilingual Plane (U+1D400, a mathematical bold capital A) counts as
   * upper case.
   */
  @Test
  public void aLabelStartingWithASupplementaryUpperCaseLetterIsRejected() {
    var res =
        compilationFailure(
            """
            from Standard.Base import all

            foo : (𝐀 : Any) -> Any
            foo a = a

            main = foo 1
            """,
            "named_upper_supplementary");
    assertTrue(res, res.contains(LOWER_CASE));
  }

  /** A result spelled like a type is a labelled result like any other. */
  @Test
  public void anUpperCaseLabelledResultIsRejected() {
    var res =
        compilationFailure(
            """
            from Standard.Base import all

            foo : Integer -> (Foo : Integer)
            foo a = a

            main = foo 1
            """,
            "named_upper_result");
    assertTrue(res, res.contains(ONLY_PARAMETERS));
  }

  /**
   * A label inside something else, here `~(x : Integer)`, is rejected as not being a name, rather
   * than as starting with an upper-case letter.
   */
  @Test
  public void aWrappedLabelIsNotReportedAsUpperCase() {
    var res =
        compilationFailure(
            """
            from Standard.Base import all

            foo : ~(x : Integer) -> Integer
            foo a = a

            main = foo 1
            """,
            "named_wrapped");
    assertTrue(res, res.contains(NOT_A_NAME));
    assertTrue(res, !res.contains(LOWER_CASE));
  }

  /**
   * A leading underscore is allowed: {@code _item} is a variable name elsewhere in Enso (a binding,
   * a constructor field), so it is a label here.
   */
  @Test
  public void aLabelMayStartWithAnUnderscore() {
    var code =
        """
        from Standard.Base import all

        apply_to_one : ((_item : Integer) -> Integer) -> Integer
        apply_to_one function = function 1

        main = apply_to_one (x-> x + 41)
        """;
    var res = ctx().evalModule(code, "named_underscore", "main");
    assertEquals(42, res.asInt());
  }

  /**
   * {@code (~action : Any)} is not a label: a suspended parameter is spelled with the {@code
   * Suspended} type, {@code (action : Suspended)}.
   */
  @Test
  public void aSuspendedNameIsNotALabel() {
    var res =
        compilationFailure(
            """
            from Standard.Base import all

            foo : ((~action : Any) -> Any) -> Any
            foo function = function 1

            main = foo (x-> x)
            """,
            "named_tilde");
    assertTrue(res, !res.contains(LOWER_CASE));
    assertTrue(res, !res.contains(ONLY_PARAMETERS));
    assertTrue(res, !res.contains("`action`"));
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
    ctx().evalModule(code, "named_suspended", "main");
    // The unused arguments are reported as warnings; only the program's output matters.
    var output =
        ctx()
            .getStdOut()
            .replace("\r\n", "\n")
            .lines()
            .filter(l -> !l.contains("warning:"))
            .toList();
    assertEquals(java.util.List.of("1", "1", "1", "2"), output);
  }

  @Test
  public void namedParametersInExpressionAscriptions() {
    var code =
        """
        from Standard.Base import all

        main =
            f = (x-> x+1) : (item : Integer) -> Integer
            IO.println (f 2)
            g = (a-> b-> a+b) : ((index : Integer) -> (item : Integer) -> Integer)
            IO.println (g 1 2)
            h = ((x-> x*2) : (item : Integer) -> Integer) 4
            IO.println h
        """;
    ctx().evalModule(code, "named_expression_ascription", "main");
    assertEquals("3\n3\n8\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParametersInExpressionAscriptionsBehaveAsUnnamed() {
    var unnamed = failureOfAscribing("Integer -> Integer", "named_expr_cmp_unnamed");
    var named = failureOfAscribing("(item : Integer) -> Integer", "named_expr_cmp_named");
    assertEquals(unnamed, named);
    assertTrue("It fails: " + named, named.startsWith("exception: "));
  }

  @Test
  public void namedParametersInAUnionOfAnExpressionAscription() {
    var code =
        """
        from Standard.Base import all

        main =
            f = (x-> x+1) : Text | ((item : Integer) -> Integer)
            IO.println (f 2)
        """;
    ctx().evalModule(code, "named_expression_union", "main");
    assertEquals("3\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParametersOnALocalSignatureLine() {
    var code =
        """
        from Standard.Base import all

        main =
            f : (item : Integer) -> Integer
            f x = x + 1
            g : (index : Integer) -> (item : Integer) -> Integer
            g = a-> b-> a+b
            IO.println (f 2)
            IO.println (g 1 2)
        """;
    ctx().evalModule(code, "named_local_signature", "main");
    assertEquals("3\n3\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  /**
   * A lambda cannot ascribe its parameters (`(f : T) -> ...` is a syntax error, named or not), so
   * the position is a local function with ascribed arguments.
   */
  @Test
  public void namedParametersInALocalFunctionWithSeveralArguments() {
    var code =
        """
        from Standard.Base import all

        main =
            k (a : Integer) (function : (index : Integer) -> (item : Integer) -> Integer) = function a 2
            IO.println (k 1 (i-> x-> i+x))
        """;
    ctx().evalModule(code, "named_local_function", "main");
    assertEquals("3\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParametersInAReturnType() {
    var code =
        """
        from Standard.Base import all

        make : Integer -> ((item : Integer) -> Integer)
        make n = x-> x+n

        type My
            Value v

            apply self (maker : Integer -> ((item : Integer) -> Integer)) = (maker 1) self.v

        main =
            IO.println ((make 2) 3)
            IO.println ((My.Value 3).apply make)
            f = (n-> x-> x*n) : Integer -> ((item : Integer) -> Integer)
            IO.println ((f 2) 5)
        """;
    ctx().evalModule(code, "named_return_type", "main");
    assertEquals("5\n4\n10\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParametersNestedInANamedParameter() {
    var code =
        """
        from Standard.Base import all

        type My
            Value v

            apply self (function : (callback : (item : Integer) -> Integer) -> Integer) = function (x-> x+self.v)

        main =
            IO.println ((My.Value 3).apply (cb-> cb 10))
            f = (cb-> cb 1) : (callback : (item : Integer) -> Integer) -> Integer
            IO.println (f (x-> x+1))
        """;
    ctx().evalModule(code, "named_nested", "main");
    assertEquals("13\n2\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParametersInATypeApplicationAndATypeParameter() {
    var code =
        """
        from Standard.Base import all

        type Holder (function : (item : Integer) -> Integer)
            Value x

            run self = self.function self.x

        count : Vector ((item : Integer) -> Integer) -> Integer
        count fs = fs.length

        main =
            IO.println (count [(x-> x), (x-> x+1)])
            v = [(x-> x)] : Vector ((item : Integer) -> Integer)
            IO.println v.length
        """;
    ctx().evalModule(code, "named_type_application", "main");
    assertEquals("2\n1\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  /**
   * A conversion's source must be a type name, so a function type there is rejected whether or not
   * it names its parameters. The named form gives the same error.
   */
  @Test
  public void aFunctionTypeAsAConversionSourceIsRejectedAsWithoutNames() {
    var template =
        """
        from Standard.Base import all

        type My
            Value v

        My.from (that : %s) = My.Value (that 1)

        main = My.from (x-> x+41)
        """;
    var expected = "Arbitrary expressions are not yet supported as source types";
    var unnamed = compilationFailure(template.formatted("Integer -> Integer"), "conv_unnamed");
    var named = compilationFailure(template.formatted("(item : Integer) -> Integer"), "conv_named");
    assertTrue(unnamed, unnamed.contains(expected));
    assertTrue(named, named.contains(expected));
  }

  @Test
  public void namedParametersInAnInlineReturnType() {
    var code =
        """
        from Standard.Base import all

        make (n : Integer) -> ((item : Integer) -> Integer) = x-> x+n

        main =
            IO.println ((make 2) 3)
            local (n : Integer) -> ((item : Integer) -> Integer) = x-> x*n
            IO.println ((local 2) 3)
        """;
    ctx().evalModule(code, "named_inline_return", "main");
    assertEquals("5\n6\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  @Test
  public void namedParametersInABlocksLastAscription() {
    var code =
        """
        from Standard.Base import all

        make n =
            f = x-> x+n
            f : (item : Integer) -> Integer

        main =
            IO.println ((make 2) 3)
        """;
    ctx().evalModule(code, "named_block_last", "main");
    assertEquals("5\n", ctx().getStdOut().replace("\r\n", "\n"));
  }

  private static final String NOT_A_NAME =
      "A labelled parameter of a function type is written `(name : Type)`, with nothing around it";
  private static final String ONLY_PARAMETERS =
      "Only the parameters of a function type can be labelled";
  private static final String LOWER_CASE =
      "A parameter label in a function type must be a variable name, such as `item` or `_item`,"
          + " not a name that starts with an upper-case letter";

  /**
   * A lower-case name ascribed in a function type's parameter position is always a label, even when
   * a binding of that name exists. On {@code develop} before labels, {@code label} here resolved to
   * the module method, so {@code x} was not suspended and {@code ignore (Panic.throw "boom")}
   * threw. This differs from {@code develop} on purpose: Note [Named Parameters In Function Types].
   */
  @Test
  public void aLabelIsALabelEvenWhenABindingOfThatNameExists() {
    var code =
        """
        from Standard.Base import all

        label = 0

        ignore : (label : Suspended) -> Integer
        ignore x = 1

        main = ignore (Panic.throw "boom")
        """;
    var res = ctx().evalModule(code, "named_shadowing_binding", "main");
    assertEquals(1, res.asInt());
  }

  /**
   * A label adds no check: a valid function passes through a labelled and an unlabelled ascription
   * alike, even when applied to a value its parameter type does not admit.
   */
  @Test
  public void aLabelAddsNoCheckOnAValidFunction() {
    var code =
        """
        from Standard.Base import all

        main =
            unnamed = (x-> x) : Integer -> Integer
            named = (x-> x) : (item : Integer) -> Integer
            [unnamed "text", named "text"].to_text
        """;
    var res = ctx().evalModule(code, "named_no_check", "main");
    assertEquals("[text, text]", res.asString());
  }

  /**
   * A labelled function type in every position the language has, compiled with all passes: the
   * program runs, and after the pipeline no labelled parameter is left in the IR as a {@code
   * Type.Ascription} of a name (the labels are data on {@code Type.Function}).
   */
  @Test
  public void labelsInEveryPositionLeaveNoAscriptionBehind() {
    var code =
        """
        from Standard.Base import all

        type Holder (parameter : (item : Integer) -> Integer)
            Value (callback : (item : Integer) -> Integer)

            run self x = self.callback x

            apply self (function : (index : Integer) -> (item : Integer) -> Integer) = function 0 1

            choose self (condition : Text | ((item : Integer) -> Boolean)) = case condition of
                t : Text -> t
                f -> f 2

            nested self (function : (callback : (item : Integer) -> Integer) -> Integer) = function (x-> x+1)

            returning self (maker : Integer -> ((item : Integer) -> Integer)) = (maker 1) 2

        my_fold : Integer -> ((accumulator : Integer) -> (item : Integer) -> Integer) -> Vector Integer -> Integer
        my_fold init function vec = vec.fold init function

        make : Integer -> ((item : Integer) -> Integer)
        make n = x-> x+n

        inline_make (n : Integer) -> ((item : Integer) -> Integer) = x-> x*n

        count : Vector ((item : Integer) -> Integer) -> Integer
        count fs = fs.length

        count_inline (fs : Vector ((item : Integer) -> Integer)) = fs.length

        block_last n =
            f = x-> x+n
            f : (item : Integer) -> Integer

        main =
            h = Holder.Value (x-> x*3)
            local : (item : Integer) -> Integer
            local x = x + 1
            k (a : Integer) (function : (index : Integer) -> (item : Integer) -> Integer) = function a 2
            local_make (n : Integer) -> ((item : Integer) -> Integer) = x-> x-n
            f = (x-> x+1) : (item : Integer) -> Integer
            g = ((x-> x*2) : (item : Integer) -> Integer) 4
            u = (x-> x+1) : Text | ((item : Integer) -> Integer)
            r = (n-> x-> x*n) : Integer -> ((item : Integer) -> Integer)
            v = [(x-> x)] : Vector ((item : Integer) -> Integer)
            nested = (cb-> cb 1) : (callback : (item : Integer) -> Integer) -> Integer
            results = [h.run 2, h.apply (i-> x-> i+x), h.choose (x-> x > 1), h.nested (cb-> cb 10), h.returning make, my_fold 10 (acc-> x-> acc+x) [1, 2], (make 2) 3, (inline_make 2) 3, count [(x-> x)], count_inline [(x-> x)], (block_last 2) 3, local 1, k 1 (i-> x-> i+x), (local_make 5) 2, f 2, g, u 2, (r 2) 5, v.length, nested (x-> x+1)]
            results.to_text
        """;
    var source = Source.newBuilder("enso", code, "Named_Everywhere.enso").buildLiteral();
    var module = ctx().eval(source);
    var assocType = module.invokeMember(MethodNames.Module.GET_ASSOCIATED_TYPE);
    var main = module.invokeMember(MethodNames.Module.GET_METHOD, assocType, "main");
    assertEquals(
        "[6, 1, True, 11, 3, 13, 5, 6, 1, 1, 5, 2, 3, -3, 3, 8, 3, 10, 1, 2]",
        main.execute().asString());

    var runtimeModule = (org.enso.interpreter.runtime.Module) ctx().unwrapValue(module);
    if (runtimeModule.getIr() == null) {
      runtimeModule.compileScope(ctx().ensoContext());
    }
    var leftovers = new ArrayList<String>();
    var labels = new TreeSet<String>();
    walkTypes(runtimeModule.getIr(), leftovers, labels);
    assertEquals("No labelled parameter is an ascription", java.util.List.of(), leftovers);
    assertEquals(
        "The labels are data on the function types",
        new TreeSet<>(java.util.List.of("accumulator", "callback", "index", "item")),
        labels);
  }

  /**
   * Walks {@code ir}, and the signatures kept as {@code TypeSignatures} metadata (signature lines
   * are not children), collecting every function type's labels and every parameter that is still an
   * ascription of a lower-case name.
   */
  private static void walkTypes(
      IR ir, java.util.List<String> leftovers, java.util.Set<String> labels) {
    ir.preorder()
        .foreach(
            node -> {
              var signature = node.passData().get(TypeSignatures$.MODULE$);
              if (signature.isDefined()
                  && signature.get() instanceof TypeSignatures.Signature sig
                  && sig.signature() != node) {
                walkTypes(sig.signature(), leftovers, labels);
              }
              if (node instanceof Type.Function fn) {
                fn.labels().foreach(l -> l.isDefined() ? labels.add(l.get()) : false);
                fn.args()
                    .foreach(
                        arg -> {
                          if (arg instanceof Type.Ascription asc
                              && asc.typed() instanceof Name.Literal name
                              && !name.name().isEmpty()
                              && Character.isLowerCase(name.name().charAt(0))) {
                            leftovers.add(fn.showCode());
                          }
                          return null;
                        });
              }
              return null;
            });
  }

  private String failureOfAscribing(String type, String moduleName) {
    var code =
        """
        from Standard.Base import all

        main =
            f = 42 : %s
            f 1
        """
            .formatted(type);
    return failureMessage(code, moduleName);
  }

  private String compilationFailure(String code, String moduleName) {
    // The context is shared: without this a second compilation in the same test would also see
    // the first one's diagnostics.
    ctx().resetOut();
    try {
      var res = ctx().evalModule(code, moduleName, "main");
      fail("Expecting a compilation failure, not: " + res);
      return null;
    } catch (PolyglotException e) {
      assertTrue("It is a syntax error: " + e.getMessage(), e.isSyntaxError());
      return ctx().getOut();
    }
  }

  private String failureOfApplyingTo(String argument, String moduleName) {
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

  private String failureOfSignatureApplyingTo(String type, String moduleName) {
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

  private String failureMessage(String code, String moduleName) {
    try {
      var res = ctx().evalModule(code, moduleName, "main");
      return "value: " + res;
    } catch (PolyglotException e) {
      return "exception: " + e.getMessage();
    }
  }
}

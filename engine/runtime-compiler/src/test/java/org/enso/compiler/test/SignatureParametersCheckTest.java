package org.enso.compiler.test;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.is;

import java.util.ArrayList;
import java.util.List;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.Warning;
import org.enso.compiler.test.mock.WithCompilerContext;
import org.enso.pkg.QualifiedName;
import org.junit.Rule;
import org.junit.Test;

public class SignatureParametersCheckTest {
  @Rule
  public final WithCompilerContext compilerCtx =
      WithCompilerContext.newBuilder()
          .withModifiedCompilerConfig(cfg -> cfg.isLintingDisabled(false))
          .build();

  private static final String PRELUDE =
      """
      type Text

      g a b = [a, b]
      """;

  private List<String> warnings(String code) {
    var mod = compilerCtx.createModule(QualifiedName.fromString("local.Proj.Main"), PRELUDE + code);
    compilerCtx.getCompiler().run(mod);
    var found = new ArrayList<String>();
    mod.getIr()
        .preorder()
        .foreach(
            ir -> {
              ((IR) ir)
                  .getDiagnostics()
                  .toList()
                  .foreach(
                      d -> {
                        if (d instanceof Warning.SignatureParameters w) found.add(w.text());
                        return null;
                      });
              return null;
            });
    return found;
  }

  private static String surplus(String name, int listed, int taken) {
    return "The signature of `"
        + name
        + "` lists "
        + listed
        + " parameters, but the definition takes "
        + taken
        + ". Remove the surplus, or write the type of a returned function in brackets: `A -> (B ->"
        + " C)`.";
  }

  private static String narrowResult(String name, int listed, int taken) {
    return "The signature of `"
        + name
        + "` says its result is a function of "
        + listed
        + " parameters, but every function it returns takes "
        + taken
        + ".";
  }

  @Test
  public void surplusParameterWarns() {
    var code =
        """
        f : Text -> Text -> Text -> Text
        f a b = g a b
        """;
    assertThat(warnings(code), contains(surplus("f", 3, 2)));
  }

  @Test
  public void matchingSignatureIsAccepted() {
    var code =
        """
        f : Text -> Text -> Text
        f a b = g a b

        constant : Text
        constant = "x"

        higher : (Text -> Text) -> Text
        higher h = h "x"
        """;
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void bracketedResultFunctionIsAccepted() {
    var code =
        """
        f : Text -> (Text -> Text)
        f a = g a

        whole : (Text -> Text)
        whole = g "x"
        """;
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void returnedLambdaIsAccepted() {
    var code =
        """
        direct : Text -> Text -> Text
        direct a = b -> g a b

        branches : Text -> Text -> Text
        branches a = if a == "" then .to_text else (b -> g a b)
        """;
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void returnedFunctionsWithFewerParametersWarn() {
    var code =
        """
        f : Text -> (Text -> Text -> Text)
        f a =
            if a == "" then .to_text else
                b -> g a b
        """;
    assertThat(warnings(code), contains(narrowResult("f", 2, 1)));
  }

  @Test
  public void localSignatureIsChecked() {
    var code =
        """
        f x =
            go : Text -> Text -> Text
            go a = g a x
            go "y"
        """;
    assertThat(warnings(code), contains(surplus("go", 2, 1)));
  }

  @Test
  public void selfIsNotCounted() {
    var code =
        """
        type T
            Value

            m : Text -> Text
            m self a = a

            s : Text -> Text -> Text
            s a = g a a
        """;
    assertThat(warnings(code), contains(surplus("s", 2, 1)));
  }
}

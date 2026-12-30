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

  private static String surplus(String name, int listed, int atMost) {
    return "The signature of `"
        + name
        + "` lists "
        + listed
        + " parameters, but the definition takes at most "
        + atMost
        + ".";
  }

  private void assertQuiet(String code) {
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void aTextCanTakeNoParameter() {
    var code =
        """
        f : Text -> Text -> Text
        f a = "x"
        """;
    assertThat(warnings(code), contains(surplus("f", 2, 1)));
  }

  @Test
  public void aPointFreeNumberCanTakeNoParameter() {
    var code =
        """
        f : Text -> Text
        f = 1
        """;
    assertThat(warnings(code), contains(surplus("f", 1, 0)));
  }

  @Test
  public void branchesThatAreAllValuesCanTakeNoParameter() {
    var code =
        """
        f : Text -> Text -> Text
        f a = if a == "" then [a] else
            y = a
            "y"
        """;
    assertThat(warnings(code), contains(surplus("f", 2, 1)));
  }

  @Test
  public void lambdasThatReturnValuesTakeOnlyTheirOwnParameters() {
    var code =
        """
        f : Text -> (Text -> Text -> Text)
        f a =
            if a == "" then (b -> "x") else (c -> 1)
        """;
    assertThat(warnings(code), contains(surplus("f", 3, 2)));
  }

  @Test
  public void localSignatureIsChecked() {
    var code =
        """
        f x =
            go : Text -> Text -> Text
            go a = "y"
            go x
        """;
    assertThat(warnings(code), contains(surplus("go", 2, 1)));
  }

  @Test
  public void staticMethodIsChecked() {
    var code =
        """
        type T
            Value

            s : Text -> Text -> Text
            s a = "s"
        """;
    assertThat(warnings(code), contains(surplus("s", 2, 1)));
  }

  @Test
  public void matchingSignatureIsAccepted() {
    assertQuiet(
        """
        f : Text -> Text -> Text
        f a b = "x"

        constant : Text
        constant = "x"

        higher : (Text -> Text) -> Text
        higher h = "x"

        chain : Text -> Text -> Text
        chain a = b -> "x"
        """);
  }

  @Test
  public void aSignatureMayListAnExplicitSelf() {
    assertQuiet(
        """
        type T
            Value

            m : T -> Text
            m self = "x"

            n : Text
            n self = "x"
        """);
  }

  @Test
  public void aBodyThatEndsInACallIsNotCertain() {
    assertQuiet(
        """
        f : Text -> Text -> Text -> Text
        f a b = g a b

        h : Text -> (Text -> Text)
        h a = g a
        """);
  }

  @Test
  public void aPointFreeNameIsNotCertain() {
    assertQuiet(
        """
        f : Text -> Text
        f = .to_text

        h : Text -> Text -> Text
        h = g
        """);
  }

  @Test
  public void nestedLambdasAfterStatementsAreAccepted() {
    assertQuiet(
        """
        f : Text -> (Text -> Text -> Text)
        f a =
            x = a
            b ->
                y = g x b
                c -> g y c
        """);
  }

  @Test
  public void aReturnedLambdaEndingInACallIsNotCertain() {
    assertQuiet(
        """
        f : Text -> (Text -> (Text -> Text))
        f a =
            x = a
            b -> g x
        """);
  }

  @Test
  public void aReturnedNameIsNotCertain() {
    assertQuiet(
        """
        make : Text -> (Text -> Text -> Text)
        make flag = if flag == "" then (a -> g a) else g
        """);
  }

  @Test
  public void lambdasInBranchesEndingInCallsAreNotCertain() {
    assertQuiet(
        """
        f : Text -> (Text -> Text -> Text)
        f a = if a == "" then (b -> g a) else (b -> g b)

        h : Text -> Text -> Text -> Text
        h a = case a of
            "" -> b -> g a
            _ -> b -> "x"
        """);
  }

  @Test
  public void oneUncertainBranchKeepsItQuiet() {
    assertQuiet(
        """
        f : Text -> Text -> Text
        f a = if a == "" then "x" else g a
        """);
  }
}

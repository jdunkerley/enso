package org.enso.compiler.test;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;

import java.util.ArrayList;
import java.util.List;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.Warning;
import org.enso.compiler.test.mock.WithCompilerContext;
import org.enso.pkg.QualifiedName;
import org.junit.Rule;
import org.junit.Test;

public class ResolverSignatureCheckTest {
  @Rule
  public final WithCompilerContext compilerCtx =
      WithCompilerContext.newBuilder()
          .withModifiedCompilerConfig(cfg -> cfg.isLintingDisabled(false))
          .build();

  private static final String IMPORTS =
      """
      import Standard.Base.Data.Text.Text
      import Standard.Base.Metadata.Widget
      """;

  private static final String PRELUDE =
      IMPORTS
          + """

          type Locale
              Value

          type Nothing
          """;

  private int compiled = 0;

  private void createLibraries() {
    // Stand-ins for the standard library's types, under their own names.
    compilerCtx.createModule(
        QualifiedName.fromString("Standard.Base.Metadata"),
        """
        type Widget
            Text_Input
            Single_Choice values

            of that = that
        """);
    compilerCtx.createModule(
        QualifiedName.fromString("Standard.Base.Data.Text"),
        """
        type Text
        """);
    compilerCtx.createModule(
        QualifiedName.fromString("local.Proj.Helpers"),
        IMPORTS
            + """

            type Nothing

            w t (right = Nothing) = t

            misspelt t (rihgt = Nothing) = t

            shadowing t (rihgt = Nothing) = (rihgt = Nothing) -> t

            type Helper
                Value

                w t (right = Nothing) -> Widget = t

                misspelt t (rihgt = Nothing) -> Widget = t

                configured flag t -> Widget = t

                member self t (rihgt = Nothing) -> Widget = t

                factory (first = 1) (second = 2) -> Widget = first

                on_line : Widget -> Widget -> Widget
                on_line t (rihgt = Nothing) = t

                adder a b = a
            """);
  }

  private List<String> warnings(String code) {
    return warningsOf("local.Proj.Main" + (compiled + 1), PRELUDE + code);
  }

  private List<String> warningsOf(String module, String code) {
    if (compiled++ == 0) {
      createLibraries();
    }
    var mod = compilerCtx.createModule(QualifiedName.fromString(module), code);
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
                        if (d instanceof Warning.ResolverSignature w) found.add(w.text());
                        return null;
                      });
              return null;
            });
    return found;
  }

  private static String joinOn(String annotation) {
    return """

    type T
        @on %s
        join self right on = 0
    """
        .formatted(annotation);
  }

  @Test
  public void argumentDependencyIsAccepted() {
    var code = "\n_w t (right = Nothing) = t\n" + joinOn("_w");
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void misspeltDependencyWarns() {
    var code = "\n_w t (rihgt = Nothing) = t\n" + joinOn("_w");
    var found = warnings(code);
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`rihgt`"));
    assertThat(found.get(0), containsString("not an argument of `join`"));
  }

  @Test
  public void dependencyMustDefaultToNothing() {
    var code = "\n_w t (right = 5) = t\n" + joinOn("_w");
    assertThat(
        warnings(code),
        contains("The resolver of `on` reads `right`, which must default to `Nothing`."));
  }

  @Test
  public void openConfigurationWarnsWithTheFix() {
    var code = "\n_w t (flag = 1) = t\n" + joinOn("_w");
    var found = warnings(code);
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("Pre-apply configuration in the annotation"));
    assertThat(found.get(0), containsString("(_w flag=…)"));
  }

  @Test
  public void preAppliedConfigurationIsNotChecked() {
    var code = "\n_w t (flag = 1) = t\n" + joinOn("(_w flag=2)");
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void lambdaIsChecked() {
    assertThat(warnings(joinOn("(t-> t)")), is(empty()));
    var found = warnings(joinOn("(t-> other-> t)"));
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`other`"));
  }

  @Test
  public void widgetsAreNotResolvers() {
    assertThat(warnings(joinOn("Widget.Text_Input")), is(empty()));
    assertThat(warnings(joinOn("(Widget.Single_Choice [])")), is(empty()));
    assertThat(warnings(joinOn("(Widget.of Locale)")), is(empty()));
  }

  @Test
  public void helperInAnotherModuleIsChecked() {
    var good = "\nimport local.Proj.Helpers\n" + joinOn("Helpers.w");
    assertThat(warnings(good), is(empty()));
    var bad = "\nimport local.Proj.Helpers\n" + joinOn("Helpers.misspelt");
    var found = warnings(bad);
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`rihgt`"));
  }

  @Test
  public void typeMethodOfAnotherModuleIsChecked() {
    var imports = "\nfrom local.Proj.Helpers import Helper\n";
    assertThat(warnings(imports + joinOn("Helper.w")), is(empty()));
    var found = warnings(imports + joinOn("Helper.misspelt"));
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`Helper.misspelt`"));
    assertThat(found.get(0), containsString("`rihgt`"));
  }

  @Test
  public void typeMethodOfThisModuleIsChecked() {
    var code =
        """

        type H
            Value

            misspelt t (rihgt = Nothing) -> Widget = t

        @right H.misspelt
        f t right = 0

        type T
            @on H.misspelt
            join self right on = 0
        """;
    var found = warnings(code);
    assertThat(found, hasSize(2));
    assertThat(found.get(0), containsString("`rihgt`"));
    assertThat(found.get(1), containsString("`rihgt`"));
  }

  @Test
  public void typeMethodConfigurationIsNotChecked() {
    var imports = "\nfrom local.Proj.Helpers import Helper\n";
    assertThat(warnings(imports + joinOn("(Helper.configured flag=1)")), is(empty()));
    assertThat(warnings(imports + joinOn("(Helper.configured 1)")), is(empty()));
  }

  @Test
  public void instanceMethodsAreNotResolvers() {
    var imports = "\nfrom local.Proj.Helpers import Helper\n";
    assertThat(warnings(imports + joinOn("Helper.member")), is(empty()));
  }

  @Test
  public void methodWithEveryParameterDefaultedIsAValue() {
    var imports = "\nfrom local.Proj.Helpers import Helper\n";
    assertThat(warnings(imports + joinOn("Helper.factory")), is(empty()));
    assertThat(warnings(imports + joinOn("(Helper.factory second=3)")), is(empty()));
    assertThat(warnings(imports + joinOn("(Helper.factory ...)")), hasSize(1));
  }

  @Test
  public void widgetConversionIsNotAResolver() {
    var code =
        """

        Widget.from (that : Locale.type) (rihgt = Nothing) = that
        """
            + joinOn("(Widget.from Locale)");
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void typeMethodThatDoesNotSayItGivesAWidgetIsNotChecked() {
    var imports = "\nfrom local.Proj.Helpers import Helper\n";
    assertThat(warnings(imports + joinOn("Helper.adder")), is(empty()));
  }

  @Test
  public void typeMethodThatSaysSoOnItsSignatureLineIsChecked() {
    var imports = "\nfrom local.Proj.Helpers import Helper\n";
    assertThat(warnings(imports + joinOn("Helper.on_line")), hasSize(1));
  }

  @Test
  public void typeReachedThroughItsModuleIsChecked() {
    var imports = "\nimport local.Proj.Helpers\n";
    assertThat(warnings(imports + joinOn("Helpers.Helper.w")), is(empty()));
    var found = warnings(imports + joinOn("Helpers.Helper.misspelt"));
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`Helper.misspelt`"));
  }

  @Test
  public void widgetReturnTypeIsReadInFrontOfABlockToo() {
    var code =
        """

        type H
            Value

            misspelt t (rihgt = Nothing) -> Widget =
                x = t
                x

        @right H.misspelt
        f t right = 0
        """;
    assertThat(warnings(code), hasSize(1));
  }

  @Test
  public void annotationThatNamesNoParameterIsNotChecked() {
    var code =
        """

        _adder a b = a

        @nope _adder
        @other (a-> b-> a)
        @computed ((f-> f) (t-> t))
        f t right = 0

        type H
            @nope _adder
            Value foo
        """;
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void repeatedParameterNamesAreNotJudged() {
    var here = "\n_w t (rihgt = Nothing) = (rihgt = Nothing) -> t\n" + joinOn("_w");
    assertThat(warnings(here), is(empty()));
    var there = "\nimport local.Proj.Helpers\n" + joinOn("Helpers.shadowing");
    assertThat(warnings(there), is(empty()));
    var lambda = joinOn("(t-> (rihgt = Nothing)-> (rihgt = Nothing)-> t)");
    assertThat(warnings(lambda), is(empty()));
  }

  @Test
  public void moduleMethodIsNotTakenForATypeMemberOfItsName() {
    var code =
        IMPORTS
            + """

            type Shop
                Value rows

                names self prefix suffix = prefix + suffix

                @name names
                pick self name = name

            names t -> Widget = Widget.Text_Input
            """;
    assertThat(warningsOf("local.Proj.Shop", code), is(empty()));
  }

  @Test
  public void moduleMethodBesideATypeMemberOfItsNameIsStillChecked() {
    var code =
        IMPORTS
            + """

            type Shop
                Value rows

                names self = self.rows

                @name names
                pick self name = name

            names t (rihgt = Nothing) -> Widget = t

            type Nothing
            """;
    var found = warningsOf("local.Proj.Shop", code);
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`rihgt`"));
  }

  @Test
  public void searchTypedByItsFullNameIsAccepted() {
    var code = "\n_w t (search : Standard.Base.Data.Text.Text = \"\") = t\n" + joinOn("_w");
    assertThat(warnings(code), is(empty()));
  }

  @Test
  public void searchTypedByAnotherTypeWarns() {
    var code = "\n_w t (search : Locale = \"\") = t\n" + joinOn("_w");
    assertThat(warnings(code), hasSize(1));
  }

  @Test
  public void aProjectsOwnWidgetIsNotTheLibrarys() {
    var code =
        """
        type Nothing

        type Widget

        type H
            Value

            make t (rihgt = Nothing) -> Widget = t

        @right H.make
        f t right = 0
        """;
    assertThat(warningsOf("local.Proj.Own", code), is(empty()));
  }

  @Test
  public void widgetNamedByItsFullNameIsTheLibrarys() {
    var code =
        """

        type H
            Value

            make t (rihgt = Nothing) -> Standard.Base.Metadata.Widget = t

        @right H.make
        f t right = 0
        """;
    assertThat(warnings(code), hasSize(1));
  }

  @Test
  public void computedResolverWarns() {
    var found = warnings(joinOn("((f-> f) (t-> t))"));
    assertThat(
        found,
        contains(
            "Write a resolver as a lambda or a reference to a method, so its parameters can be"
                + " checked."));
  }

  @Test
  public void searchParameter() {
    var ok = "\n_w t (search : Text = \"\") = t\n" + joinOn("_w");
    assertThat(warnings(ok), is(empty()));
    var bad = "\n_w t (search = 1) = t\n" + joinOn("_w");
    var found = warnings(bad);
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("`search`"));
  }

  @Test
  public void moduleMethodAnnotation() {
    var code =
        """

        _w t (right = Nothing) = t

        @right _w
        f t right = 0

        @other _w
        g t other = 0
        """;
    var found = warnings(code);
    assertThat(found, hasSize(1));
    assertThat(found.get(0), containsString("not an argument of `g`"));
  }
}

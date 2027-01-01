package org.enso.interpreter.test.exports;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.allOf;
import static org.hamcrest.Matchers.containsString;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import org.enso.common.RuntimeOptions;
import org.enso.pkg.QualifiedName;
import org.enso.polyglot.PolyglotContext;
import org.enso.test.utils.ContextUtils;
import org.enso.test.utils.ProjectUtils;
import org.enso.test.utils.SourceModule;
import org.graalvm.polyglot.PolyglotException;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/**
 * A name that is exported as two things is an error at the second export, and keeps its first
 * meaning. See Note [Two Exports Of One Name] in {@code ExportsResolution}.
 */
public class ConflictingExportTest {
  @Rule public TemporaryFolder tempFolder = new TemporaryFolder();

  private static final SourceModule A =
      module(
          "A",
          """
          type Z
              V

          type T
              X

          z = "z of A"
          T.ext self = "ext of A.T"
          """);

  private static final SourceModule C =
      module(
          "C",
          """
          type Z
              W

          type U
              Y

          z = "z of C"
          U.ext self = "ext of C.U"
          """);

  private static final SourceModule D = module("D", "type Z\n    Q\n");
  private static final SourceModule VIA = module("Via", "from project.A export Z\n");

  private static final String A_AND_C =
      "The name `Z` is exported as two things: the type `local.Proj.A.Z` and the type"
          + " `local.Proj.C.Z`.";

  @Test
  public void twoExports() throws IOException {
    assertErrors("export project.A.Z\nexport project.C.Z\n", "2:18: error: " + A_AND_C);
  }

  @Test
  public void twoExportsOfListedNames() throws IOException {
    assertErrors(
        "from project.A export z, Z\nfrom project.C export U, Z\n", "2:26: error: " + A_AND_C);
  }

  @Test
  public void bothForms() throws IOException {
    assertErrors("export project.A.Z\nfrom project.C export Z\n", "2:23: error: " + A_AND_C);
  }

  /** The second one is second in the source, however the imports are resolved. */
  @Test
  public void anImportOfTheSecondChangesNothing() throws IOException {
    assertErrors(
        "import project.C.Z\nexport project.A.Z\nexport project.C.Z\n", "3:18: error: " + A_AND_C);
  }

  @Test
  public void underAnotherName() throws IOException {
    assertErrors(
        "export project.A.Z\nexport project.C.U as Z\n",
        "2:23: error: The name `Z` is exported as two things: the type `local.Proj.A.Z` and the"
            + " type `local.Proj.C.U`.");
  }

  @Test
  public void eachFurtherExportIsAnError() throws IOException {
    assertErrors(
        "export project.A.Z\nexport project.C.Z\nexport project.D.Z\n",
        "2:18: error: " + A_AND_C,
        "3:18: error: The name `Z` is exported as two things: the type `local.Proj.A.Z` and the"
            + " type `local.Proj.D.Z`.");
  }

  @Test
  public void aTypeAndAModule() throws IOException {
    assertErrors(
        "export project.A.Z\nexport project.C as Z\n",
        "2:21: error: The name `Z` is exported as two things: the type `local.Proj.A.Z` and the"
            + " module `local.Proj.C`.");
  }

  @Test
  public void anExportOfWhatTheModuleDefines() throws IOException {
    assertErrors(
        "export project.A.Z\n\ntype Z\n    Own\n",
        "1:18: error: The name `Z` is exported as two things: the type `local.Proj.B.Z` and the"
            + " type `local.Proj.A.Z`.");
  }

  /** The export of the submodule is not in the source, so the error is at the type. */
  @Test
  public void aTypeAndASubmodule() throws IOException {
    assertErrors(
        "type Sub\n    Own\n",
        List.of(module("B.Sub", "x = 1\n")),
        "1:6: error: The name `Sub` is exported as two things: the type `local.Proj.B.Sub` and the"
            + " module `local.Proj.B.Sub`.");
  }

  @Test
  public void aSubmoduleAndAnExport() throws IOException {
    assertErrors(
        "export project.C.U as Sub\n",
        List.of(module("B.Sub", "x = 1\n")),
        "1:23: error: The name `Sub` is exported as two things: the module `local.Proj.B.Sub` and"
            + " the type `local.Proj.C.U`.");
  }

  /** The module exports both, as it defines them. */
  @Test
  public void twoDefinitions() throws IOException {
    assertErrors(
        "type T\n    X\n\ntype Z\n    Own\n\nT.Z self = 1\n",
        "7:3: error: The name `Z` is exported as two things: the type `local.Proj.B.Z` and the"
            + " method `local.Proj.B.Z`.");
  }

  /** There was an error for this already. */
  @Test
  public void aMethodOfTheModuleNamedAsItsType() throws IOException {
    var projDir = project("type Z\n    Own\n\nZ x = x\n", "1", List.of());
    try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
      ctx.topScope().compile(true);
      fail("Expected a compilation error");
    } catch (PolyglotException e) {
      assertThat(e.getMessage(), containsString("with the same name as atoms are not supported"));
    }
  }

  @Test
  public void theSameEntityTwice() throws IOException {
    assertResult(
        "export project.A.Z\nfrom project.A export Z\nfrom project.Via export Z\nexport"
            + " project.A.Z\n",
        "Z.V.to_text",
        "V");
  }

  @Test
  public void oneOfThemUnderAnotherName() throws IOException {
    assertResult(
        "export project.A.Z\nexport project.C.Z as Z_Of_C\n", "[Z.V, Z_Of_C.W].to_text", "[V, W]");
  }

  @Test
  public void severalExtensionMethods() throws IOException {
    assertResult(
        "from project.A export T, ext\nfrom project.C export U, ext\n",
        "T.X.ext + \", \" + U.Y.ext",
        "ext of A.T, ext of C.U");
  }

  @Test
  public void severalModuleMethods() throws IOException {
    for (var second : List.of("export project.C.z", "from project.C export z")) {
      var projDir = project("export project.A.z\n" + second + "\n", "1", List.of());
      try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
        ctx.topScope().compile(true);
        assertEquals("", ctx.getOut());
      }
    }
  }

  /** Who imports the name sees the first meaning, when errors do not stop the run (the IDE). */
  @Test
  public void theFirstMeaningIsKept() throws IOException {
    for (var exports :
        List.of(
            "export project.A.Z\nexport project.C.Z\n",
            "from project.A export Z\nfrom project.C export Z\n",
            "import project.C.Z\nexport project.A.Z\nexport project.C.Z\n")) {
      for (var imports : List.of("from project.B import Z\n", "from project.B import all\n")) {
        var projDir = project(exports, imports, "Z.V.to_text", List.of());
        try (var ctx = nonStrict(projDir)) {
          assertEquals("V", runMain(ctx, projDir));
          var errors = ctx.getOut().split("is exported as two things", -1).length - 1;
          assertEquals(ctx.getOut(), 1, errors);
        }
      }
    }
  }

  private static ContextUtils nonStrict(Path projDir) {
    return ContextUtils.newBuilder()
        .withProjectRoot(projDir)
        .withModifiedContext(b -> b.option(RuntimeOptions.STRICT_ERRORS, "false"))
        .build();
  }

  private static String runMain(ContextUtils ctx, Path projDir) {
    var mainFile = projDir.resolve("src").resolve("Main.enso").toFile();
    var main = new PolyglotContext(ctx.context()).evalModule(mainFile);
    return main.getMethod(main.getAssociatedType(), "main").get().execute().asString();
  }

  private void assertResult(String b, String expression, String expected) throws IOException {
    var projDir = project(b, expression, List.of());
    try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
      assertEquals(expected, runMain(ctx, projDir));
      assertEquals("", ctx.getOut());
    }
  }

  private void assertErrors(String b, String... expected) throws IOException {
    assertErrors(b, List.of(), expected);
  }

  private void assertErrors(String b, List<SourceModule> more, String... expected)
      throws IOException {
    var projDir = project(b, "1", more);
    try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
      try {
        ctx.topScope().compile(true);
        fail("Expected a compilation error. But got: " + ctx.getOut());
      } catch (PolyglotException e) {
        assertThat(e.getMessage(), containsString("is exported as two things"));
      }
      for (var error : expected) {
        assertThat(ctx.getOut(), containsString("B.enso:" + error));
      }
      assertThat(
          ctx.getOut(), allOf(containsString("Aborting due to " + expected.length + " errors")));
    }
  }

  private Path project(String b, String expression, List<SourceModule> more) throws IOException {
    return project(b, "from project.B import all\n", expression, more);
  }

  private Path project(String b, String imports, String expression, List<SourceModule> more)
      throws IOException {
    var main =
        module(
            "Main", "from Standard.Base import all\n" + imports + "\nmain = " + expression + "\n");
    var modules = new HashSet<>(Arrays.asList(A, C, D, VIA, module("B", b), main));
    modules.addAll(more);
    var projDir = tempFolder.newFolder().toPath();
    ProjectUtils.createProject("Proj", modules, projDir);
    return projDir;
  }

  private static SourceModule module(String name, String code) {
    return new SourceModule(QualifiedName.fromString(name), code);
  }
}

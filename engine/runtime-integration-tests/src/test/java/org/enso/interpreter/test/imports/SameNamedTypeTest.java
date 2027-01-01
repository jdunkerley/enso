package org.enso.interpreter.test.imports;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Set;
import org.enso.common.RuntimeOptions;
import org.enso.pkg.QualifiedName;
import org.enso.test.utils.ContextUtils;
import org.enso.test.utils.ProjectUtils;
import org.enso.test.utils.SourceModule;
import org.graalvm.polyglot.PolyglotException;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/**
 * A name bound to a type that is named like its module is the type only: what else the module holds
 * is reached through the module (#1179).
 */
public class SameNamedTypeTest {
  @Rule public TemporaryFolder tempFolder = new TemporaryFolder();

  private static final String TYPE = "from project.Mod import Mod";
  private static final String MODULE = "import project.Mod";

  @Test
  public void theTypeKeepsItsOwnMembers() throws IOException {
    assertResult(TYPE, "Mod.static_value + (Mod.Value \"!\" . text)", "static!");
  }

  @Test
  public void aConstructorNamedLikeTheTypeIsStillFound() throws IOException {
    assertResult("from project.Same import Same", "Same.Same \"x\" . text", "x");
  }

  @Test
  public void theModuleReachesEverythingItHolds() throws IOException {
    assertResult(
        MODULE,
        "Mod.Mod.static_value + Mod.Other.static_value + Mod.module_fn + Mod.Sub.in_sub",
        "staticothermodulesub");
  }

  @Test
  public void aQualifiedPathReachesTheModuleHiddenByAnExportedType() throws IOException {
    assertResult(
        """
        import project.Mod.Mod
        export project.Mod.Mod\
        """,
        "local.Proj.Mod.Mod.static_value + local.Proj.Mod.Other.static_value"
            + " + local.Proj.Mod.Sub.in_sub + (local.Proj.Mod.Mod.Value \"!\" . text)"
            + " + local.Proj.Mod.static_value",
        "staticothersub!static");
  }

  @Test
  public void aSiblingTypeThroughTheTypeDoesNotCompile() throws IOException {
    assertCompileError(
        TYPE,
        "Mod.Other.static_value",
        "`Mod` is the type here, and `Other` is not part of it."
            + " Import it with `from local.Proj.Mod import Other`");
  }

  @Test
  public void theTypeThroughItselfDoesNotCompile() throws IOException {
    assertCompileError(
        TYPE, "Mod.Mod.static_value", "`Mod` is already the type here: write `Mod`, not `Mod.Mod`");
  }

  @Test
  public void aSubmoduleThroughTheTypeDoesNotCompile() throws IOException {
    assertCompileError(
        TYPE,
        "Mod.Sub.in_sub",
        "`Mod` is the type here, and `Sub` is not part of it."
            + " Import it with `import local.Proj.Mod.Sub`");
  }

  @Test
  public void aSiblingTypeOfATypeHeldAsAValueIsNotFound() throws IOException {
    assertNotFound(
        TYPE,
        "(held -> held.Other) Mod",
        "`Mod` is the type here, not its module; import `Other` from `local.Proj.Mod`.");
  }

  @Test
  public void aMemberOfTheTypeAskedOfTheModuleNamesTheType() throws IOException {
    assertNotFound(MODULE, "Mod.static_value", "`Mod` is the module here; the type is `Mod.Mod`.");
  }

  private Path project(String imports, String expression) throws IOException {
    var modules =
        Set.of(
            module(
                "Mod",
                """
                type Mod
                    static_value = "static"
                    Value text

                type Other
                    static_value = "other"

                module_fn = "module"
                """),
            module("Mod.Sub", "in_sub = \"sub\"\n"),
            module(
                "Same",
                """
                type Same
                    Same text
                """),
            module(
                "Main",
                """
                from Standard.Base import all
                %s

                main = %s
                """
                    .formatted(imports, expression)));
    var projDir = tempFolder.newFolder().toPath();
    ProjectUtils.createProject("Proj", modules, projDir);
    return projDir;
  }

  private static SourceModule module(String name, String code) {
    return new SourceModule(QualifiedName.fromString(name), code);
  }

  private void assertResult(String imports, String expression, String expected) throws IOException {
    ProjectUtils.testProjectRun(
        project(imports, expression), res -> assertEquals(expected, res.asString()));
  }

  private void assertNotFound(String imports, String expression, String hint) throws IOException {
    var code =
        """
        Panic.catch Any (%s) caught-> caught.payload.to_display_text\
        """
            .formatted(expression);
    ProjectUtils.testProjectRun(
        project(imports, code), res -> assertThat(res.asString(), containsString(hint)));
  }

  private void assertCompileError(String imports, String expression, String message)
      throws IOException {
    var projDir = project(imports, expression);
    try (var ctx =
        ContextUtils.newBuilder()
            .withModifiedContext(
                bldr ->
                    bldr.option(RuntimeOptions.PROJECT_ROOT, projDir.toAbsolutePath().toString())
                        .option(RuntimeOptions.STRICT_ERRORS, "true")
                        .option(RuntimeOptions.DISABLE_IR_CACHES, "true"))
            .build()) {
      try {
        ctx.topScope().compile(true);
        fail("Expected a compile error");
      } catch (PolyglotException e) {
        assertThat(ctx.getOut(), containsString(message));
      }
    }
  }
}

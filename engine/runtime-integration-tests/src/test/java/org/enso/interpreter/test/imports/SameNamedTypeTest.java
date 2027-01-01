package org.enso.interpreter.test.imports;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;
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
 * A name bound to a type that is named like its module is the type only: what else the module holds
 * is reached through the module (#1179).
 */
public class SameNamedTypeTest {
  @Rule public TemporaryFolder tempFolder = new TemporaryFolder();

  private static final String TYPE = "from project.Mod import Mod";
  private static final String MODULE = "import project.Mod";
  private static final String EXPORTED =
      """
      import project.Mod.Mod
      export project.Mod.Mod\
      """;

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
  public void aTypeWithoutConstructorsIsReachedThroughItsModule() throws IOException {
    assertResult(
        """
        import project.Plain
        import Standard.Base.Data.Json as Json_Module\
        """,
        "Plain.Plain.static_value + Plain.Beside.static_value"
            + " + (Json_Module.Json.parse \"[1]\" . to_text)",
        "plainbeside[1]");
  }

  @Test
  public void aQualifiedPathReachesTheModuleHiddenByAnExportedType() throws IOException {
    assertResult(
        EXPORTED,
        "local.Proj.Mod.Mod.static_value + local.Proj.Mod.Other.static_value"
            + " + local.Proj.Mod.Sub.in_sub + (local.Proj.Mod.Mod.Value \"!\" . text)"
            + " + local.Proj.Mod.static_value",
        "staticothersub!static");
  }

  @Test
  public void aQualifiedPathReachesATypeWithoutConstructorsHiddenByItsExport() throws IOException {
    assertResult(
        """
        import project.Plain.Plain
        export project.Plain.Plain\
        """,
        "local.Proj.Plain.Plain.static_value + local.Proj.Plain.Beside.static_value",
        "plainbeside");
  }

  @Test
  public void aHiddenModuleIsReachedThroughItsTypeHeldAsAValue() throws IOException {
    assertResult(EXPORTED, "(held -> held.Other.static_value) local.Proj.Mod", "other");
  }

  @Test
  public void anExtensionMethodOfAThirdModuleNamedLikeASiblingIsCalled() throws IOException {
    assertResult(
        TYPE + "\nimport project.Ext",
        "Mod.Other",
        "ext",
        module("Ext", "from project.Mod import Mod\n\nMod.Other = \"ext\"\n"));
  }

  @Test
  public void anExtensionMethodWrittenOnAnAliasOfTheTypeIsCalled() throws IOException {
    assertResult("import project.Mod.Mod as Bar\n\nBar.Other = \"ext\"", "Bar.Other", "ext");
  }

  @Test
  public void anExtensionMethodOfAThirdModuleWrittenOnAnAliasIsCalled() throws IOException {
    assertResult(
        TYPE + "\nimport project.Ext",
        "Mod.Other",
        "ext",
        module("Ext", "import project.Mod.Mod as Bar\n\nBar.Other = \"ext\"\n"));
  }

  @Test
  public void anExtensionMethodOfAnotherTypeKnownByTheSameNameIsNoMember() throws IOException {
    assertCompileError(
        TYPE + "\nimport project.Ext",
        "Mod.Other",
        "`Mod` is the type here, and `Other` is not part of it.",
        module("Ext", "import project.Plain.Beside as Mod\n\nMod.Other = \"beside\"\n"));
  }

  @Test
  public void aMethodOfAnyImportedFromAThirdModuleIsNoSibling() throws IOException {
    assertResult(
        TYPE + "\nimport project.Ext",
        "Mod.Other",
        "any",
        module("Ext", "from Standard.Base import Any\n\nAny.Other self = \"any\"\n"));
  }

  @Test
  public void aSiblingExportedAsTheNameOfItsModuleHidesNothing() throws IOException {
    assertNotFound(
        """
        import project.Holder
        export project.Mod.Other as Mod\
        """,
        "(held -> held.Other) Holder.mine",
        "import `Other` from `local.Proj.Mod`.",
        module("Holder", "from project.Mod import Mod\n\nmine = Mod\n"));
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
            + " Import the module with `import local.Proj.Mod.Sub`");
  }

  @Test
  public void anAliasOfTheTypeIsNamedAsItWasWritten() throws IOException {
    assertCompileError(
        "import project.Mod.Mod as Bar",
        "Bar.Mod.static_value",
        "`Bar` is already the type here: write `Bar`, not `Bar.Mod`");
  }

  @Test
  public void aSiblingThroughTheTypeReadFromItsModuleDoesNotCompile() throws IOException {
    assertCompileError(
        MODULE,
        "Mod.Mod.Other.static_value",
        "`Mod.Mod` is the type here, and `Other` is not part of it");
    assertCompileError(
        MODULE,
        "Mod.Mod.Mod.static_value",
        "`Mod.Mod` is already the type here: write `Mod.Mod`, not `Mod.Mod.Mod`");
  }

  @Test
  public void aSiblingThroughTheTypeAtTheEndOfAFullNameDoesNotCompile() throws IOException {
    assertCompileError(
        MODULE, "local.Proj.Mod.Mod.Other.static_value", "`Other` is not part of it");
  }

  @Test
  public void aSiblingThroughAnExportUnderAnotherNameDoesNotCompile() throws IOException {
    var renaming = module("Ren", "export project.Mod.Mod as Foo\n");
    assertResult("import project.Ren", "Ren.Foo.static_value", "static", renaming);
    assertCompileError(
        "import project.Ren",
        "Ren.Foo.Other.static_value",
        "`Ren.Foo` is the type here, and `Other` is not part of it",
        renaming);
    assertCompileError(
        "import project.Ren",
        "local.Proj.Ren.Foo.Other.static_value",
        "`Other` is not part of it",
        renaming);
  }

  @Test
  public void aSiblingThroughAnExportFromADeeperModuleDoesNotCompile() throws IOException {
    var exporting = module("Pkg", "export project.Pkg.Sub.Thing.Thing\n");
    var deeper =
        module(
            "Pkg.Sub.Thing",
            """
            type Thing
                sv = "thing"

            type Buddy
                sv = "buddy"
            """);
    assertResult("import project.Pkg", "local.Proj.Pkg.Thing.sv", "thing", exporting, deeper);
    assertCompileError(
        "import project.Pkg",
        "local.Proj.Pkg.Thing.Buddy.sv",
        "`Buddy` is not part of it",
        exporting,
        deeper);
  }

  @Test
  public void aSiblingTypeUsedInsideItsModuleIsWrittenByName() throws IOException {
    assertCompileError(
        "import project.Inside",
        "Inside.ask",
        "`Inside` is the type here, and `Beside_Inside` is not part of it."
            + " Write `Beside_Inside`, which this module defines",
        module(
            "Inside",
            """
            type Inside
                Value x

            type Beside_Inside
                Value x

            ask = Inside.Beside_Inside
            """));
  }

  @Test
  public void aModuleMethodAskedOfTheTypeNamesItsImport() throws IOException {
    assertNotFound(
        TYPE,
        "Mod.module_fn",
        "`module_fn` is a method of the module: import it with"
            + " `from local.Proj.Mod import module_fn`.");
  }

  /** A module that names another by its full name does not depend on it in its compiled form. */
  @Test
  public void aSiblingRemovedAfterACompileIsAnOrdinaryError() throws IOException {
    // Not `Mod`: its export over a submodule warns, and that warning cannot be cached.
    var user = module("User", "read = local.Proj.Plain.Beside.static_value\n");
    var imports = "import project.Plain.Plain\nexport project.Plain.Plain\nimport project.User";
    var projDir = project(imports, "User.read", user);
    var plainSource = projDir.resolve("src").resolve("Plain.enso");
    try (var ctx = cachingContext(projDir)) {
      ctx.topScope().compile(true);
    }
    assertEquals("beside", runCached(projDir));

    var beside = "type Beside\n    static_value = \"beside\"\n";
    var source = Files.readString(plainSource);
    assertThat(source, containsString(beside));
    Files.writeString(plainSource, source.replace(beside, ""));
    try {
      runCached(projDir);
      fail("`Beside` is no longer there");
    } catch (PolyglotException e) {
      assertThat(
          e.getMessage(), containsString("Method `Beside` of type Plain could not be found."));
    }
  }

  private static ContextUtils cachingContext(Path projDir) {
    return ContextUtils.newBuilder()
        .withModifiedContext(
            bldr ->
                bldr.option(RuntimeOptions.PROJECT_ROOT, projDir.toAbsolutePath().toString())
                    .option(RuntimeOptions.DISABLE_IR_CACHES, "false")
                    .option(RuntimeOptions.WAIT_FOR_PENDING_SERIALIZATION_JOBS, "true")
                    .option(RuntimeOptions.STRICT_ERRORS, "true"))
        .build();
  }

  private static String runCached(Path projDir) {
    try (var ctx = cachingContext(projDir)) {
      var main = projDir.resolve("src").resolve("Main.enso").toFile();
      var module = new PolyglotContext(ctx.context()).evalModule(main);
      return module.getMethod(module.getAssociatedType(), "main").get().execute().asString();
    }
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

  private Path project(String imports, String expression, SourceModule... more) throws IOException {
    var modules = new HashSet<SourceModule>(Set.of(more));
    modules.addAll(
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
                "Plain",
                """
                type Plain
                    static_value = "plain"

                type Beside
                    static_value = "beside"
                """),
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
                    .formatted(imports, expression))));
    var projDir = tempFolder.newFolder().toPath();
    ProjectUtils.createProject("Proj", modules, projDir);
    return projDir;
  }

  private static SourceModule module(String name, String code) {
    return new SourceModule(QualifiedName.fromString(name), code);
  }

  private void assertResult(
      String imports, String expression, String expected, SourceModule... more) throws IOException {
    ProjectUtils.testProjectRun(
        project(imports, expression, more), res -> assertEquals(expected, res.asString()));
  }

  private void assertNotFound(String imports, String expression, String hint, SourceModule... more)
      throws IOException {
    var code =
        """
        Panic.catch Any (%s) caught-> caught.payload.to_display_text\
        """
            .formatted(expression);
    ProjectUtils.testProjectRun(
        project(imports, code, more), res -> assertThat(res.asString(), containsString(hint)));
  }

  private void assertCompileError(
      String imports, String expression, String message, SourceModule... more) throws IOException {
    var projDir = project(imports, expression, more);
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

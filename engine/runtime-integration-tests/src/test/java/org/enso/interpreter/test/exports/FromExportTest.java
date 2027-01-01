package org.enso.interpreter.test.exports;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.allOf;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.enso.common.RuntimeOptions;
import org.enso.compiler.suggestions.ExportsBuilder;
import org.enso.pkg.QualifiedName;
import org.enso.polyglot.ExportedSymbol;
import org.enso.polyglot.PolyglotContext;
import org.enso.test.utils.ContextUtils;
import org.enso.test.utils.ModuleUtils;
import org.enso.test.utils.ProjectUtils;
import org.enso.test.utils.SourceModule;
import org.graalvm.polyglot.PolyglotException;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import scala.jdk.javaapi.CollectionConverters;

/**
 * {@code from project.X export Z} exports what {@code X} exports as {@code Z}. It exported the
 * module {@code X} under the name {@code Z} (#1275).
 */
public class FromExportTest {
  @Rule public TemporaryFolder tempFolder = new TemporaryFolder();

  private static final SourceModule A =
      module(
          "A",
          """
          type Z
              V
              W x

          type Other
              O x

          type A
              In_A

          z = 42

          Z.ext self = "ext of Z"
          Other.ext self = "ext of " + self.x
          Z.only self = "only"
          """);

  /** Exports of another module, and one under another name. */
  private static final SourceModule X =
      module(
          "X",
          """
          export project.A.Z
          export project.A.z as renamed
          from project.A export z
          """);

  private static final SourceModule SUB = module("A.Sub", "in_sub = \"sub\"\n");

  @Test
  public void aType() throws IOException {
    assertResult("from project.A export Z", "from project.B import Z", "Z.V.to_text", "V");
  }

  @Test
  public void aMethod() throws IOException {
    assertResult("from project.A export z", "from project.B import z", "z.to_text", "42");
  }

  @Test
  public void severalNames() throws IOException {
    assertResult(
        "from project.A export Z, z, Other",
        "from project.B import all",
        "[Z.W 1, z, Other.O 2].to_text",
        "[(W 1), 42, (O 2)]");
  }

  @Test
  public void throughTheModule() throws IOException {
    assertResult(
        "from project.A export Z, z", "import project.B", "[B.Z.V, B.z].to_text", "[V, 42]");
  }

  @Test
  public void aConstructor() throws IOException {
    assertResult("from project.A.Z export V", "from project.B import V", "V.to_text", "V");
  }

  @Test
  public void extensionMethodsOfSeveralTypes() throws IOException {
    assertResult(
        "from project.A export Z, Other, ext",
        "from project.B import all",
        "Z.V.ext + \", \" + (Other.O \"O\").ext",
        "ext of Z, ext of O");
  }

  @Test
  public void aSubmodule() throws IOException {
    assertResult("from project.A export Sub", "from project.B import Sub", "Sub.in_sub", "sub");
  }

  @Test
  public void aModuleOfADirectory() throws IOException {
    var leaf = module("Dir.Leaf", "in_leaf = \"leaf\"\n");
    assertResult(
        "from project.Dir export Leaf", "from project.B import Leaf", "Leaf.in_leaf", "leaf", leaf);
  }

  /** The type, not the module (#1179). */
  @Test
  public void aTypeNamedLikeItsModule() throws IOException {
    assertResult("from project.A export A", "from project.B import A", "A.In_A.to_text", "In_A");
    // also in the module that exports it
    for (var imports : List.of("from project.A import A\n", "import project.A.A\n")) {
      assertResult(
          imports + "from project.A export A, Z\nown = A.In_A",
          "from project.B import A\nimport project.B",
          "[A.In_A, B.A.In_A, B.own, A, B.A].to_text",
          "[In_A, In_A, In_A, A, A]");
    }
  }

  @Test
  public void whatTheModuleExportsFromElsewhere() throws IOException {
    assertResult(
        "from project.X export Z, renamed, z",
        "from project.B import all",
        "[Z.V, renamed, z].to_text",
        "[V, 42, 42]");
  }

  @Test
  public void besideAnImportFromTheSameModule() throws IOException {
    assertResult(
        """
        import project.A
        from project.A import Z
        from project.A export Z, z
        own = Z.V\
        """,
        "from project.B import all",
        "[Z.V, z, own].to_text",
        "[V, 42, V]");
  }

  @Test
  public void fromTheMainModuleOfTheLibrary() throws IOException {
    assertResult(
        "from Standard.Base export Vector, Nothing",
        "from project.B import Vector, Nothing",
        "(Vector.new 2 (_ -> Nothing)).to_text",
        "[Nothing, Nothing]");
  }

  /** The bindings and the suggestions are those of an {@code export} for each name. */
  @Test
  public void isTheSameAsAnExportOfEachName() throws IOException {
    for (var names :
        List.of(
            List.of("Z"),
            List.of("z"),
            List.of("A"),
            List.of("Sub"),
            List.of("ext"),
            List.of("Z", "Other", "z", "ext", "only", "Sub"))) {
      var from = exportsOfB("from project.A export " + String.join(", ", names));
      var each =
          exportsOfB(
              names.stream().map(n -> "export project.A." + n).collect(Collectors.joining("\n")));
      assertEquals(each, from);
      assertEquals(Set.copyOf(names), from.bindings().keySet());
    }
  }

  @Test
  public void aMissingNameIsAnErrorAtTheName() throws IOException {
    assertCompileError(
        "from project.A export Z, Missing, z",
        allOf(
            containsString("B.enso:1:26: error:"),
            containsString("Aborting due to 1 errors"),
            containsString("The symbol Missing"),
            containsString("does not exist in local.Proj.A."),
            not(containsString("The symbol Z")),
            not(containsString("The symbol z"))));
  }

  @Test
  public void aMissingNameOfASubmoduleIsAnError() throws IOException {
    assertCompileError(
        "from project.A.Sub export in_sub, Missing",
        allOf(
            containsString("B.enso:1:35: error:"),
            containsString("Aborting due to 1 errors"),
            containsString("does not exist in local.Proj.A.Sub.")));
  }

  @Test
  public void aMissingConstructorIsAnError() throws IOException {
    assertCompileError(
        "from project.A.Z export V, Missing",
        allOf(containsString("B.enso:1:28: error:"), containsString("Aborting due to 1 errors")));
  }

  @Test
  public void aPrivateModuleIsAnError() throws IOException {
    var leaf = module("Dir.Leaf", "private\n\nin_leaf = 1\n");
    var open = module("Dir.Open", "in_open = 1\n");
    for (var exports : List.of("from project.Dir export Open, Leaf", "export project.Dir.Leaf")) {
      assertCompileError(
          exports,
          allOf(
              containsString("Cannot export private module 'local.Proj.Dir.Leaf'"),
              containsString(exports.startsWith("from") ? "B.enso:1:31: error:" : "B.enso:1:"),
              containsString("Aborting due to 1 errors")),
          leaf,
          open);
    }
  }

  /**
   * {@code X} only re-exports these. Such a path is no way to name them, and used to export nothing
   * without a word.
   */
  @Test
  public void aPathThroughAModuleThatOnlyReexports() throws IOException {
    for (var exports :
        List.of("from project.X.Z export V", "export project.X.Z", "export project.X.renamed")) {
      var name = exports.contains("renamed") ? "renamed" : "Z";
      var column = exports.indexOf(name) + 1;
      assertCompileError(
          "import project.X\n" + exports,
          allOf(
              containsString("B.enso:2:" + column + ": error: Cannot export `" + name + "` from"),
              containsString("where it is defined: `local.Proj.A." + name.replace("renamed", "z")),
              containsString("Aborting due to 1 errors")));
    }
  }

  /** As for `export project.A.A`: the type hides the module with its submodules. */
  @Test
  public void aTypeThatHidesItsModuleIsAWarning() throws IOException {
    for (var exports : List.of("export project.A.A", "from project.A export z, A")) {
      var projDir = tempFolder.newFolder().toPath();
      var main = module("Main", exports + "\n");
      ProjectUtils.createProject("Proj", Set.of(A, SUB, main), projDir);
      try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
        ctx.topScope().compile(true);
        assertThat(
            ctx.getOut(),
            containsString("Main.enso:1:1: warning: The exported type `A` in `local.Proj.A`"));
      }
    }
  }

  /** In the module itself the name needs an import, as with {@code export project.A.A}. */
  @Test
  public void anExportIsNoImport() throws IOException {
    for (var exports : List.of("export project.A.A", "from project.A export A")) {
      assertCompileError(
          exports + "\nown = A.In_A",
          containsString("B.enso:2:7: error: The name `A` could not be found."));
    }
  }

  /** What a module imports only is no export of it. */
  @Test
  public void anImportOfTheModuleIsAMissingName() throws IOException {
    var c = module("C", "from project.A import Z\nc = Z.V\n");
    assertCompileError(
        "from project.C export Z", containsString("does not exist in local.Proj.C."), c);
  }

  @Test
  public void aCycleIsAnError() throws IOException {
    var c = module("C", "from project.B export own\nc = 1\n");
    assertCompileError(
        "from project.C export c\nown = 2", containsString("Export statements form a cycle"), c);
  }

  @Test
  public void twoModulesCanExportFromAndImportEachOther() throws IOException {
    var c = module("C", "import project.B\nc = B.own\n");
    assertResult(
        "from project.C export c\nown = \"own\"", "from project.B import c", "c", "own", c);
  }

  private record Exports(Map<String, ?> bindings, Set<ExportedSymbol> suggestions) {}

  private Exports exportsOfB(String exports) throws IOException {
    var projDir = project(exports, "import project.B", "1");
    try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
      ctx.topScope().compile(true);
      var bindings =
          ModuleUtils.getExportedSymbolsFromModule(ctx, "local.Proj.B").entrySet().stream()
              .collect(
                  Collectors.toMap(
                      Map.Entry::getKey,
                      e ->
                          e.getValue().stream()
                              .map(r -> r.getClass().getSimpleName() + " " + r.toAbstract())
                              .collect(Collectors.toSet())));
      var b = ModuleUtils.getLoadedModule(ctx, "local.Proj.B");
      var suggestions = new ExportsBuilder().build(b.getName(), b.getIr()).symbols();
      return new Exports(bindings, CollectionConverters.asJava(suggestions));
    }
  }

  private void assertResult(
      String exports, String imports, String expression, String expected, SourceModule... more)
      throws IOException {
    var projDir = project(exports, imports, expression, more);
    var out = new java.io.ByteArrayOutputStream();
    try (var ctx =
        ContextUtils.newBuilder()
            .withProjectRoot(projDir)
            .withModifiedContext(
                b -> b.option(RuntimeOptions.STRICT_ERRORS, "true").out(out).err(out))
            .build()) {
      var main = new PolyglotContext(ctx.context()).evalModule(mainFile(projDir).toFile());
      var result = main.getMethod(main.getAssociatedType(), "main").get().execute();
      assertEquals(expected, result.asString());
    } catch (PolyglotException e) {
      throw new AssertionError(exports + ": " + e.getMessage() + "\n" + out, e);
    }
  }

  private void assertCompileError(
      String exports, org.hamcrest.Matcher<String> expected, SourceModule... more)
      throws IOException {
    var projDir = project(exports, "import project.B", "1", more);
    try (var ctx = ContextUtils.newBuilder().withProjectRoot(projDir).build()) {
      try {
        ctx.topScope().compile(true);
        fail("Expected a compilation error. But got: " + ctx.getOut());
      } catch (PolyglotException e) {
        assertThat(ctx.getOut(), expected);
      }
    }
  }

  private static Path mainFile(Path projDir) {
    return projDir.resolve("src").resolve("Main.enso");
  }

  private Path project(String exports, String imports, String expression, SourceModule... more)
      throws IOException {
    var modules = new HashSet<>(Arrays.asList(more));
    modules.addAll(List.of(A, X, SUB, module("B", exports + "\n")));
    modules.add(
        module(
            "Main",
            "from Standard.Base import all hiding Vector, Nothing\n"
                + imports
                + "\n\nmain = "
                + expression
                + "\n"));
    var projDir = tempFolder.newFolder().toPath();
    ProjectUtils.createProject("Proj", modules, projDir);
    return projDir;
  }

  private static SourceModule module(String name, String code) {
    return new SourceModule(QualifiedName.fromString(name), code);
  }
}

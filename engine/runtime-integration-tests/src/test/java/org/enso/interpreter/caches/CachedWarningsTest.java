package org.enso.interpreter.caches;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.enso.common.CompilationStage;
import org.enso.common.RuntimeOptions;
import org.enso.compiler.core.ir.Diagnostic;
import org.enso.compiler.core.ir.Module;
import org.enso.compiler.core.ir.Warning;
import org.enso.compiler.core.ir.expression.warnings.Shadowed;
import org.enso.compiler.core.ir.expression.warnings.Unreachable;
import org.enso.compiler.pass.analyse.GatherDiagnostics;
import org.enso.compiler.pass.analyse.GatherDiagnostics$;
import org.enso.pkg.QualifiedName;
import org.enso.polyglot.PolyglotContext;
import org.enso.test.utils.ContextUtils;
import org.enso.test.utils.ProjectUtils;
import org.enso.test.utils.SourceModule;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import scala.jdk.javaapi.CollectionConverters;

/**
 * A module with warnings can be written to its IR cache, and has them when it is read back (#1264).
 * See Note [Warnings In The IR Caches] in {@code Warning}.
 */
public class CachedWarningsTest {
  @Rule public final TemporaryFolder tmp = new TemporaryFolder();

  @Test
  public void exportedTypeOfAModuleWithSubmodules() throws IOException {
    assertCachedWith(
        Shadowed.TypeInModuleNameConflicts.class,
        Map.of(
            "Main",
            "import project.Mod.Sub\nexport project.Mod.Mod\n\nmain = 42\n",
            "Mod",
            "type Mod\n    Value\n",
            "Mod.Sub",
            "foo = 1\n"));
  }

  @Test
  public void shadowedFunctionParameter() throws IOException {
    assertCachedWith(
        Shadowed.FunctionParam.class, Map.of("Main", "f = x -> x -> x -> x\n\nmain = f 1 2 3\n"));
  }

  @Test
  public void shadowedPatternField() throws IOException {
    assertCachedWith(
        Shadowed.PatternBinding.class,
        Map.of(
            "Main",
            """
            type T
                V a b c

            main = case T.V 1 2 3 of
                T.V x x x -> x
            """));
  }

  @Test
  public void unreachableBranch() throws IOException {
    assertCachedWith(
        Unreachable.Branches.class, Map.of("Main", "main = case 1 of\n    x -> x\n    _ -> 2\n"));
  }

  @Test
  public void wrongTailCall() throws IOException {
    assertCachedWith(
        Warning.WrongTco.class,
        Map.of("Main", "f x = x\n\nmain =\n    y = @Tail_Call f 1\n    y + 1\n"));
  }

  /** The warning is attached to a function, which writes its diagnostics. */
  @Test
  public void selfParameterThatIsNotTheFirst() throws IOException {
    assertCachedWith(
        Warning.WrongSelfParameterPos.class, Map.of("Main", "foo a self = a\n\nmain = 42\n"));
  }

  @Test
  public void syntaxWarning() throws IOException {
    assertCachedWith(
        Warning.Syntax.class, Map.of("Main", "f x = x\n\nmain =\n    y = 1\n    f y+1 * y\n"));
  }

  /** Writes and reads the {@code Main} of the project, which must have such a warning. */
  private void assertCachedWith(Class<? extends Warning> expected, Map<String, String> modules)
      throws IOException {
    var root = tmp.newFolder("Warned").toPath();
    var sources =
        modules.entrySet().stream()
            .map(e -> new SourceModule(QualifiedName.fromString(e.getKey()), e.getValue()))
            .collect(Collectors.toSet());
    ProjectUtils.createProject("Warned", sources, root);
    try (var ctx =
        ContextUtils.newBuilder()
            .withModifiedContext(b -> b.option(RuntimeOptions.DISABLE_IR_CACHES, "true"))
            .withProjectRoot(root)
            .build()) {
      new PolyglotContext(ctx.context()).getTopScope().compile(true);
      var ensoCtx = ctx.ensoContext();
      var module = ensoCtx.findModule("local.Warned.Main").get();
      var cache = module.getCache().asSpi(ModuleCache.class);
      var ir = module.getIr();
      var before = warnings(ir);
      assertTrue(
          "Main has the warning: " + before,
          before.stream().anyMatch(w -> w.startsWith(expected.getName())));

      var bytes =
          cache.serialize(
              ensoCtx,
              new ModuleCache.CachedModule(ir, CompilationStage.AFTER_CODEGEN, module.getSource()),
              new HashSet<>());
      var meta =
          new ModuleCache.Metadata(
              "hash", "code", CompilationStage.AFTER_CODEGEN.toString(), LibraryDependencies.NONE);
      var read = cache.deserialize(ensoCtx, ByteBuffer.wrap(bytes), meta, null).moduleIR();
      assertEquals(before, warnings(read));
    }
  }

  private static List<String> warnings(Module ir) {
    var meta =
        (GatherDiagnostics.DiagnosticsMeta) ir.passData().get(GatherDiagnostics$.MODULE$).get();
    return CollectionConverters.asJava(meta.diagnostics()).stream()
        .map(CachedWarningsTest::describe)
        .toList();
  }

  private static String describe(Diagnostic d) {
    return d.getClass().getName()
        + " "
        + d.identifiedLocation()
        + " "
        + d.message(Object::toString);
  }
}

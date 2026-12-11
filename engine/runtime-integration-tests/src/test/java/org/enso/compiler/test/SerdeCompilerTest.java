package org.enso.compiler.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.logging.Formatter;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.SimpleFormatter;
import org.enso.common.LanguageInfo;
import org.enso.common.MethodNames;
import org.enso.common.RuntimeOptions;
import org.enso.compiler.Compiler;
import org.enso.compiler.core.ir.Module;
import org.enso.compiler.suggestions.SuggestionBuilder$;
import org.enso.interpreter.runtime.EnsoContext;
import org.enso.pkg.PackageManager;
import org.enso.polyglot.Suggestion;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.io.IOAccess;
import org.junit.Test;

public class SerdeCompilerTest {
  private final MockHandler mockHandler = new MockHandler();

  @Test
  public void testFibTest() throws Exception {
    var testName = "Fib_Test";
    final String forbiddenMessage = null; // "Parsing module [local.Fib_Test.Arith].";
    parseSerializedModule(testName, forbiddenMessage);
  }

  /**
   * A block whose last line is an ascription keeps its {@code Type.Ascription} to codegen: the body
   * of {@code x-> (x:T)} on its own line, or a method ending in {@code b:T}. Such a library could
   * not be written to the IR cache (#495).
   */
  @Test
  public void testAscriptionAsLastLineOfBlock() throws Exception {
    parseSerializedModule("Ascription_Test", null);
  }

  /**
   * A conversion from a type object, {@code Target.from (that : Source.type)}, keeps its eigentype
   * flag through the IR cache. Lose it and both conversions of the project register from {@code
   * Source}, so the reloaded module fails. See Note [Eigentype References].
   */
  @Test
  public void testEigentypeConversionSurvivesCache() throws Exception {
    parseSerializedModule("Eigentype_Test", null);
  }

  /**
   * The labels of a function type's parameters are a field of {@code Type.Function}: they must
   * survive the IR cache, so that the suggestions built from a module loaded from it still show
   * them. Note [Named Parameters In Function Types].
   */
  @Test
  public void testFunctionTypeLabelsSurviveCache() throws Exception {
    parseSerializedModule(
        "Named_Function_Types_Test",
        null,
        (ensoContext, compiler) -> {
          var callbacks =
              ensoContext
                  .findModule("local.Named_Function_Types_Test.Callbacks")
                  .orElseThrow(() -> new AssertionError("No Callbacks module"));
          assertTrue("Callbacks was loaded from the IR cache", callbacks.wasLoadedFromCache());
          var module = callbacks.asCompilerModule();
          var types = org.enso.interpreter.runtime.Module.findTypeHierarchy(compiler.context());
          var suggestions =
              SuggestionBuilder$.MODULE$
                  .apply(module, types, compiler)
                  .build(module.getName(), module.getIr())
                  .toVector();
          assertEquals(
              "(item : Standard.Base.Data.Numbers.Integer) -> Standard.Base.Data.Numbers.Integer",
              functionArgumentType(suggestions, "apply_all"));
          assertEquals(
              "(accumulator : Standard.Base.Data.Numbers.Integer) -> (item :"
                  + " Standard.Base.Data.Numbers.Integer) -> Standard.Base.Data.Numbers.Integer",
              functionArgumentType(suggestions, "fold_all"));
        });
  }

  /** The type of the argument {@code function} of the method {@code methodName}. */
  private static String functionArgumentType(
      scala.collection.immutable.Vector<Suggestion> suggestions, String methodName) {
    var method =
        suggestions
            .find(s -> s instanceof Suggestion.DefinedMethod m && m.name().equals(methodName))
            .getOrElse(
                () -> {
                  throw new AssertionError("No method " + methodName + " in " + suggestions);
                });
    var function =
        (Suggestion.Argument)
            ((Suggestion.DefinedMethod) method)
                .arguments()
                .find(a -> a.name().equals("function"))
                .getOrElse(
                    () -> {
                      throw new AssertionError("No argument `function` of " + method);
                    });
    return function.reprType();
  }

  private void parseSerializedModule(String projectName, String forbiddenMessage)
      throws InterruptedException, ExecutionException, IOException, TimeoutException {
    parseSerializedModule(projectName, forbiddenMessage, (ensoContext, compiler) -> {});
  }

  private void parseSerializedModule(
      String projectName,
      String forbiddenMessage,
      java.util.function.BiConsumer<EnsoContext, Compiler> afterReload)
      throws InterruptedException, ExecutionException, IOException, TimeoutException {
    Module old;
    var pkgPath = new File(getClass().getClassLoader().getResource(projectName).getPath());
    var pkg = PackageManager.Default().fromDirectory(pkgPath).get();
    try (org.graalvm.polyglot.Context ctx = ensoContextForPackage(projectName, pkgPath, true)) {
      var ensoContext =
          (EnsoContext)
              ctx.getBindings(LanguageInfo.ID)
                  .invokeMember(MethodNames.TopScope.LEAK_CONTEXT)
                  .asHostObject();
      var module = ensoContext.getModuleForFile(pkg.mainFile()).get().asCompilerModule();
      var compiler = ensoContext.getCompiler();

      ctx.enter();
      var result = compiler.run(module);
      var nonStandard =
          result
              .compiledModules()
              .filter((m) -> !m.getPackage().libraryName().namespace().equals("Standard"));
      assertEquals("Two non-standard library modules are compiled", nonStandard.size(), 2);
      assertEquals(result.compiledModules().exists(m -> m == module), true);
      var futures = new ArrayList<Future<?>>();
      result
          .compiledModules()
          .filter((m) -> !m.isSynthetic())
          .foreach(
              (m) -> {
                var future = compiler.context().serializeModule(compiler, m, true);
                futures.add(future);
                return null;
              });
      futures.add(compiler.compile(false, true, scala.Option.empty()));
      for (var f : futures) {
        var persisted = f.get(10, TimeUnit.SECONDS);
        assertEquals(projectName + " library has been fully persisted", true, persisted);
      }
      old = module.getIr().duplicate(true, true, true, false);
      ctx.leave();
    }

    Module now;
    mockHandler.failOnMessage(forbiddenMessage);

    try (org.graalvm.polyglot.Context ctx = ensoContextForPackage(projectName, pkgPath, false)) {
      var ensoContext =
          (EnsoContext)
              ctx.getBindings(LanguageInfo.ID)
                  .invokeMember(MethodNames.TopScope.LEAK_CONTEXT)
                  .asHostObject();
      var module = ensoContext.getModuleForFile(pkg.mainFile()).get().asCompilerModule();
      var compiler = ensoContext.getCompiler();

      ctx.enter();
      var result = compiler.run(module);
      mockHandler.assertNoFailureMessage();
      assertEquals(result.compiledModules().exists(m -> m == module), true);

      var methods =
          org.enso.interpreter.runtime.Module.fromCompilerModule(module).getScope().getAllMethods();
      var main =
          methods.stream()
              .filter(m -> "Main.main".equals(m.getName()))
              .findFirst()
              .orElseThrow(() -> new AssertionError("No Main.main in " + methods));
      var mainValue = ctx.asValue(main);
      assertEquals(42, mainValue.execute().asInt());
      afterReload.accept(ensoContext, compiler);

      now = module.getIr().duplicate(true, true, true, false);

      ctx.leave();
    }
    CompilerTests.assertIR("Serialized and deserialized IR for " + projectName, old, now);
  }

  private Context ensoContextForPackage(String name, File pkgFile, boolean disableIrCaching)
      throws IOException {
    Context ctx =
        Context.newBuilder()
            .allowExperimentalOptions(true)
            .allowIO(IOAccess.ALL)
            .option(RuntimeOptions.PROJECT_ROOT, pkgFile.getAbsolutePath())
            .option(RuntimeOptions.DISABLE_IR_CACHES, "" + disableIrCaching)
            .option(
                RuntimeOptions.LANGUAGE_HOME_OVERRIDE,
                Paths.get("../../distribution/component").toFile().getAbsolutePath())
            .option(RuntimeOptions.LOG_LEVEL, Level.WARNING.getName())
            .option(RuntimeOptions.CHECK_CWD, "false")
            .logHandler(mockHandler)
            .option("log.enso.org.enso.compiler.Compiler.level", "FINE")
            .allowAllAccess(true)
            .build();
    assertNotNull("Enso language is supported", ctx.getEngine().getLanguages().get("enso"));
    return ctx;
  }

  private static class MockHandler extends Handler {
    private final Formatter fmt = new SimpleFormatter();
    private final List<LogRecord> records = new ArrayList<>();
    private String failMsg;
    private Error failure;

    public MockHandler() {}

    public void failOnMessage(String msg) {
      this.failMsg = msg;
    }

    @Override
    public void publish(LogRecord lr) {
      records.add(lr);
      var msg = fmt.formatMessage(lr);
      if (failMsg != null && failMsg.equals(msg)) {
        failure = new AssertionError(this.toString() + "\nGot forbidden message: " + msg);
      }
    }

    @Override
    public void flush() {}

    @Override
    public void close() throws SecurityException {}

    @Override
    public String toString() {
      var sb = new StringBuilder();
      for (var r : records) {
        sb.append("\n").append(fmt.formatMessage(r));
      }
      return sb.toString();
    }

    private void assertNoFailureMessage() {
      if (failure != null) {
        failure.printStackTrace();
        throw failure;
      }
    }
  }
}

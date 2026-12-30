package org.enso.interpreter.runtime;

import static org.enso.scala.wrapper.ScalaConversions.cons;
import static org.enso.scala.wrapper.ScalaConversions.nil;

import com.oracle.truffle.api.TruffleFile;
import com.oracle.truffle.api.TruffleLogger;
import com.oracle.truffle.api.source.Source;
import java.io.IOException;
import java.io.PrintStream;
import java.lang.ref.Reference;
import java.lang.ref.WeakReference;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.StandardCopyOption;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.WeakHashMap;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.enso.common.CompilationStage;
import org.enso.common.LanguageInfo;
import org.enso.compiler.Compiler;
import org.enso.compiler.Passes;
import org.enso.compiler.context.CompilerContext;
import org.enso.compiler.context.FreshNameSupply;
import org.enso.compiler.core.CompilerError;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.Diagnostic;
import org.enso.compiler.core.ir.IdentifiedLocation;
import org.enso.compiler.data.BindingsMap;
import org.enso.compiler.data.CompilerConfig;
import org.enso.compiler.data.IdMap;
import org.enso.compiler.pass.analyse.BindingAnalysis$;
import org.enso.compiler.suggestions.ExportsBuilder;
import org.enso.compiler.suggestions.ExportsMap;
import org.enso.compiler.suggestions.SuggestionBuilder;
import org.enso.editions.LibraryName;
import org.enso.interpreter.CompilationAbortedException;
import org.enso.interpreter.caches.Cache;
import org.enso.interpreter.caches.ImportExportCache;
import org.enso.interpreter.caches.ImportExportCache.MapToBindings;
import org.enso.interpreter.caches.ModuleCache;
import org.enso.interpreter.caches.SuggestionsCache;
import org.enso.interpreter.node.expression.builtin.Builtin;
import org.enso.interpreter.runtime.builtin.Builtins;
import org.enso.interpreter.runtime.data.Type;
import org.enso.interpreter.runtime.data.atom.AtomConstructor;
import org.enso.interpreter.runtime.type.Types;
import org.enso.interpreter.runtime.util.CachingSupplier;
import org.enso.interpreter.runtime.util.DiagnosticFormatter;
import org.enso.pkg.Package;
import org.enso.pkg.QualifiedName;
import org.enso.polyglot.LibraryCatalogue;
import org.enso.polyglot.Suggestion;
import org.enso.polyglot.data.TypeGraph;
import org.enso.scala.wrapper.ScalaConversions;
import org.enso.version.BuildVersion;
import scala.collection.immutable.ListSet;
import scala.collection.immutable.Set;
import scala.collection.immutable.SetOps;

final class TruffleCompilerContext implements CompilerContext {
  private static final Logger LOG = Logger.getLogger(TruffleCompilerContext.class.getName());

  private final EnsoContext context;
  private final TruffleLogger loggerCompiler;
  private final TruffleLogger loggerSerializationManager;
  private final SerializationPool serializationPool;

  TruffleCompilerContext(EnsoContext context) {
    this.context = context;
    this.loggerCompiler = context.getLogger(Compiler.class);
    this.loggerSerializationManager = context.getLogger(SerializationPool.class);
    this.serializationPool = new SerializationPool(this);
  }

  @Override
  public boolean isIrCachingDisabled() {
    return context.isIrCachingDisabled();
  }

  @Override
  public boolean isPrivateCheckDisabled() {
    return context.isPrivateCheckDisabled();
  }

  @Override
  public boolean isInteractiveMode() {
    return context.isInteractiveMode();
  }

  @Override
  public DefaultPackageRepository getPackageRepository() {
    return context.getPackageRepository();
  }

  @Override
  public PrintStream getErr() {
    return context.getErr();
  }

  @Override
  public PrintStream getOut() {
    return context.getOut();
  }

  @Override
  public void log(Level level, String msg, Object... args) {
    loggerCompiler.log(level, msg, args);
  }

  @Override
  public void log(Level level, String msg, Throwable ex) {
    loggerCompiler.log(level, msg, ex);
  }

  @Override
  public void logSerializationManager(Level level, String msg, Object... args) {
    loggerSerializationManager.log(level, msg, args);
  }

  @Override
  public void notifySerializeModule(QualifiedName moduleName) {
    context.getNotificationHandler().serializeModule(moduleName);
  }

  @Override
  public boolean isCreateThreadAllowed() {
    return context.isCreateThreadAllowed();
  }

  @Override
  public ExecutorService newParsingPool() {
    return new ThreadPoolExecutor(
        Compiler.startingThreadCount(),
        Compiler.maximumThreadCount(),
        Compiler.threadKeepalive(),
        TimeUnit.SECONDS,
        new LinkedBlockingDeque<>(),
        (runnable) -> {
          return context.getThreadManager().createThread(true, runnable);
        });
  }

  final ExecutorService newSerializationPool() {
    return context.getThreadManager().newFixedThreadPool(1, "SerializationPool background thread");
  }

  @Override
  public void truffleRunCodegen(
      CompilerContext.Module module,
      CompilerContext.ModuleScopeBuilder scopeBuilder,
      CompilerConfig config)
      throws IOException {
    var m = org.enso.interpreter.runtime.Module.fromCompilerModule(module);
    var sb = TruffleCompilerModuleScopeBuilder.fromCompilerModuleScopeBuilder(scopeBuilder);
    var ss = CachingSupplier.from(m::getSource);
    new IrToTruffle(context, m.getPackage(), ss, sb, config).run(module.getIr());
  }

  // module related

  @Override
  public IdMap getIdMap(CompilerContext.Module module) {
    return module.getIdMap();
  }

  @Override
  public boolean isInteractive(CompilerContext.Module module) {
    return ((Module) module).unsafeModule().isInteractive();
  }

  @Override
  public boolean isModuleInRootPackage(CompilerContext.Module module) {
    var file = ((Module) module).getSourceFile();
    var pkg = getPackageOf(getPackageRepository(), file);
    return pkg.isPresent() && pkg.get() == getPackageRepository().getMainProjectPackage().get();
  }

  @Override
  public boolean wasLoadedFromCache(CompilerContext.Module module) {
    return ((Module) module).unsafeModule().wasLoadedFromCache();
  }

  final TypeGraph getTypeHierarchy() {
    return Types.getTypeHierarchy();
  }

  @Override
  public void updateModule(CompilerContext.Module module, Consumer<Updater> callback) {
    try (var u = new ModuleUpdater((Module) module)) {
      callback.accept(u);
    }
  }

  public <T> Optional<T> loadCache(Cache<T, ?> cache) {
    return cache.load(context);
  }

  final <T> TruffleFile saveCache(Cache<T, ?> cache, T entry) throws IOException {
    return cache.save(entry, context);
  }

  @Override
  public boolean typeContainsValues(String name) {
    var type = context.getBuiltins().getBuiltinType(name);
    return type != null && type.containsValues();
  }

  /** Lazy-initializes the IR for the builtins module. */
  @Override
  public void initializeBuiltinsIr(
      Compiler compiler, boolean irCachingEnabled, FreshNameSupply freshNameSupply, Passes passes) {
    var builtins = context.getBuiltins();
    var builtinsModule = builtins.getModule().asCompilerModule();
    if (!builtins.isIrInitialized()) {
      log(Level.FINE, "Initialising IR for [{0}].", builtinsModule.getName());

      builtins.initializeBuiltinsSource();

      if (irCachingEnabled) {
        if (deserializeModule(compiler, builtinsModule)) {
          // Ensure that builtins doesn't try and have codegen run on it.
          updateModule(builtinsModule, u -> u.compilationStage(CompilationStage.AFTER_CODEGEN));
        } else {
          builtins.initializeBuiltinsIr(this, freshNameSupply, passes);
        }
      } else {
        builtins.initializeBuiltinsIr(this, freshNameSupply, passes);
      }

      if (irCachingEnabled && !wasLoadedFromCache(builtinsModule)) {
        serializeModule(compiler, builtinsModule, true);
      }
    }
  }

  /**
   * Generates atom constructors into the scope.
   *
   * @param builtins instances of builtins
   * @param ir the module to generate stubs in.
   * @param scope module scope builder
   */
  private static void generateStubs(
      Builtins builtins, IR ir, TruffleCompilerModuleScopeBuilder scope) {
    BindingsMap localBindings = (BindingsMap) ir.passData().get(BindingAnalysis$.MODULE$).get();
    scala.collection.immutable.List<BindingsMap.Type> types =
        localBindings
            .definedEntities()
            .filter(t -> t instanceof BindingsMap.Type)
            .map(t -> (BindingsMap.Type) t);
    TruffleCompilerModuleScopeBuilder compilerScope = scope.toCompilerBuilder();
    types.foreach(
        tp -> {
          Type registerConstructorsTo = null;
          if (tp.builtinType()) {
            Builtin builtinType = builtins.getBuiltinType(tp.name());
            if (builtinType == null) {
              throw new CompilerError("Unknown @Builtin_Type " + tp.name());
            }
            var rtp = builtinType.getType();
            if (tp.toString().contains("Missing_Argument")) {
              registerConstructorsTo = rtp;
            }
            Set tpNames = tp.members().map(c -> c.name()).toSet();
            Set exNames =
                ScalaConversions.set(builtinType.getConstructors())
                    .map(AtomConstructor::getName)
                    .toSet();
            if (!tpNames.equals(exNames)) {
              throw new CompilerError(
                  "Wrong constructors declared in the builtin " + tp.name() + ".");
            }
            scope.registerType(rtp);
            rtp.setShadowDefinitions(builtins.getLanguage(), compilerScope, true);
          } else {
            boolean hasAllConstructorsPrivate =
                tp.isPrivate()
                    || tp.members().nonEmpty() && tp.members().forall(c -> c.isProjectPrivate());
            Type createdType =
                (tp.members().nonEmpty() || tp.builtinType())
                    ? Type.create(
                        builtins.getLanguage(),
                        tp.name(),
                        compilerScope,
                        builtins.any(),
                        builtins.any(),
                        false,
                        hasAllConstructorsPrivate)
                    : Type.createSingleton(
                        tp.name(), compilerScope, builtins.any(), false, hasAllConstructorsPrivate);
            registerConstructorsTo = scope.registerType(createdType);
          }
          if (registerConstructorsTo != null) {
            var rtp = registerConstructorsTo;
            tp.members()
                .foreach(
                    cons -> {
                      var constructor =
                          new AtomConstructor(cons.name(), scope.getModule(), rtp, false);
                      rtp.registerConstructor(constructor);
                      return null;
                    });
          }
          return null;
        });
  }

  @Override
  public void runStubsGenerator(
      CompilerContext.Module module, CompilerContext.ModuleScopeBuilder scopeBuilder) {
    var b = context.getBuiltins();
    var m = ((Module) module).unsafeModule();
    generateStubs(b, m.getIr(), (TruffleCompilerModuleScopeBuilder) scopeBuilder);
    m.unsafeSetCompilationStage(CompilationStage.AFTER_RUNTIME_STUBS);
  }

  @Override
  public CompilerContext.Module findTopScopeModule(String name) {
    var option = context.getTopScope().getModule(name);
    return option.isEmpty() ? null : option.get().asCompilerModule();
  }

  /**
   * Return true if the given location is inside module. More specifically, if the location's bounds
   * point inside the character bounds of the module.
   *
   * <p>Note that it is possible that a {@link Diagnostic}'s location has a bigger size than the
   * size of the module.
   */
  private static boolean isLocationInsideModule(
      org.enso.interpreter.runtime.Module module, IdentifiedLocation location) {
    try {
      return location.end() <= module.getSource().getLength();
    } catch (IOException e) {
      throw new AssertionError("Unreachable", e);
    }
  }

  @Override
  public CompilationAbortedException formatDiagnostic(
      CompilerContext.Module module,
      Diagnostic diagnostic,
      boolean isOutputRedirected,
      Object src) {
    DiagnosticFormatter diagnosticFormatter;
    var m = org.enso.interpreter.runtime.Module.fromCompilerModule(module);
    if (module != null && diagnostic.location().isDefined()) {
      var location = diagnostic.location().get();
      if (isLocationInsideModule(m, location)) {
        Source source;
        try {
          source = m.getSource();
        } catch (IOException e) {
          throw new AssertionError(e);
        }
        assert source != null;
        diagnosticFormatter =
            DiagnosticFormatter.create(
                diagnostic, source, isOutputRedirected, context.isColorTerminalOutput());
        return new CompilationAbortedException(
            diagnosticFormatter.format(), diagnosticFormatter.where());
      }
    }
    Source fallbackSource;
    if (src instanceof Source s) {
      fallbackSource = s;
    } else {
      try {
        fallbackSource = m.getSource();
      } catch (IOException ex) {
        fallbackSource = Source.newBuilder(LanguageInfo.ID, "", null).build();
      }
    }
    diagnosticFormatter =
        DiagnosticFormatter.create(
            diagnostic, fallbackSource, isOutputRedirected, context.isColorTerminalOutput());
    var ss = fallbackSource.createUnavailableSection();
    return new CompilationAbortedException(diagnosticFormatter.format(), ss);
  }

  @SuppressWarnings("unchecked")
  @Override
  public Future<Boolean> serializeLibrary(Compiler compiler, LibraryName libraryName) {
    // Note [One Bindings Cache Read Per Library]: before the request is logged, so that a test can
    // hold the request there (`LibraryBindingsInvalidationTest`).
    invalidateLibraryBindings(libraryName);
    // Note [Library Caches Are Keyed By The Sources]: the caches record the sources compiled.
    context
        .getPackageRepository()
        .getPackageForLibraryJava(libraryName)
        .ifPresent(pkg -> context.getLibrarySourceHashes().forget(pkg));
    logSerializationManager(Level.INFO, "Requesting serialization for library [{0}].", libraryName);

    var write = doSerializeLibrary(compiler, libraryName);
    Callable<Boolean> task =
        () -> {
          try {
            return write.call();
          } finally {
            // Note [One Bindings Cache Read Per Library]: a read during the write is not kept.
            invalidateLibraryBindings(libraryName);
          }
        };

    return serializationPool.submitTask(
        task, isCreateThreadAllowed(), toQualifiedName(libraryName));
  }

  /**
   * Requests that `module` be serialized.
   *
   * <p>This method will attempt to schedule the provided module and IR for serialization regardless
   * of whether or not it is appropriate to do so. If there are preconditions needed for
   * serialization, these should be checked before calling this method.
   *
   * <p>In addition, this method handles breaking links between modules contained in the IR to
   * ensure safe serialization.
   *
   * <p>It is responsible for taking a "snapshot" of the relevant module state at the point at which
   * serialization is requested. This is due to the fact that serialization happens in a separate
   * thread and the module may be mutated beneath it.
   *
   * @param module the module to serialize
   * @param useThreadPool if true, will perform serialization asynchronously
   * @return Future referencing the serialization task. On completion Future will return `true` if
   *     `module` has been successfully serialized, `false` otherwise
   */
  @SuppressWarnings("unchecked")
  @Override
  public Future<Boolean> serializeModule(
      Compiler compiler, CompilerContext.Module module, boolean useThreadPool) {
    if (module.isSynthetic()) {
      throw new IllegalStateException(
          "Cannot serialize synthetic module [" + module.getName() + "]");
    }
    logSerializationManager(
        Level.FINE, "Requesting serialization for module [{0}].", module.getName());
    var ir = module.getIr();
    org.enso.compiler.core.ir.Module duplicatedIr;
    Source src;
    try {
      var dupl = ir.duplicate(true, true, true, true);
      duplicatedIr = compiler.updateMetadata(ir, dupl);
      var m = org.enso.interpreter.runtime.Module.fromCompilerModule(module);
      src = m.getSource();
    } catch (IOException ex) {
      logSerializationManager(
          Level.WARNING,
          "Cannot get source for " + module.getName() + " at stage " + module.getCompilationStage(),
          ex);
      return CompletableFuture.failedFuture(ex);
    }
    var task =
        doSerializeModule(
            ((Module) module).getCache(),
            duplicatedIr,
            module.getCompilationStage(),
            module.getName(),
            src);
    return serializationPool.submitTask(task, useThreadPool, module.getName());
  }

  /**
   * Create the task that serializes the provided module IR when it is run.
   *
   * @param cache the cache manager for the module being serialized
   * @param ir the IR for the module being serialized
   * @param stage the compilation stage of the module
   * @param name the name of the module being serialized
   * @param source the source of the module being serialized
   * @return the task that serialies the provided `ir`
   */
  private Callable<Boolean> doSerializeModule(
      Cache<ModuleCache.CachedModule, ModuleCache.Metadata> cache,
      org.enso.compiler.core.ir.Module ir,
      CompilationStage stage,
      QualifiedName name,
      Source source) {
    return () -> {
      var pool = serializationPool;
      pool.waitWhileSerializing(name);

      logSerializationManager(Level.FINE, "Running serialization for module [{0}].", name);
      pool.startSerializing(name);
      try {
        var fixedStage =
            stage.isAtLeast(CompilationStage.AFTER_STATIC_PASSES)
                ? CompilationStage.AFTER_STATIC_PASSES
                : stage;
        var saved = saveCache(cache, new ModuleCache.CachedModule(ir, fixedStage, source));
        return saved != null;
      } catch (Throwable e) {
        logSerializationManager(
            e instanceof IOException ? Level.FINE : Level.SEVERE,
            "Serialization of module `" + name + "` failed: " + e.getMessage(),
            e);
        throw e;
      } finally {
        pool.finishSerializing(name);
      }
    };
  }

  /* Note [One Bindings Cache Read Per Library]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Import resolution (`DefaultPackageRepository.getLibraryBindings`) and module loading
   * (`deserializeModule`) both need a library's bindings cache, and each kept its own map, so each
   * read the same file (Base's and Table's take ~250 ms each). `libraryBindings` reads it once and
   * both use it. It remembers every answer that came from the file, found or not; it does not
   * remember the compile target's skip (Note [Compile Target Skips Its Bindings Cache]), the abort
   * of a library waiting to be serialised, or an interrupt, which are asked again.
   *
   * Writing a library's cache (`serializeLibrary`) bumps the library's generation twice: before the
   * task is submitted and in the task's `finally`, after the file is written. A read stores its
   * answer only if the generation it started under is still the current one, so a read that
   * overlaps a write never leaves its stale answer behind; remembering "absent" (which `known`
   * never did) is safe because of that. `shutdown` forgets everything.
   */
  private record Remembered(
      long generation, scala.Option<ImportExportCache.CachedBindings> bindings) {}

  private final Map<LibraryName, Remembered> libraryBindings =
      new java.util.concurrent.ConcurrentHashMap<>();
  private final Map<LibraryName, java.util.concurrent.atomic.AtomicLong> bindingsGenerations =
      new java.util.concurrent.ConcurrentHashMap<>();

  private java.util.concurrent.atomic.AtomicLong bindingsGeneration(LibraryName libraryName) {
    return bindingsGenerations.computeIfAbsent(
        libraryName, n -> new java.util.concurrent.atomic.AtomicLong());
  }

  /** Forget the library's answer: its cache is being (re)written. */
  private void invalidateLibraryBindings(LibraryName libraryName) {
    bindingsGeneration(libraryName).incrementAndGet();
    libraryBindings.remove(libraryName);
  }

  /** Forget every answer. Also called by `DefaultPackageRepository.shutdown`. */
  void clearLibraryBindings() {
    bindingsGenerations.values().forEach(java.util.concurrent.atomic.AtomicLong::incrementAndGet);
    libraryBindings.clear();
  }

  /**
   * The library's bindings cache, read at most once per generation. See Note [One Bindings Cache
   * Read Per Library].
   *
   * @throws InterruptedException as `deserializeLibraryBindings` did; nothing is remembered then
   */
  scala.Option<ImportExportCache.CachedBindings> libraryBindings(LibraryName libraryName)
      throws InterruptedException {
    var generation = bindingsGeneration(libraryName);
    var startedUnder = generation.get();
    var known = libraryBindings.get(libraryName);
    if (known != null && known.generation() == startedUnder) {
      return known.bindings();
    }
    var read = readLibraryBindings(libraryName);
    if (read.remember()) {
      libraryBindings.compute(
          libraryName,
          (name, current) ->
              generation.get() == startedUnder
                  ? new Remembered(startedUnder, read.bindings())
                  : current);
    }
    return read.bindings();
  }

  private record BindingsRead(
      scala.Option<ImportExportCache.CachedBindings> bindings, boolean remember) {}

  /**
   * The library {@link Compiler#compile} is compiling, if any. See Note [Compile Target Skips Its
   * Bindings Cache].
   */
  private volatile LibraryName compileTarget;

  @Override
  public void compilingLibrary(LibraryName libraryName) {
    compileTarget = libraryName;
  }

  /* Note [Compile Target Skips Its Bindings Cache]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * `deserializeModule` normally restores a module's IR from its library's
   * bindings cache (`ImportExportCache`) before trying the module's own IR
   * cache. The bindings cache is not checked against the sources (its digest
   * is derived from the library's name only), so after a source edit it hands
   * out the old IR. For a dependency that is the accepted trade-off. For the
   * library that `enso --compile` is compiling it is wrong: the compilation
   * would rebuild the suggestions cache, the bindings cache and the library's
   * `catalogue.json` from the old IR, and the catalogue would still record the
   * new `Package.sourceHash` (Note [Library Catalogue]).
   *
   * So `Compiler.compile` names its target (`compilingLibrary`), and the
   * target's modules skip the bindings cache (`deserializeModule`,
   * `readLibraryBindings`): they load from their IR caches,
   * which `ModuleCache` checks against each module's source, or from source.
   * `serializeLibrary` then writes the bindings cache afresh. Dependencies
   * still use their bindings caches. The cost: `enso --compile` writes no
   * per-module IR caches, so in practice it parses the target from source every
   * time (a second compile of an unchanged Standard.Geo: ~1 s before, ~3 s
   * after); dependencies are unaffected.
   * Since #473 the bindings cache is checked against the library's sources
   * (Note [Library Caches Are Keyed By The Sources] in `LibrarySourceHashes`),
   * so the skip is no longer needed for correctness; lifting it, and getting
   * the faster second compile back, is a separate change.
   */

  @Override
  public boolean deserializeModule(Compiler compiler, CompilerContext.Module module) {
    if (module.getPackage() != null && !module.getPackage().libraryName().equals(compileTarget)) {
      var library = module.getPackage().libraryName();
      MapToBindings bindings = null;
      try {
        // Note [One Bindings Cache Read Per Library]
        var cached = libraryBindings(library);
        bindings = cached.isDefined() ? cached.get().bindings() : null;
      } catch (InterruptedException ex) {
        // proceed
      }
      if (bindings != null) {
        var ir = bindings.findForModule(module.getName());
        loggerSerializationManager.log(
            Level.FINE,
            "Deserializing module " + module.getName() + " from library: " + (ir != null));
        if (ir != null) {
          compiler
              .context()
              .updateModule(
                  module,
                  (u) -> {
                    u.ir(ir);
                    u.compilationStage(CompilationStage.AFTER_STATIC_PASSES);
                    u.loadedFromCache(true);
                  });
          return true;
        }
      }
    }
    try {
      var result = deserializeModuleDirect(module);
      loggerSerializationManager.log(
          Level.FINE, "Deserializing module " + module.getName() + " from IR file: " + result);
      return result;
    } catch (InterruptedException e) {
      loggerSerializationManager.log(
          Level.WARNING, "Deserializing module " + module.getName() + " from IR file", e);
      return false;
    }
  }

  /**
   * Deserializes the requested module from the cache if possible.
   *
   * <p>If the requested module is currently being serialized it will wait for completion before
   * loading. If the module is queued for serialization it will evict it and not load from the cache
   * (this is usually indicative of a programming bug).
   *
   * @param module the module to deserialize from the cache.
   * @return {@code true} if the deserialization succeeded
   */
  private boolean deserializeModuleDirect(CompilerContext.Module module)
      throws InterruptedException {
    var pool = serializationPool;
    var moduleName = module.getName();
    var awaitingSerialization = pool.isWaitingForSerialization(moduleName);
    logSerializationManager(
        Level.FINE,
        "deserializing module [{0}]. Awaiting serialization: {1}",
        moduleName,
        awaitingSerialization);
    if (awaitingSerialization) {
      pool.abort(moduleName);
      return false;
    } else {
      pool.waitWhileSerializing(moduleName);

      var loaded = loadCache(((Module) module).getCache());
      if (loaded.isPresent()) {
        updateModule(
            module,
            (u) -> {
              u.ir(loaded.get().moduleIR());
              u.compilationStage(loaded.get().compilationStage());
              u.loadedFromCache(true);
            });
        logSerializationManager(
            Level.FINE,
            "Restored IR from cache for module [{0}] at stage [{1}].",
            moduleName,
            loaded.get().compilationStage());
        return true;
      } else {
        logSerializationManager(Level.FINE, "Unable to load a cache for module [{0}].", moduleName);
        return false;
      }
    }
  }

  @SuppressWarnings("unchecked")
  Callable<Boolean> doSerializeLibrary(Compiler compiler, LibraryName libraryName) {
    return () -> {
      var pool = serializationPool;
      pool.waitWhileSerializing(toQualifiedName(libraryName));

      logSerializationManager(Level.FINE, "Running serialization for bindings [{0}].", libraryName);
      pool.startSerializing(toQualifiedName(libraryName));
      var map = new HashMap<QualifiedName, org.enso.compiler.core.ir.Module>();
      var it = context.getPackageRepository().getModulesForLibrary(libraryName);
      while (it.nonEmpty()) {
        var module = it.head();
        map.put(module.getName(), module.getIr());
        it =
            (scala.collection.immutable.List<org.enso.compiler.context.CompilerContext.Module>)
                it.tail();
      }

      var bindingsCache =
          new ImportExportCache.CachedBindings(
              libraryName, new ImportExportCache.MapToBindings(map));
      try {
        boolean result = doSerializeLibrarySuggestions(compiler, libraryName);
        try {
          var cache = ImportExportCache.create(libraryName);
          var file = saveCache(cache, bindingsCache);
          result &= file != null;
        } catch (Throwable e) {
          logSerializationManager(
              e instanceof IOException ? Level.WARNING : Level.SEVERE,
              "Serialization of bindings `" + libraryName + "` failed: " + e.getMessage() + "`",
              e);
          throw e;
        }
        return result;
      } finally {
        pool.finishSerializing(toQualifiedName(libraryName));
      }
    };
  }

  /* Note [A Rejected Bindings Cache Is Rewritten]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Only `enso --compile` (`serializeLibrary`, so `indexStdLibs` for the
   * standard libraries) writes a library's bindings cache. Once a library's
   * sources, or those of a library it refers to, change, the cache is rejected
   * and deleted (Note [A Cache Records The Libraries It Refers To] in
   * `LibraryDependencies`), and nothing wrote it again: every later run read
   * the library module by module from the per-module IR caches. After an edit
   * to Base, a project importing Base, Table and Database stayed at ~6.5 s
   * instead of ~2.4 s until the distribution was rebuilt (#562).
   *
   * So `readLibraryBindings` remembers a library whose cache it found and
   * rejected, or whose cache is missing although `enso --compile` once wrote
   * one (its directory is still there: `ImportExportCache.wasCompiled`; this
   * also picks up a rewrite that an earlier run abandoned, see below), and
   * after a compilation that generated code
   * (`Compiler.runInternal`) `rewriteRejectedLibraryBindings` writes it again,
   * once per library per context, from the library's modules that this run
   * compiled or loaded from their IR caches: those past the static passes whose
   * IR may be cached (loaded from a cache, or compiled without errors and
   * handed to per-module serialisation). A library the run used only partly
   * gets a partial cache; a module missing from it is read from its own IR
   * cache or source, as before (`deserializeModule`,
   * `DefaultPackageRepository.getLibraryBindings`).
   *
   * The rewrite goes to the user cache, next to the library's per-module IR
   * caches (`ImportExportCache.createInUserCache`): an installed distribution
   * may be read-only, and a partial cache must not stand in for the complete
   * one `enso --compile` writes. A read tries the library's own location first,
   * then the user cache. The rewritten cache records the source hashes like
   * any other, so a further edit rejects it in turn. A library that never had a
   * bindings cache, and the main project, are left alone.
   *
   * A library stays on the list until a rewrite is queued for it, so a run
   * that compiles none of its modules leaves the rewrite to a later
   * compilation in the same context. The IR is copied on the compiling thread
   * (as `serializeModule` does), since the language server keeps compiling
   * while the write waits in the queue.
   *
   * A partial cache is not extended: it stays as written until the next edit
   * rejects it, and the modules missing from it keep coming from their
   * per-module IR caches (each written when the module was compiled), which is
   * as fast as before #559 for those modules.
   *
   * The rewrite is not waited for at exit (`SerializationPool
   * .submitAbandonableTask`): the runner waits up to 60 s for pending
   * serialisation, and writing Base, Table and Database (~50 MB) was most of
   * the first open after an edit. Once the pool shuts down, a rewrite still
   * queued is skipped and one in progress stops at the next object it
   * writes; the cache is written by renaming (Note [A Cache Is Written By
   * Renaming] in `Cache`), so that leaves at most a temporary file, which a
   * later write deletes, and the next run finds no cache for a library that
   * had one and rewrites it.
   */
  private final java.util.Set<LibraryName> rejectedBindings =
      java.util.concurrent.ConcurrentHashMap.newKeySet();

  @Override
  @SuppressWarnings("unchecked")
  public void rewriteRejectedLibraryBindings(
      Compiler compiler, java.util.function.Predicate<CompilerContext.Module> cacheable) {
    if (rejectedBindings.isEmpty()) {
      return;
    }
    var mainProject = getPackageRepository().getMainProjectPackage();
    for (var libraryName : List.copyOf(rejectedBindings)) {
      var pkg = getPackageRepository().getPackageForLibraryJava(libraryName);
      if (pkg.isEmpty() || (mainProject.isDefined() && mainProject.get() == pkg.get())) {
        rejectedBindings.remove(libraryName);
        continue;
      }
      var modules = new java.util.ArrayList<CompilerContext.Module>();
      var it = getPackageRepository().getModulesForLibrary(libraryName);
      while (it.nonEmpty()) {
        var module = it.head();
        if (module.getIr() != null
            && !isInteractive(module)
            && module.getCompilationStage().isAtLeast(CompilationStage.AFTER_STATIC_PASSES)
            && cacheable.test(module)) {
          modules.add(module);
        }
        it = (scala.collection.immutable.List<CompilerContext.Module>) it.tail();
      }
      // Kept on the list until a rewrite is queued: a later compilation may use the library.
      if (modules.isEmpty() || !rejectedBindings.remove(libraryName)) {
        continue;
      }
      // A copy taken here, on the compiling thread, as `serializeModule` does; the task writes it.
      var map = new HashMap<QualifiedName, org.enso.compiler.core.ir.Module>();
      for (var module : modules) {
        var ir = module.getIr();
        map.put(
            module.getName(), compiler.updateMetadata(ir, ir.duplicate(true, true, true, true)));
      }
      logSerializationManager(
          Level.FINE,
          "Rewriting the bindings cache of [{0}] in the user cache: {1} modules.",
          libraryName,
          map.size());
      var name = rewriteKey(libraryName);
      Callable<Boolean> task =
          () -> {
            var pool = serializationPool;
            pool.waitWhileSerializing(name);
            pool.startSerializing(name);
            try {
              var cache = ImportExportCache.createInUserCache(libraryName, pool::isShuttingDown);
              var bindings =
                  new ImportExportCache.CachedBindings(
                      libraryName, new ImportExportCache.MapToBindings(map));
              return saveCache(cache, bindings) != null;
            } catch (IOException | RuntimeException e) {
              if (pool.isShuttingDown()) {
                logSerializationManager(
                    Level.FINE,
                    "Abandoned the rewrite of the bindings cache of [{0}].",
                    libraryName);
              } else {
                logSerializationManager(
                    Level.WARNING,
                    "Rewriting the bindings cache of `"
                        + libraryName
                        + "` failed: "
                        + e.getMessage(),
                    e);
              }
              return false;
            } finally {
              pool.finishSerializing(name);
            }
          };
      serializationPool.submitAbandonableTask(task, isCreateThreadAllowed(), name);
    }
  }

  private boolean doSerializeLibrarySuggestions(Compiler compiler, LibraryName libraryName)
      throws IOException {
    var exportsBuilder = new ExportsBuilder();
    var exportsMap = new ExportsMap();
    var suggestions = new java.util.ArrayList<Suggestion>();

    try {
      var libraryModules = context.getPackageRepository().getModulesForLibrary(libraryName);
      libraryModules
          .flatMap(
              module -> {
                var sug =
                    SuggestionBuilder.apply(module, getTypeHierarchy(), compiler)
                        .build(module.getName(), module.getIr())
                        .toVector()
                        .filter(Suggestion::isGlobal);
                var exports = exportsBuilder.build(module.getName(), module.getIr());
                exportsMap.addAll(module.getName(), exports);
                return sug;
              })
          .map(
              suggestion -> {
                scala.collection.immutable.Set<String> identity = new ListSet<>();
                var reexports =
                    exportsMap.get(suggestion).stream()
                        .map(QualifiedName::toString)
                        .reduce(identity, SetOps::incl, SetOps::union);
                return suggestion.withReexports(reexports);
              })
          .foreach(suggestions::add);

      // First: it never throws, and it holds even if the cache cannot be saved.
      writeCatalogue(libraryName, suggestions);
      var cachedSuggestions = new SuggestionsCache.CachedSuggestions(libraryName, suggestions);
      var cache = SuggestionsCache.create(libraryName);
      var file = saveCache(cache, cachedSuggestions);
      return file != null;
    } catch (Throwable e) {
      logSerializationManager(
          e instanceof IOException ? Level.WARNING : Level.SEVERE,
          "Serialization of suggestions `" + libraryName + "` failed: " + e.getMessage() + "`",
          e);
      throw e;
    }
  }

  /**
   * Writes the library's {@code catalogue.json} next to its {@code package.yaml}, from the
   * suggestions that go into its suggestions cache. See Note [Library Catalogue].
   */
  private void writeCatalogue(LibraryName libraryName, List<Suggestion> suggestions) {
    var pkg = context.getPackageRepository().getPackageForLibraryJava(libraryName);
    if (pkg.isEmpty()) {
      return;
    }
    var root = pkg.get().root();
    try {
      if (!pkg.get().getConfig().catalogue()) {
        // `catalogue: false`: the library is internal to the IDE.
        var stale = root.resolve(LibraryCatalogue.FileName());
        if (stale.exists()) {
          stale.delete();
        }
        return;
      }
      var catalogue =
          LibraryCatalogue.create(
              libraryName.qualifiedName(),
              pkg.get().getConfig().version(),
              BuildVersion.ensoVersion(),
              pkg.get().sourceHash(),
              suggestions);
      var target = root.resolve(LibraryCatalogue.FileName());
      var written = root.resolve(LibraryCatalogue.FileName() + ".tmp");
      try (var out = written.newOutputStream()) {
        out.write(catalogue.toJson().getBytes(StandardCharsets.UTF_8));
      }
      written.move(target, StandardCopyOption.REPLACE_EXISTING);
      logSerializationManager(
          Level.FINE,
          "Written the catalogue of library [{0}]: {1} entries.",
          libraryName,
          catalogue.entries().size());
    } catch (IOException | RuntimeException e) {
      logSerializationManager(
          Level.WARNING,
          "Cannot write the catalogue of library `" + libraryName + "`: " + e.getMessage(),
          e);
    }
  }

  /* Note [Library Catalogue]
   * ~~~~~~~~~~~~~~~~~~~~~~~~
   * Serialising a library (`enso --compile`, and so `indexStdLibs` for every
   * standard library) also writes `catalogue.json` next to its `package.yaml`,
   * from the same suggestions as the suggestions cache. The language
   * server inserts the catalogues of the installed libraries that are not
   * loaded once a project's first execution has finished (or 30 s after
   * opening it, if none does; Note [Catalogue Entries In The Suggestions
   * Database] in `SuggestionsHandler`), so the component browser can offer
   * their components before an import loads them. CI checks the standard
   * libraries' catalogues with the language server's rule
   * (`ShippedCataloguesSpec`, run by `ciBuildEngineDistribution`).
   *
   * Unlike the cache, it is JSON in the language server's wire form
   * (`SuggestionJson`), it holds only what the component browser shows (no
   * `private: true` entries, no `Internal` modules: `LibraryCatalogue
   * .isPublished`), and it records a hash of the library's sources
   * (`Package.sourceHash`), so a reader can tell whether it still describes the
   * library; for that claim to hold, the compiled library's IR never comes from
   * its bindings cache (Note [Compile Target Skips Its Bindings Cache]), and a
   * module whose IR cache it uses is recompiled when a module of the library
   * it imports changed (Note [A Cached Module Follows Its Library's Imports] in
   * `Compiler`). Failing to write it only logs a warning: the library still
   * compiles, and its components appear once it is loaded, as without one.
   * It is generated, never committed (`.gitignore`).
   * Design: docs/superpowers/specs/2026-10-31-library-catalogue-design.md.
   */

  @Override
  public scala.Option<Object> deserializeSuggestions(LibraryName libraryName)
      throws InterruptedException {
    var option = deserializeSuggestionsImpl(libraryName);
    return option.map(s -> s.suggestions());
  }

  private scala.Option<SuggestionsCache.CachedSuggestions> deserializeSuggestionsImpl(
      LibraryName libraryName) throws InterruptedException {
    var pool = serializationPool;
    if (pool.isWaitingForSerialization(toQualifiedName(libraryName))) {
      pool.abort(toQualifiedName(libraryName));
      return scala.Option.empty();
    } else {
      pool.waitWhileSerializing(toQualifiedName(libraryName));
      var cache = SuggestionsCache.create(libraryName);
      var loaded = loadCache(cache);
      if (loaded.isPresent()) {
        logSerializationManager(Level.FINE, "Restored suggestions for library [{0}].", libraryName);
        return scala.Option.apply(loaded.get());
      } else {
        logSerializationManager(
            Level.WARNING, "Unable to load suggestions for library [{0}].", libraryName);
        return scala.Option.empty();
      }
    }
  }

  private BindingsRead readLibraryBindings(LibraryName libraryName) throws InterruptedException {
    if (libraryName.equals(compileTarget)) {
      // Note [Compile Target Skips Its Bindings Cache]
      logSerializationManager(
          Level.FINE, "Not using the bindings cache of [{0}], the compile target.", libraryName);
      return new BindingsRead(scala.Option.empty(), false);
    }
    var pool = serializationPool;
    if (pool.isWaitingForSerialization(toQualifiedName(libraryName))) {
      pool.abort(toQualifiedName(libraryName));
      return new BindingsRead(scala.Option.empty(), false);
    } else {
      pool.waitWhileSerializing(toQualifiedName(libraryName));
      var cache = ImportExportCache.create(libraryName);
      // Note [A Rejected Bindings Cache Is Rewritten]: a miss deletes what it rejects, and a
      // library `enso --compile` wrote a cache for once keeps its directory.
      var existed = cache.hasEntry(context) || ImportExportCache.wasCompiled(context, libraryName);
      var loaded = loadCache(cache);
      if (loaded.isPresent()) {
        logSerializationManager(Level.FINE, "Restored bindings for library [{0}].", libraryName);
        return new BindingsRead(scala.Option.apply(loaded.get()), true);
      } else {
        if (existed) {
          rejectedBindings.add(libraryName);
        }
        logSerializationManager(
            Level.FINEST, "Unable to load bindings for library [{0}].", libraryName);
        return new BindingsRead(scala.Option.empty(), true);
      }
    }
  }

  @Override
  public void shutdown(boolean waitForPendingJobCompletion) {
    clearLibraryBindings();
    try {
      serializationPool.shutdown(waitForPendingJobCompletion);
    } catch (InterruptedException ex) {
      logSerializationManager(Level.WARNING, ex.getMessage(), ex);
    }
  }

  @Override
  public RuntimeException throwAbortedException() {
    throw new CompilationAbortedException();
  }

  /* Note [A Cached Module's Bindings Map Is Read Once]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The metadata of IR loaded from a cache is deserialised again by every `MetadataStorage.get`.
   * For a module's `BindingsMap` that is expensive: the new map converts all its imports and
   * exported symbols to concrete modules when it is first used, and a module is asked for its
   * bindings by each phase (import and export resolution, stubs, code generation) and by each
   * lookup of a name it exports. A run of a small project converted the maps of 213 modules 1,944
   * times (#1060).
   *
   * So wherever a module gets its IR, that one entry is marked to be kept once read, and all
   * readers share one map, as they do for a module compiled from source.
   */
  private final class ModuleUpdater implements Updater, AutoCloseable {
    private final Module module;
    private BindingsMap[] map;
    private IdMap idMap;
    private org.enso.compiler.core.ir.Module[] ir;
    private CompilationStage stage;
    private Boolean loadedFromCache;
    private boolean resetScope;
    private boolean invalidateCache;

    private ModuleUpdater(Module module) {
      this.module = module;
    }

    @Override
    public void bindingsMap(BindingsMap map) {
      this.map = new BindingsMap[] {map};
    }

    @Override
    public void idMap(IdMap idMap) {
      this.idMap = idMap;
    }

    @Override
    public void ir(org.enso.compiler.core.ir.Module ir) {
      this.ir = new org.enso.compiler.core.ir.Module[] {ir};
    }

    @Override
    public void compilationStage(CompilationStage stage) {
      this.stage = stage;
    }

    @Override
    public void loadedFromCache(boolean b) {
      this.loadedFromCache = b;
    }

    @Override
    public void resetScope() {
      this.resetScope = true;
    }

    @Override
    public void invalidateCache() {
      this.invalidateCache = true;
    }

    @Override
    public void close() {
      if (map != null) {
        if (module.bindings != null && map[0] != null) {
          loggerCompiler.log(Level.FINEST, "Reassigning bindings to {0}", module);
        }
        module.bindings = map[0];
      }
      if (ir != null) {
        if (ir[0] != null) {
          // See Note [A Cached Module's Bindings Map Is Read Once]
          ir[0].passData().keepOnceRead(BindingAnalysis$.MODULE$);
        }
        module.module.unsafeSetIr(ir[0]);
      }
      if (idMap != null) {
        module.module.unsafeSetIdMap(idMap);
      }
      if (stage != null) {
        module.module.unsafeSetCompilationStage(stage);
      }
      if (loadedFromCache != null) {
        module.module.setLoadedFromCache(loadedFromCache);
      }
      if (resetScope) {
        module.newScopeBuilder();
      }
      if (invalidateCache) {
        module.module.getCache().invalidate(context);
      }
    }
  }

  private static final Map<org.enso.interpreter.runtime.Module, Reference<Module>>
      COMPILER_MODULES = new WeakHashMap<>();

  static synchronized Module findCompilerModule(org.enso.interpreter.runtime.Module module) {
    var ref = COMPILER_MODULES.get(module);
    var cm = ref == null ? null : ref.get();
    if (cm == null) {
      cm = new Module(module);
      COMPILER_MODULES.put(module, new WeakReference<>(cm));
    }
    return cm;
  }

  public static final class Module extends CompilerContext.Module {
    private final org.enso.interpreter.runtime.Module module;
    private BindingsMap bindings;
    private TruffleCompilerModuleScopeBuilder sb;

    private Module(org.enso.interpreter.runtime.Module module) {
      this.module = module;
    }

    @Override
    public CharSequence getCharacters() throws IOException {
      return module.getSource().getCharacters();
    }

    @Override
    public String getPath() {
      return module.getPath();
    }

    @Override
    public Package<TruffleFile> getPackage() {
      return module.getPackage();
    }

    /** Intentionally not public. */
    org.enso.interpreter.runtime.Module unsafeModule() {
      return module;
    }

    @Override
    public QualifiedName getName() {
      return module.getName();
    }

    @Override
    public BindingsMap getBindingsMap() {
      if (module.getIr() != null) {
        try {
          var meta = module.getIr().passData();
          var pass = meta.get(BindingAnalysis$.MODULE$);
          emitIOException();
          if (pass.isDefined()) {
            return (BindingsMap) pass.get();
          }
        } catch (IOException ex) {
          var logger =
              TruffleLogger.getLogger(LanguageInfo.ID, org.enso.interpreter.runtime.Module.class);
          var msg = "Cannot read BindingsMap for " + getName() + ": " + ex.getMessage();
          logger.log(Level.SEVERE, msg);
          logger.log(Level.FINE, msg, ex);
        }
      }
      return bindings;
    }

    @Override
    public IdMap getIdMap() {
      return module.getIdMap();
    }

    TruffleFile getSourceFile() {
      return module.getSourceFile();
    }

    @Override
    public List<QualifiedName> getDirectModulesRefs() {
      return module.getDirectModulesRefs();
    }

    public Cache<ModuleCache.CachedModule, ModuleCache.Metadata> getCache() {
      return module.getCache();
    }

    @Override
    public CompilationStage getCompilationStage() {
      return module.getCompilationStage();
    }

    @Override
    public boolean isSynthetic() {
      return module.isSynthetic();
    }

    @Override
    public org.enso.compiler.core.ir.Module getIr() {
      return module.getIr();
    }

    @Override
    public boolean isPrivate() {
      return module.isPrivate();
    }

    final void compile(Compiler compiler) throws IOException {
      Source source = module.getSource();
      if (source != null) {
        this.newScopeBuilder();
        module.unsafeSetCompilationStage(CompilationStage.INITIAL);
        compiler.run(this);
      }
    }

    /**
     * Gets current or reset builder for this module.
     *
     * @param reset should any existing builder be reset?
     * @return
     */
    final TruffleCompilerModuleScopeBuilder getScopeBuilder(boolean reset) {
      if (reset || sb == null) {
        sb = new TruffleCompilerModuleScopeBuilder(module, module::updateModuleScope);
      }
      return sb;
    }

    @Override
    public TruffleCompilerModuleScopeBuilder getScopeBuilder() {
      return getScopeBuilder(false);
    }

    @Override
    public TruffleCompilerModuleScopeBuilder newScopeBuilder() {
      return getScopeBuilder(true);
    }

    @Override
    public int hashCode() {
      int hash = 7;
      hash = 67 * hash + Objects.hashCode(this.module);
      return hash;
    }

    @Override
    public boolean equals(Object obj) {
      if (this == obj) {
        return true;
      }
      if (obj == null) {
        return false;
      }
      if (getClass() != obj.getClass()) {
        return false;
      }
      final Module other = (Module) obj;
      return Objects.equals(this.module, other.module);
    }

    @Override
    public String toString() {
      StringBuilder sb = new StringBuilder();
      sb.append("CompilerContext.Module{");
      sb.append("module=").append(module);
      sb.append('}');
      return sb.toString();
    }

    @Override
    public int findLine(IdentifiedLocation loc) {
      var ss = module.createSection(loc.start(), loc.length());
      return ss.getStartLine();
    }

    @Override
    public URI getUri() {
      try {
        return module.getSource().getURI();
      } catch (IOException ex) {
        return null;
      }
    }
  }

  private static void emitIOException() throws IOException {}

  /** The serialization pool's key for the library's `serializeLibrary` job. */
  static QualifiedName libraryKey(LibraryName libraryName) {
    return toQualifiedName(libraryName);
  }

  /**
   * The serialization pool's key for the rewrite of the library's bindings cache. See Note [A
   * Rejected Bindings Cache Is Rewritten]. Not the library's own key: the pool tracks abandonable
   * jobs by key, and a `serializeLibrary` of the same library must still be waited for at exit
   * (`SerializationPoolExitTest`). `#` cannot occur in a module name.
   */
  static QualifiedName rewriteKey(LibraryName libraryName) {
    var path = cons(libraryName.namespace(), cons(libraryName.name(), nil()));
    return new QualifiedName(path, "#bindings-rewrite");
  }

  private static QualifiedName toQualifiedName(LibraryName libraryName) {
    var namespace = cons(libraryName.namespace(), nil());
    return new QualifiedName(namespace, libraryName.name());
  }

  /**
   * Finds the package the provided module belongs to.
   *
   * @param packageRepository repository to work on
   * @param file the module to find the package of
   * @return {@code module}'s package, if exists
   */
  static Optional<Package<TruffleFile>> getPackageOf(
      DefaultPackageRepository packageRepository, TruffleFile file) {
    try {
      if (file != null) {
        file = file.getCanonicalFile();
        for (var pkg : packageRepository.getLoadedPackagesJava()) {
          if (file.startsWith(pkg.root().getCanonicalFile())) {
            return Optional.of(pkg);
          }
        }
      }
    } catch (IOException e) {
      LOG.log(Level.WARNING, null, e);
    }
    return Optional.empty();
  }
}

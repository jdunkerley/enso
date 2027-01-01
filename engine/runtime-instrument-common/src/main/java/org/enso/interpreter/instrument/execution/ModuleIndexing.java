package org.enso.interpreter.instrument.execution;

import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.enso.compiler.core.IR;
import org.enso.interpreter.runtime.Module;

/** What the client knows of each module's suggestions, and what it still has to be told. */
public final class ModuleIndexing {

  /* Note [An Analysis Goes From What Was Sent To What Is There]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * After each compilation an `AnalyzeModuleJob` in the background tells the client how the
   * suggestions of the module have changed. Edits come faster than the analyses, so several can
   * be waiting. Each used to carry the two versions it was to compare, the one before its edit and
   * the one after, and was thrown away if another analysis had come first. The changes of that edit
   * were then never sent: the documentation or signature of a function stayed the old one in the
   * component browser (#1167).
   *
   * So an analysis carries no versions. It compares the version that was sent last with the one
   * compiled last, whatever lies between, and does nothing if they are the same: then an analysis
   * before it has already sent its edit.
   */

  /**
   * A compiled version of a module.
   *
   * @param ir what the compiler made
   * @param source the text it was made from
   */
  public record Version(IR ir, CharSequence source) {}

  /**
   * The changes the client is to be told of.
   *
   * @param sent the version it knows, or {@code null}
   * @param compiled the version of now
   */
  public record Changes(Version sent, Version compiled) {}

  private final ConcurrentMap<Module, Changes> modules = new ConcurrentHashMap<>();

  private ModuleIndexing() {}

  public static ModuleIndexing createInstance() {
    return new ModuleIndexing();
  }

  /** Notes that a module has been compiled. */
  public void moduleCompiled(Module module, IR ir, CharSequence source) {
    var compiled = new Version(ir, source);
    modules.compute(
        module, (key, known) -> new Changes(known == null ? null : known.sent(), compiled));
  }

  /** Notes a module of a library, which does not change once it is known. */
  public void libraryModuleFound(Module module, IR ir, CharSequence source) {
    modules.computeIfAbsent(module, key -> new Changes(null, new Version(ir, source)));
  }

  /**
   * Finds what the client is still to be told of a module.
   *
   * @return the changes, or empty if it knows the module as it is
   */
  public Optional<Changes> findChanges(Module module) {
    return Optional.ofNullable(modules.get(module))
        .filter(changes -> changes.sent() != changes.compiled());
  }

  /**
   * Notes that the client is told of changes. If it was told of others meanwhile, nothing is noted,
   * and these must not be sent.
   *
   * @return whether they can be sent
   */
  public boolean markAsSent(Module module, Changes changes) {
    var isNoted = new AtomicBoolean(false);
    modules.computeIfPresent(
        module,
        (key, known) -> {
          if (known.sent() != changes.sent()) {
            return known;
          }
          isNoted.set(true);
          return new Changes(changes.compiled(), known.compiled());
        });
    return isNoted.get();
  }

  /** Forgets what the client knows of a module. */
  public void markIndexAsDirty(Module module) {
    modules.remove(module);
  }
}

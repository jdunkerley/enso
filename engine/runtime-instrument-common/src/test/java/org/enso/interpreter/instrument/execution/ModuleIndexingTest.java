package org.enso.interpreter.instrument.execution;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Optional;
import org.enso.compiler.core.EnsoParser;
import org.enso.interpreter.runtime.Module;
import org.enso.pkg.QualifiedName;
import org.junit.Test;

/** Note [An Analysis Goes From What Was Sent To What Is There] in ModuleIndexing. */
public class ModuleIndexingTest {
  private final ModuleIndexing indexing = ModuleIndexing.createInstance();
  private final Module module = Module.empty(QualifiedName.fromString("local.Test.Main"), null);

  private void compile(String code) {
    indexing.moduleCompiled(module, EnsoParser.compile(code), code);
  }

  private static String textOf(ModuleIndexing.Version version) {
    return version.source().toString();
  }

  @Test
  public void nothingIsKnownOfAModuleThatWasNotCompiled() {
    assertEquals(Optional.empty(), indexing.findChanges(module));
  }

  @Test
  public void theFirstOfTwoWaitingAnalysesSendsBothEdits() {
    compile("a = 1");
    var first = indexing.findChanges(module).get();
    assertNull(first.sent());
    assertTrue(indexing.markAsSent(module, first));

    compile("a = 2");
    compile("a = 3");
    var both = indexing.findChanges(module).get();
    assertEquals("a = 1", textOf(both.sent()));
    assertEquals("a = 3", textOf(both.compiled()));
    assertTrue(indexing.markAsSent(module, both));
    assertEquals("The second has nothing to send", Optional.empty(), indexing.findChanges(module));
  }

  @Test
  public void aCompilationDuringAnAnalysisIsStillToBeSent() {
    compile("a = 1");
    var changes = indexing.findChanges(module).get();
    compile("a = 2");
    assertTrue(indexing.markAsSent(module, changes));

    var next = indexing.findChanges(module).get();
    assertEquals("a = 1", textOf(next.sent()));
    assertEquals("a = 2", textOf(next.compiled()));
  }

  @Test
  public void changesAreNotSentTwice() {
    compile("a = 1");
    var changes = indexing.findChanges(module).get();
    assertTrue(indexing.markAsSent(module, changes));
    assertFalse(indexing.markAsSent(module, changes));
  }

  @Test
  public void aForgottenModuleIsSentAsANewOne() {
    compile("a = 1");
    var changes = indexing.findChanges(module).get();
    indexing.markIndexAsDirty(module);
    assertFalse(indexing.markAsSent(module, changes));
    compile("a = 1");
    assertNull(indexing.findChanges(module).get().sent());
  }
}

package org.enso.interpreter.runtime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.enso.interpreter.runtime.state.WriteLog;
import org.enso.test.utils.ContextUtils;
import org.junit.ClassRule;
import org.junit.Test;

/** What a program writes is not mixed up with what the next one does, of another context maybe. */
public class WriteLogOfTaskTest {
  @ClassRule public static final ContextUtils ctx = ContextUtils.createDefault();

  @Test
  public void eachGuestTaskHasALogOfItsOwn() throws Exception {
    var context = ctx.ensoContext();
    var threads = context.getThreadManager();
    var written =
        threads
            .submit(
                (Supplier<WriteLog>)
                    () -> {
                      context.getWriteLog().nodeStarts();
                      context.getWriteLog().asked(true);
                      return context.getWriteLog();
                    })
            .get();
    threads
        .submit(
            (Supplier<WriteLog>)
                () -> {
                  context.getWriteLog().nodeStarts();
                  return null;
                })
        .get();
    assertNull("Not known", written.hasWritten());
  }

  @Test
  public void aThreadOfItsOwnCanWriteForAnyTask() throws Exception {
    var context = ctx.ensoContext();
    var log =
        context
            .getThreadManager()
            .submit(
                (Supplier<WriteLog>)
                    () -> {
                      var ofTask = context.getWriteLog();
                      ofTask.nodeStarts();
                      CompletableFuture.runAsync(() -> context.getWriteLog().asked(false)).join();
                      assertEquals(false, ofTask.hasWritten());
                      CompletableFuture.runAsync(() -> context.getWriteLog().asked(true)).join();
                      return ofTask;
                    })
            .get();
    assertNull("Not known", log.hasWritten());
  }
}

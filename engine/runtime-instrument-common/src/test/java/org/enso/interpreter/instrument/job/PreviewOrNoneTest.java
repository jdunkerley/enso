package org.enso.interpreter.instrument.job;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.util.concurrent.ExecutionException;
import org.enso.interpreter.runtime.control.ThreadInterruptedException;
import org.junit.Test;
import scala.Option;

/** A warning preview that fails is left out, but an interrupt goes on (round 3, item 4). */
public class PreviewOrNoneTest {

  @SuppressWarnings("unchecked")
  private static <E extends Throwable> RuntimeException sneaky(Throwable e) throws E {
    throw (E) e;
  }

  @Test
  public void aPreviewIsKept() {
    assertEquals(Option.apply("w"), ProgramExecutionSupport.previewOrNoneFor(() -> "w"));
  }

  @Test
  public void aFailedPreviewIsLeftOut() {
    assertEquals(
        Option.empty(),
        ProgramExecutionSupport.previewOrNoneFor(
            () -> {
              throw sneaky(new ExecutionException(new IllegalStateException("failed")));
            }));
  }

  @Test
  public void anInterruptOfThePreviewGoesOn() {
    assertThrows(
        ThreadInterruptedException.class,
        () ->
            ProgramExecutionSupport.previewOrNoneFor(
                () -> {
                  throw sneaky(new ExecutionException(new ThreadInterruptedException()));
                }));
  }
}

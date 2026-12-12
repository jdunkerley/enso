package org.enso.interpreter.service;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.util.UUID;
import org.enso.interpreter.instrument.profiling.ExecutionTime;
import org.enso.interpreter.instrument.profiling.ProfilingInfo;
import org.enso.interpreter.runtime.control.ThreadInterruptedException;
import org.enso.interpreter.service.ExecutionService.ExpressionValue;
import org.junit.Test;

/** The description of a sampled value (Note [A Sampled Value Is Described After The Program]). */
public class CallSampleRunTest {

  private static ExpressionValue value() {
    return new ExpressionValue(
        UUID.randomUUID(),
        42L,
        null,
        null,
        null,
        null,
        new ProfilingInfo[] {ExecutionTime.empty()},
        false,
        -1.0,
        null);
  }

  @Test
  public void aDescriptionIsUsedWhenItSucceeds() {
    assertEquals(
        "full",
        CallSampleRun.describeOne((v, t) -> "full", v -> "minimal", value(), null, e -> {}));
  }

  // I8: every recorded body value gets an update
  @Test
  public void aFailedDescriptionGivesTheMinimalOne() {
    assertEquals(
        "minimal",
        CallSampleRun.describeOne(
            (v, t) -> {
              throw new IllegalStateException("cannot describe");
            },
            v -> "minimal",
            value(),
            null,
            e -> {}));
  }

  @Test
  public void aMissingDescriptionGivesTheMinimalOne() {
    assertEquals(
        "minimal",
        CallSampleRun.describeOne((v, t) -> null, v -> "minimal", value(), null, e -> {}));
  }

  @Test
  public void anInterruptGoesOn() {
    assertThrows(
        ThreadInterruptedException.class,
        () ->
            CallSampleRun.describeOne(
                (v, t) -> {
                  throw new ThreadInterruptedException();
                },
                v -> "minimal",
                value(),
                null,
                e -> {}));
  }
}

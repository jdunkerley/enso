package org.enso.interpreter.service;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.function.BiFunction;
import java.util.function.Function;
import java.util.function.Supplier;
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

  private static Object describe(
      BiFunction<ExpressionValue, Object, Object> describe,
      Function<ExpressionValue, Object> minimal,
      Supplier<ExpressionValue> typed) {
    return CallSampleRun.describeOne(
        describe, minimal, typed, CallSampleRunTest::value, null, e -> {});
  }

  private static Object describe(
      BiFunction<ExpressionValue, Object, Object> describe,
      Function<ExpressionValue, Object> minimal) {
    return describe(describe, minimal, CallSampleRunTest::value);
  }

  /** Throws a checked exception without declaring it, as Scala code can. */
  @SuppressWarnings("unchecked")
  private static <E extends Throwable> RuntimeException sneaky(Throwable e) throws E {
    throw (E) e;
  }

  @Test
  public void aDescriptionIsUsedWhenItSucceeds() {
    assertEquals("full", describe((v, t) -> "full", v -> "minimal"));
  }

  // I8: every recorded body value gets an update
  @Test
  public void aFailedDescriptionGivesTheMinimalOne() {
    assertEquals(
        "minimal",
        describe(
            (v, t) -> {
              throw new IllegalStateException("cannot describe");
            },
            v -> "minimal"));
  }

  @Test
  public void aMissingDescriptionGivesTheMinimalOne() {
    assertEquals("minimal", describe((v, t) -> null, v -> "minimal"));
  }

  @Test
  public void anInterruptGoesOn() {
    assertThrows(
        ThreadInterruptedException.class,
        () ->
            describe(
                (v, t) -> {
                  throw new ThreadInterruptedException();
                },
                v -> "minimal"));
  }

  // round 2, item 5: the type lookup is part of the guarded description
  @Test
  public void aFailedTypeLookupGivesTheMinimalOneWithoutType() {
    assertEquals(
        "minimal",
        describe(
            (v, t) -> "full",
            v -> "minimal",
            () -> {
              throw new IllegalStateException("no type");
            }));
  }

  // round 2, item 5: a checked failure (the ExecutionException of a future's get) is guarded too
  @Test
  public void aCheckedFailureGivesTheMinimalOne() {
    assertEquals(
        "minimal",
        describe(
            (v, t) -> {
              throw sneaky(new ExecutionException(new IllegalStateException("failed")));
            },
            v -> "minimal"));
  }

  @Test
  public void anInterruptInsideAnExecutionExceptionGoesOn() {
    assertThrows(
        ThreadInterruptedException.class,
        () ->
            describe(
                (v, t) -> {
                  throw sneaky(new ExecutionException(new ThreadInterruptedException()));
                },
                v -> "minimal"));
  }

  @Test
  public void anInterruptedExceptionGoesOn() {
    assertThrows(
        ThreadInterruptedException.class,
        () ->
            describe(
                (v, t) -> {
                  throw sneaky(new InterruptedException());
                },
                v -> "minimal"));
    // the flag is kept for the code after the description
    assertEquals(true, Thread.interrupted());
  }
}

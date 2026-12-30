package org.enso.interpreter.test.instrument;

import static org.junit.Assert.assertEquals;

import com.oracle.truffle.api.interop.TruffleObject;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;
import org.enso.common.MethodNames;
import org.enso.interpreter.runtime.instrument.Timer;
import org.enso.interpreter.test.Metadata;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.proxy.ProxyExecutable;
import org.junit.ClassRule;
import org.junit.Test;

/** The execution times the id instrument reports, with a clock that only the program moves. */
public class IdExecutionTimeTest {
  @ClassRule public static final ContextUtils ctxRule = ContextUtils.createDefault();

  @Test
  public void aCall() throws Exception {
    var code =
        """
        run tick n =
            result = tick n
            result
        """;
    assertEquals(List.of(5L), timesOf(code, "tick n", 5));
  }

  // only the first call of the entered function is reported
  @Test
  public void aRecursiveEnteredFunction() throws Exception {
    var code =
        """
        run tick n =
            tick 1
            if n == 0 then 0 else
                rest = run tick n-1
                rest + 1
        """;
    // the time was wrong in every other depth
    assertEquals(List.of(2L), timesOf(code, "run tick n-1", 2));
    assertEquals(List.of(3L), timesOf(code, "run tick n-1", 3));
  }

  // every call is in the entered function's first call; the innermost is reported first
  @Test
  public void aRecursiveFunctionInTheEnteredFunction() throws Exception {
    var code =
        """
        run tick n =
            go n =
                tick 1
                if n == 0 then 0 else
                    rest = go n-1
                    rest + 1
            result = go n
            result
        """;
    assertEquals(List.of(1L, 2L, 3L), timesOf(code, "go n-1", 3));
  }

  @Test
  public void theFirstCallOfAFunctionWithAWarning() throws Exception {
    var code =
        """
        from Standard.Base import all

        run tick n =
            f = Warning.attach "warn" (x-> tick x)
            result = f n
            result
        """;
    assertEquals(List.of(5L), timesOf(code, "f n", 5));
  }

  @Test
  public void theFirstMethodCallOnAValueWithAWarning() throws Exception {
    var code =
        """
        from Standard.Base import all

        type Cell
            Value tick

            wait self n =
                callback = self.tick
                callback n

        run tick n =
            cell = Warning.attach "warn" (Cell.Value tick)
            result = cell.wait n
            result
        """;
    assertEquals(List.of(5L), timesOf(code, "cell.wait n", 5));
  }

  /**
   * Runs {@code run} of a program and returns the reported times of an expression.
   *
   * @param rawCode the program; its function {@code run} takes a function that moves the clock by
   *     its argument, and a number
   * @param expression the expression, at its last occurrence
   * @param argument the number
   */
  private static List<Long> timesOf(String rawCode, String expression, int argument)
      throws Exception {
    var metadata = new Metadata("");
    var id = metadata.addItem(rawCode.lastIndexOf(expression), expression.length(), null);
    var source =
        Source.newBuilder("enso", metadata.appendToCode(rawCode), "IdExecutionTime.enso").build();
    var module = ctxRule.eval(source);
    var run = module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, "run");
    var function =
        (org.enso.interpreter.runtime.callable.function.Function) ctxRule.unwrapValue(run);
    var service =
        ctxRule
            .getEngine()
            .getInstruments()
            .get(IdExecutionService.INSTRUMENT_ID)
            .lookup(IdExecutionService.class);
    // far from zero, so that a time counted from zero shows
    var clock = new Clock(1_000_000);
    var times = new ArrayList<Long>();
    var binding =
        service.bind(
            (TruffleObject) ctxRule.unwrapValue(module),
            function.getCallTarget(),
            new TimeCallbacks(id, times),
            clock);
    try {
      ProxyExecutable tick = (args) -> clock.advance(args[0].asLong());
      run.execute(tick, argument);
    } finally {
      binding.dispose();
    }
    return times;
  }

  private static final class Clock implements Timer {
    private long now;

    Clock(long now) {
      this.now = now;
    }

    @Override
    public long getTime() {
      return now;
    }

    long advance(long by) {
      now += by;
      return by;
    }
  }

  private record TimeCallbacks(UUID id, List<Long> times) implements IdExecutionService.Callbacks {
    @Override
    public Object findCachedResult(IdExecutionService.Info info) {
      return null;
    }

    @Override
    public void updateCachedResult(IdExecutionService.Info info) {
      if (id.equals(info.getId())) {
        times.add(info.getElapsedTime());
      }
    }

    @Override
    public Object onFunctionReturn(IdExecutionService.Info info) {
      return null;
    }

    @Override
    public Object getExecutionEnvironment(IdExecutionService.Info info) {
      return null;
    }

    @Override
    public void updateLocalExecutionEnvironment(
        UUID uuid, Predicate<Object> shouldUpdate, Function<Object, Object> onSuccess) {}
  }
}

package org.enso.interpreter.test.instrument;

import static org.hamcrest.MatcherAssert.assertThat;
import static org.hamcrest.Matchers.instanceOf;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import com.oracle.truffle.api.frame.VirtualFrame;
import com.oracle.truffle.api.instrumentation.EventBinding;
import com.oracle.truffle.api.instrumentation.StandardTags;
import com.oracle.truffle.api.interop.InteropException;
import com.oracle.truffle.api.interop.InteropLibrary;
import com.oracle.truffle.api.interop.TruffleObject;
import com.oracle.truffle.api.nodes.RootNode;
import com.oracle.truffle.api.source.SourceSection;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;
import org.enso.common.MethodNames;
import org.enso.interpreter.runtime.control.ThreadInterruptedException;
import org.enso.interpreter.runtime.instrument.Timer;
import org.enso.interpreter.test.Metadata;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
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

  // Note [An Identified Tail Call Runs In Place] in the instrument: the first call of `go` makes
  // the tail call in place, the others leave the expression with nothing reported
  @Test
  public void aDeepTailRecursion() throws Exception {
    var program =
        new Program(
            """
            run tick n =
                go n =
                    tick 1
                    if n == 0 then 0 else
                        @Tail_Call go n-1
                result = go n
                result
            """,
            "@Tail_Call go n-1");
    var callbacks = new TimeCallbacks(program.id);
    var clock = new Clock();
    var most = new AtomicInteger();
    var binding = program.bind(callbacks, clock);
    try {
      ProxyExecutable tick =
          (args) -> {
            most.accumulateAndGet(enteredExpressions(binding.getElement()), Math::max);
            return clock.advance(args[0].asLong());
          };
      program.run.execute(tick, 2000);
    } finally {
      binding.dispose();
    }
    assertEquals(List.of(2000L), callbacks.times);
    assertTrue("Most entered expressions at once: " + most, most.get() <= 3);
    assertEquals(0, enteredExpressions(binding.getElement()));
  }

  @Test
  public void anInterruptedRunLeavesNothing() throws Exception {
    var threads = ctxRule.ensoContext().getThreadManager();
    var program =
        new Program(
            """
            spin n = @Tail_Call spin n+1

            run n =
                result = if n == 0 then n else spin n
                result
            """,
            "if n == 0 then n else spin n");
    var function = (TruffleObject) ctxRule.unwrapValue(program.run);
    var left = new ArrayList<WeakReference<?>>();
    for (var i = 0; i < 3; i++) {
      var callbacks = new TimeCallbacks(program.id);
      var binding = program.bind(callbacks, new Clock());
      var run = threads.submit((Supplier<Object>) () -> execute(function, 1L));
      assertTrue("The run is going on", callbacks.entered.await(60, TimeUnit.SECONDS));
      threads.interruptThreads();
      var failure = assertThrows(ExecutionException.class, () -> run.get(60, TimeUnit.SECONDS));
      assertThat(failure.getCause(), instanceOf(ThreadInterruptedException.class));
      binding.dispose();
      assertEquals(0, enteredExpressions(binding.getElement()));
      left.add(new WeakReference<>(callbacks));
    }
    // the next run, on the same worker
    var callbacks = new TimeCallbacks(program.id);
    var binding = program.bind(callbacks, new Clock());
    threads.submit((Supplier<Object>) () -> execute(function, 0L)).get(60, TimeUnit.SECONDS);
    binding.dispose();
    assertEquals(List.of(0L), callbacks.times);
    for (var ref : left) {
      for (var i = 0; i < 100 && ref.get() != null; i++) {
        System.gc();
        Thread.sleep(20);
      }
      assertNull("Nothing holds the callbacks of an interrupted run", ref.get());
    }
  }

  // Truffle prepares the root nodes of every language for the tags an instrument asks for, and
  // those
  // of Python throw for a tag that Python does not provide: a node that called Python failed.
  @Test
  public void rootNodesOfOtherLanguagesAreAskedForStandardTagsOnly() throws Exception {
    var program =
        new Program(
            """
            run tick n =
                result = tick n
                result
            """,
            "tick n");
    var foreign = new ForeignRoot();
    var clock = new Clock();
    ProxyExecutable tick =
        (args) -> {
          foreign.getCallTarget().call();
          return clock.advance(args[0].asLong());
        };

    var callbacks = new TimeCallbacks(program.id);
    // the root node is first seen in the first run, and there already in the second
    for (var i = 0; i < 2; i++) {
      var binding = program.bind(callbacks, clock);
      try {
        program.run.execute(tick, 5);
      } finally {
        binding.dispose();
      }
    }
    assertEquals(List.of(5L, 5L), callbacks.times);

    var counters = new IdExecutionService.Counters(new int[0], new int[0], null);
    var session =
        program.service.openSamplingSession(
            program.module, program.function.getCallTarget(), clock, List.of(), counters);
    try {
      assertTrue(session.start(callbacks));
      program.run.execute(tick, 5);
      session.stop();
    } finally {
      session.close();
    }
    assertEquals(List.of(5L, 5L, 5L), callbacks.times);
    assertTrue("The root node was prepared", foreign.asked.contains(StandardTags.CallTag.class));
  }

  /** As the root nodes of Python, it refuses a tag that its language does not provide. */
  private static final class ForeignRoot extends RootNode {
    final Set<Class<?>> asked = new HashSet<>();
    private final SourceSection section =
        com.oracle.truffle.api.source.Source.newBuilder("foreign", "42", "foreign")
            .build()
            .createSection(1);

    ForeignRoot() {
      super(ctxRule.ensoContext().getLanguage());
    }

    @Override
    public Object execute(VirtualFrame frame) {
      return 42L;
    }

    @Override
    public SourceSection getSourceSection() {
      return section;
    }

    @Override
    protected void prepareForInstrumentation(Set<Class<?>> tags) {
      for (var tag : tags) {
        if (tag.getEnclosingClass() != StandardTags.class) {
          throw new IllegalArgumentException("Invalid tag specified: " + tag.getName());
        }
      }
      asked.addAll(tags);
    }
  }

  // Truffle tells no event node of a ThreadDeath, which cancels a context
  @Test
  @SuppressWarnings("removal")
  public void aStoppedSessionKeepsNothingOfACancelledRun() throws Exception {
    var program =
        new Program(
            """
            wait tick n = tick n

            run tick n =
                result = wait tick n
                result
            """,
            "wait tick n");
    var counters = new IdExecutionService.Counters(new int[0], new int[0], null);
    var clock = new Clock();
    var session =
        program.service.openSamplingSession(
            program.module, program.function.getCallTarget(), clock, List.of(), counters);
    var factory = fieldOf(session, "factory");
    try {
      var cancelled =
          new TimeCallbacks(program.id) {
            // called while the expression is evaluated, before the call it makes
            @Override
            public Object onFunctionReturn(IdExecutionService.Info info) {
              throw new ThreadDeath();
            }
          };
      assertTrue(session.start(cancelled));
      assertThrows(ThreadDeath.class, () -> execute(program.function, 1L, 1L));
      assertEquals(1, enteredExpressions(factory));
      session.stop();
      assertEquals(0, enteredExpressions(factory));

      var next = new TimeCallbacks(program.id);
      assertTrue(session.start(next));
      ProxyExecutable tick = (args) -> clock.advance(args[0].asLong());
      program.run.execute(tick, 5);
      session.stop();
      assertEquals(List.of(5L), next.times);
    } finally {
      session.close();
    }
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
    var program = new Program(rawCode, expression);
    var callbacks = new TimeCallbacks(program.id);
    var clock = new Clock();
    var binding = program.bind(callbacks, clock);
    try {
      ProxyExecutable tick = (args) -> clock.advance(args[0].asLong());
      program.run.execute(tick, argument);
    } finally {
      binding.dispose();
    }
    assertEquals(0, enteredExpressions(binding.getElement()));
    return callbacks.times;
  }

  /** How many expressions a binding holds as entered, on all threads. */
  private static int enteredExpressions(Object factory) {
    var stacks = (Map<?, ?>) fieldOf(factory, "entered");
    return stacks.values().stream().mapToInt(stack -> ((Collection<?>) stack).size()).sum();
  }

  private static Object fieldOf(Object object, String name) {
    try {
      var field = object.getClass().getDeclaredField(name);
      field.setAccessible(true);
      return field.get(object);
    } catch (ReflectiveOperationException ex) {
      throw new AssertionError(ex);
    }
  }

  private static Object execute(TruffleObject function, Object... arguments) {
    try {
      return InteropLibrary.getUncached().execute(function, arguments);
    } catch (InteropException ex) {
      throw new AssertionError(ex);
    }
  }

  /** A program with an id on one expression, at its last occurrence. */
  private static final class Program {
    final UUID id;
    final TruffleObject module;
    final Value run;
    final org.enso.interpreter.runtime.callable.function.Function function;
    final IdExecutionService service =
        ctxRule
            .getEngine()
            .getInstruments()
            .get(IdExecutionService.INSTRUMENT_ID)
            .lookup(IdExecutionService.class);

    Program(String rawCode, String expression) throws Exception {
      var metadata = new Metadata("");
      id = metadata.addItem(rawCode.lastIndexOf(expression), expression.length(), null);
      var code = metadata.appendToCode(rawCode);
      var value = ctxRule.eval(Source.newBuilder("enso", code, "IdExecutionTime.enso").build());
      module = (TruffleObject) ctxRule.unwrapValue(value);
      run = value.invokeMember(MethodNames.Module.EVAL_EXPRESSION, "run");
      function = (org.enso.interpreter.runtime.callable.function.Function) ctxRule.unwrapValue(run);
    }

    EventBinding<?> bind(TimeCallbacks callbacks, Clock clock) {
      return service.bind(module, function.getCallTarget(), callbacks, clock);
    }
  }

  /**
   * It starts far from zero, so that a time counted from zero shows, and below it, as {@link
   * System#nanoTime()} may.
   */
  private static final class Clock implements Timer {
    private long now = -1_000_000;

    @Override
    public long getTime() {
      return now;
    }

    long advance(long by) {
      now += by;
      return by;
    }
  }

  private static class TimeCallbacks implements IdExecutionService.Callbacks {
    final List<Long> times = new ArrayList<>();
    final CountDownLatch entered = new CountDownLatch(1);
    private final UUID id;

    TimeCallbacks(UUID id) {
      this.id = id;
    }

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

    // asked for when an expression is entered
    @Override
    public Object getExecutionEnvironment(IdExecutionService.Info info) {
      entered.countDown();
      return null;
    }

    @Override
    public void updateLocalExecutionEnvironment(
        UUID uuid, Predicate<Object> shouldUpdate, Function<Object, Object> onSuccess) {}
  }
}

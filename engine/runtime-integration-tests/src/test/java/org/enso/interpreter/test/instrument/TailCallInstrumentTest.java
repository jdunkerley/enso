package org.enso.interpreter.test.instrument;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import com.oracle.truffle.api.instrumentation.EventBinding;
import com.oracle.truffle.api.interop.TruffleObject;
import java.util.ArrayList;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import java.util.function.Predicate;
import org.enso.common.MethodNames;
import org.enso.interpreter.runtime.instrument.Timer;
import org.enso.interpreter.test.Metadata;
import org.enso.polyglot.debugger.IdExecutionService;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.graalvm.polyglot.proxy.ProxyExecutable;
import org.junit.After;
import org.junit.Before;
import org.junit.ClassRule;
import org.junit.Test;

/**
 * An identified tail call seen by the id instrument alone, with the callbacks of the test. See also
 * {@code RuntimeTailCallTest}, which runs whole contexts.
 */
public class TailCallInstrumentTest {
  @ClassRule public static final ContextUtils ctxRule = ContextUtils.createDefault();

  private static final String CALL = "@Tail_Call work callback";

  private Value module;
  private Value run;
  private IdExecutionService service;

  @Before
  public void initModule() throws Exception {
    var rawCode =
        """
        work callback = callback 1

        run callback =
            @Tail_Call work callback
        """;
    var metadata = new Metadata("");
    metadata.addItem(rawCode.indexOf(CALL), CALL.length(), null);
    var code = metadata.appendToCode(rawCode);
    module = ctxRule.eval(Source.newBuilder("enso", code, "TailCallInstrument.enso").build());
    run = module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, "run");
    service =
        ctxRule
            .getEngine()
            .getInstruments()
            .get(IdExecutionService.INSTRUMENT_ID)
            .lookup(IdExecutionService.class);
  }

  @After
  public void disposeModule() {
    module = null;
    run = null;
    service = null;
  }

  // the second thread comes to the tail call while the first is in the callee
  @Test
  public void twoThreadsAtTheSameTailCall() throws Exception {
    var callbacks = new TestCallbacks();
    var calls = new AtomicInteger();
    var firstInCallee = new CountDownLatch(1);
    var bothInCallee = new CyclicBarrier(2);
    var executor = Executors.newFixedThreadPool(2);
    var binding = bind(callbacks);
    try {
      var results = new ArrayList<Future<Integer>>();
      for (var value : new int[] {10, 20}) {
        ProxyExecutable callback =
            (args) -> {
              calls.incrementAndGet();
              firstInCallee.countDown();
              try {
                bothInCallee.await(60, TimeUnit.SECONDS);
              } catch (Exception ex) {
                throw new IllegalStateException(ex);
              }
              return value;
            };
        results.add(executor.submit(() -> run.execute(callback).asInt()));
        assertTrue("The first call is made", firstInCallee.await(60, TimeUnit.SECONDS));
      }
      assertEquals(10, results.get(0).get().intValue());
      assertEquals(20, results.get(1).get().intValue());
    } finally {
      binding.dispose();
      executor.shutdownNow();
    }
    assertEquals("Each thread makes its call once", 2, calls.get());
    assertEquals("Each value is reported", Set.of(10L, 20L), callbacks.reported);
  }

  // the runs of two contexts that show the same function: the binding of each sees both
  @Test
  public void twoBindingsAtTheSameTailCall() {
    var first = new TestCallbacks();
    var second = new TestCallbacks();
    var calls = new AtomicInteger();
    var firstBinding = bind(first);
    var secondBinding = bind(second);
    try {
      ProxyExecutable callback = (args) -> 10 * calls.incrementAndGet();
      assertEquals(10, run.execute(callback).asInt());
    } finally {
      firstBinding.dispose();
      secondBinding.dispose();
    }
    assertEquals(1, calls.get());
    assertEquals(Set.of(10L), first.reported);
    assertEquals(Set.of(10L), second.reported);
  }

  @Test
  public void aFailureToReportDoesNotRepeatTheCall() {
    var callbacks =
        new TestCallbacks() {
          @Override
          public void updateCachedResult(IdExecutionService.Info info) {
            super.updateCachedResult(info);
            throw new IllegalStateException("cannot report");
          }
        };
    var calls = new AtomicInteger();
    var binding = bind(callbacks);
    try {
      ProxyExecutable callback = (args) -> 10 * calls.incrementAndGet();
      assertEquals(10, run.execute(callback).asInt());
    } finally {
      binding.dispose();
    }
    assertEquals(1, calls.get());
    assertEquals(Set.of(10L), callbacks.reported);
  }

  private EventBinding<?> bind(TestCallbacks callbacks) {
    var function =
        (org.enso.interpreter.runtime.callable.function.Function) ctxRule.unwrapValue(run);
    return service.bind(
        (TruffleObject) ctxRule.unwrapValue(module),
        function.getCallTarget(),
        callbacks,
        new Timer.Disabled());
  }

  private static class TestCallbacks implements IdExecutionService.Callbacks {
    final Set<Object> reported = ConcurrentHashMap.newKeySet();

    @Override
    public Object findCachedResult(IdExecutionService.Info info) {
      return null;
    }

    @Override
    public void updateCachedResult(IdExecutionService.Info info) {
      var result = info.getResult();
      reported.add(result instanceof Number number ? number.longValue() : result);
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

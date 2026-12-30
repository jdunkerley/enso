package org.enso.interpreter.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import com.oracle.truffle.api.Truffle;
import com.oracle.truffle.api.frame.FrameDescriptor;
import com.oracle.truffle.api.interop.InteropLibrary;
import java.util.Set;
import java.util.TreeSet;
import org.enso.common.MethodNames;
import org.enso.common.RuntimeOptions;
import org.enso.interpreter.node.callable.dispatch.LoopingCallOptimiserNodeGen;
import org.enso.interpreter.runtime.callable.function.Function;
import org.enso.interpreter.runtime.warning.WarningsLibrary;
import org.enso.interpreter.runtime.warning.WithWarnings;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Value;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;

/** The warnings of functions reached by tail calls: every hop's have to be on the result (#979). */
public class TailCallWarningsTest {
  private static final int LIMIT = 10;

  @ClassRule
  public static final ContextUtils ctxRule =
      ContextUtils.newBuilder()
          .withModifiedContext(
              bldr -> bldr.option(RuntimeOptions.WARNINGS_LIMIT, Integer.toString(LIMIT)))
          .build();

  private static Value module;

  @BeforeClass
  public static void initModule() {
    module =
        ctxRule.eval(
            "enso",
            """
            from Standard.Base import all

            apply h x = @Tail_Call h x

            warned msg fn = Warning.attach msg fn

            texts value = Warning.get_all value . map (w-> w.value.to_text) . to_vector

            one_hop =
                f = warned "f" (x-> x * 2)
                [1].map (item-> @Tail_Call f item)

            two_hops =
                f = warned "f" (x-> x * 2)
                [1].map (i-> @Tail_Call apply (item-> @Tail_Call f item) i)

            three_warned_hops x =
                h = warned "h" (x-> x * 2)
                g = warned "g" (x-> @Tail_Call h x+1)
                f = warned "f" (x-> @Tail_Call g x+1)
                @Tail_Call f x

            warned_result x =
                g = warned "g" (x-> Warning.attach "result" x*2)
                f = warned "f" (x-> @Tail_Call g x+1)
                @Tail_Call f x

            failing x =
                g = warned "g" (x-> Error.throw "failed "+x.to_text)
                f = warned "f" (x-> @Tail_Call g x+1)
                @Tail_Call f x

            many prefix value n = if n == 0 then value else
                many prefix (warned prefix+n.to_text value) n-1

            many_everywhere x =
                g = many "g" (x-> many "result" x*2 3) 4
                f = many "f" (x-> @Tail_Call g x+1) 5
                @Tail_Call f x

            same_warning n =
                loop step m = if m == 0 then "end" else
                    @Tail_Call step step m-1
                step = warned "same" (s-> m-> @Tail_Call loop s m)
                @Tail_Call loop step n

            new_warnings n =
                loop m = if m == 0 then "end" else
                    step = warned "w"+m.to_text (k-> @Tail_Call loop k)
                    @Tail_Call step m-1
                @Tail_Call loop n

            no_warnings n =
                loop m acc = if m == 0 then acc else
                    @Tail_Call loop m-1 acc+1
                @Tail_Call loop n 0

            call fn x =
                result = fn x
                result
            """);
  }

  @AfterClass
  public static void disposeModule() {
    module = null;
  }

  private static Value eval(String expression) {
    return module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, expression);
  }

  /** The texts of the warnings of an expression's value. */
  private static Set<String> warningsOf(String expression) {
    var texts = eval("texts (" + expression + ")");
    var result = new TreeSet<String>();
    for (var i = 0L; i < texts.getArraySize(); i++) {
      assertTrue("Each warning is there once", result.add(texts.getArrayElement(i).asString()));
    }
    return result;
  }

  @Test
  public void oneHop() {
    assertEquals(Set.of("f"), warningsOf("one_hop"));
  }

  @Test
  public void twoHops() {
    assertEquals(Set.of("f"), warningsOf("two_hops"));
    assertEquals(2, eval("two_hops.at 0").asInt());
  }

  @Test
  public void warningsOfEveryHop() {
    assertEquals(Set.of("f", "g", "h"), warningsOf("call three_warned_hops 1"));
    assertEquals(6, eval("call three_warned_hops 1").asInt());
  }

  @Test
  public void warningsOfTheHopsAndOfTheResult() {
    assertEquals(Set.of("f", "g", "result"), warningsOf("call warned_result 1"));
  }

  @Test
  public void anErrorTakesNoWarnings() {
    var result = eval("call failing 1");
    assertTrue("A dataflow error: " + result, result.isException());
    assertEquals("failed 2", eval("(call failing 1).catch").asString());
  }

  @Test
  public void aWarningMetInEveryIterationIsKeptOnce() {
    assertEquals(Set.of("same"), warningsOf("call same_warning 10000"));
  }

  @Test
  public void warningsUpToTheLimit() {
    assertEquals(LIMIT - 1, warningsOf("call new_warnings " + (LIMIT - 1)).size());
    assertFalse(eval("Warning.limit_reached (call new_warnings " + (LIMIT - 1) + ")").asBoolean());
  }

  @Test
  public void warningsOverTheLimit() {
    assertEquals(LIMIT, warningsOf("call new_warnings 1000").size());
    assertTrue(eval("Warning.limit_reached (call new_warnings 1000)").asBoolean());
  }

  @Test
  public void warningsOfTheHopsAndOfTheResultOverTheLimit() {
    var warnings = warningsOf("call many_everywhere 1");
    assertEquals(LIMIT, warnings.size());
    assertEquals(4, eval("call many_everywhere 1").asInt());
    assertTrue(eval("Warning.limit_reached (call many_everywhere 1)").asBoolean());
  }

  @Test
  public void noWarnings() {
    assertEquals(Set.of(), warningsOf("call no_warnings 100000"));
    assertFalse(ctxRule.unwrapValue(eval("call no_warnings 100000")) instanceof WithWarnings);
  }

  @Test
  public void warningsOfEveryHopInTheUncachedLoop() throws Exception {
    assertEquals(3, uncachedLoop("three_warned_hops", 1L));
    assertEquals(1, uncachedLoop("same_warning", 100L));
    assertEquals(LIMIT, uncachedLoop("new_warnings", 100L));
    assertEquals(0, uncachedLoop("no_warnings", 100L));
  }

  /** Runs a function in the uncached loop and counts the warnings of its value. */
  private static long uncachedLoop(String function, long argument) throws Exception {
    var fn = (Function) ctxRule.unwrapValue(eval("x-> @Tail_Call " + function + " x"));
    var frame =
        Truffle.getRuntime()
            .createMaterializedFrame(new Object[0], FrameDescriptor.newBuilder().build());
    var result =
        LoopingCallOptimiserNodeGen.getUncached()
            .executeDispatch(
                frame,
                fn,
                null,
                ctxRule.ensoContext().currentState(),
                new Object[] {argument},
                null);
    var warnings = WarningsLibrary.getUncached();
    return warnings.hasWarnings(result)
        ? InteropLibrary.getUncached().getHashSize(warnings.getWarnings(result, false))
        : 0;
  }
}

package org.enso.interpreter.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import com.oracle.truffle.api.Truffle;
import com.oracle.truffle.api.frame.FrameDescriptor;
import com.oracle.truffle.api.interop.InteropLibrary;
import java.util.ArrayList;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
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
  private static Value warnedFunction;
  private static Value textsOfValue;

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

            direct x =
                h = warned "h" (x-> x * 2)
                f = warned "f" (x-> @Tail_Call h x)
                f x

            direct_in_branch x =
                h = warned "h" (x-> x * 2)
                f = warned "f" (x-> @Tail_Call h x)
                if x == 1 then f x else 0

            type Cell
                Value v

                doubled self =
                    h = warned "h" (x-> x * 2)
                    @Tail_Call h self.v

                doubled_plainly self = @Tail_Call double self.v

            direct_method x =
                cell = warned "cell" (Cell.Value x)
                cell.doubled

            Cell.from (that:Integer) =
                h = warned "h" Cell.Value
                @Tail_Call h that

            direct_conversion x =
                number = warned "number" x
                Cell.from number

            symbol_and_self x =
                m = warned "m" (.doubled_plainly)
                cell = warned "cell" (Cell.Value x)
                @Tail_Call m cell

            chain x =
                k = warned "k" (x-> x * 2)
                h = warned "h" (x-> @Tail_Call k x)
                g = warned "g" (x-> h x)
                f = warned "f" (x-> g x)
                f x

            many_direct x =
                g = many "g" (x-> x * 2) 8
                f = many "f" (x-> @Tail_Call g x) 8
                f x

            hop_to_distinct f own x = @Tail_Call f own x

            shared_first_hop =
                warned "shared" (own-> x-> @Tail_Call own x)

            double x = x * 2

            is_one x = x == 1

            in_case x = case warned "c" x of
                1 -> @Tail_Call double x
                _ -> 0

            in_if x = if warned "c" x==1 then @Tail_Call double x else 0

            in_else x = if warned "c" x==2 then 0 else @Tail_Call double x

            in_if_without_else x = if warned "c" x==1 then @Tail_Call double x

            in_and x = (warned "c" x==1) && (@Tail_Call is_one x)

            in_or x = (warned "c" x==2) || (@Tail_Call is_one x)

            in_nested x =
                h = warned "h" double
                case warned "outer" x of
                    1 -> case warned "inner" x of
                        1 -> if warned "if" x==1 then @Tail_Call h x else 0
                        _ -> 0
                    _ -> 0

            in_a_fallthrough x = case warned "outer" x of
                2 -> 0
                _ -> if warned "if" x==1 then @Tail_Call double x else 0

            without_warnings x = case x of
                1 -> if x==1 then @Tail_Call double x else 0
                _ -> 0

            many_in_case x =
                h = many "h" double 8
                case many "c" x 8 of
                    1 -> @Tail_Call h x
                    _ -> 0

            loop_in_if go_on n = case n of
                0 -> "end"
                _ -> if go_on then @Tail_Call loop_in_if go_on n-1 else "stopped"

            catch_tail x =
                h = warned "h" (_-> @Tail_Call double x)
                Panic.catch Any (Panic.throw "boom") h

            catch_type_tail x =
                Panic.catch (warned "type" Any) (Panic.throw "boom") (_-> @Tail_Call double x)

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
    warnedFunction = eval("name-> warned name (x-> x * 2)");
    textsOfValue = eval("value-> texts value");
  }

  @AfterClass
  public static void disposeModule() {
    module = null;
    warnedFunction = null;
    textsOfValue = null;
  }

  private static Value eval(String expression) {
    return module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, expression);
  }

  /** The texts of the warnings of an expression's value. */
  private static Set<String> warningsOf(String expression) {
    return textsOf(eval("texts (" + expression + ")"));
  }

  private static Set<String> textsOf(Value texts) {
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

  // without @Tail_Call: the tail call of `f` leaves through the call `f x`, which has warnings too
  @Test
  public void aCallInTailPosition() {
    assertEquals(Set.of("f", "h"), warningsOf("call direct 1"));
    assertEquals(2, eval("call direct 1").asInt());
  }

  @Test
  public void aCallInABranch() {
    assertEquals(Set.of("f", "h"), warningsOf("call direct_in_branch 1"));
  }

  @Test
  public void aMethodOfAValueWithAWarning() {
    assertEquals(Set.of("cell", "h"), warningsOf("call direct_method 1"));
  }

  @Test
  public void aConversionOfAValueWithAWarning() {
    assertEquals(Set.of("number", "h"), warningsOf("call direct_conversion 1"));
  }

  // #1035
  @Test
  public void aMethodSymbolAndItsSelfArgument() {
    assertEquals(Set.of("m", "cell"), warningsOf("call symbol_and_self 1"));
  }

  @Test
  public void callsInTailPositionOfEachOther() {
    assertEquals(Set.of("f", "g", "h", "k"), warningsOf("call chain 1"));
  }

  @Test
  public void aCallInTailPositionOverTheLimit() {
    assertEquals(LIMIT, warningsOf("call many_direct 1").size());
    assertTrue(eval("Warning.limit_reached (call many_direct 1)").asBoolean());
  }

  // the branch leaves by a tail call, before `case` or `if` has a result to put the warnings on
  @Test
  public void aBranchOfACase() {
    assertEquals(Set.of("c"), warningsOf("call in_case 1"));
    assertEquals(2, eval("call in_case 1").asInt());
  }

  @Test
  public void aBranchOfAnIf() {
    assertEquals(Set.of("c"), warningsOf("call in_if 1"));
    assertEquals(2, eval("call in_if 1").asInt());
    assertEquals(Set.of("c"), warningsOf("call in_else 1"));
    assertEquals(Set.of("c"), warningsOf("call in_if_without_else 1"));
  }

  @Test
  public void theRightSideOfALogicalOperator() {
    assertEquals(Set.of("c"), warningsOf("call in_and 1"));
    assertEquals(Set.of("c"), warningsOf("call in_or 1"));
    assertTrue(eval("call in_or 1").asBoolean());
  }

  @Test
  public void nestedBranches() {
    assertEquals(Set.of("outer", "inner", "if", "h"), warningsOf("call in_nested 1"));
    assertEquals(Set.of("outer", "if"), warningsOf("call in_a_fallthrough 1"));
  }

  @Test
  public void aBranchWithoutAWarning() {
    assertFalse(ctxRule.unwrapValue(eval("call without_warnings 1")) instanceof WithWarnings);
  }

  @Test
  public void aBranchOverTheLimit() {
    assertEquals(LIMIT, warningsOf("call many_in_case 1").size());
    assertTrue(eval("Warning.limit_reached (call many_in_case 1)").asBoolean());
  }

  // the last iteration looks at nothing with a warning
  @Test
  public void aConditionWithAWarningInEveryIterationThatGoesOn() {
    assertEquals(Set.of("go on"), warningsOf("loop_in_if (warned 'go on' True) 10000"));
    assertEquals("end", eval("loop_in_if (warned 'go on' True) 10000").asString());
  }

  // Panic.catch calls its handler in tail position; it took the warnings off its arguments
  @Test
  public void aBuiltinThatEndsInATailCall() {
    assertEquals(Set.of("h"), warningsOf("call catch_tail 1"));
    assertEquals(2, eval("call catch_tail 1").asInt());
    assertEquals(Set.of("type"), warningsOf("call catch_type_tail 1"));
  }

  // both threads start from the warnings of the same function
  @Test
  public void twoThreadsDoNotSeeEachOthersWarnings() throws Exception {
    var hop = eval("f-> own-> x-> call (hop_to_distinct f own) x");
    var executor = Executors.newFixedThreadPool(2);
    try {
      for (var round = 0; round < 2000; round++) {
        var shared = eval("shared_first_hop");
        var start = new CyclicBarrier(2);
        var results = new ArrayList<Future<Set<String>>>();
        for (var name : new String[] {"a", "b"}) {
          var own = warnedFunction.execute(name);
          results.add(
              executor.submit(
                  () -> {
                    start.await();
                    return textsOf(textsOfValue.execute(hop.execute(shared, own, 1)));
                  }));
        }
        assertEquals("round " + round, Set.of("a", "shared"), results.get(0).get());
        assertEquals("round " + round, Set.of("b", "shared"), results.get(1).get());
      }
    } finally {
      executor.shutdownNow();
    }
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

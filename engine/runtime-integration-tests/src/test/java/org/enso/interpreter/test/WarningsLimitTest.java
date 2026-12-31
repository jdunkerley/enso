package org.enso.interpreter.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Set;
import java.util.TreeSet;
import org.enso.common.MethodNames;
import org.enso.common.RuntimeOptions;
import org.enso.test.utils.ContextUtils;
import org.graalvm.polyglot.Value;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;

/** A value made of several values with warnings has no more of them than the limit. */
public class WarningsLimitTest {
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
            from Standard.Base.Data.Vector import Map_Error

            type Pair_Of
                Value a b

            many prefix value n = if n == 0 then value else
                many prefix (Warning.attach prefix+n.to_text value) n-1

            texts value = Warning.get_all value . map (w-> w.value.to_text)

            innermost error = case error of
                Map_Error.Error _ inner -> innermost inner
                _ -> error

            wrapped_texts value =
                Warning.get_all value wrap_errors=True . map (w-> innermost w.value . to_text)

            two_numbers combine =
                old = many "old" 1 8
                new = many "new" 1 8
                combine old new

            add_warnings_of source value =
                f = Warning.set (x-> x) (Warning.get_all source)
                f value

            kind_of value = case value of
                _ : Vector -> 1
                _ -> 2

            tail_first old new =
                f = Warning.set (x-> x) (Warning.get_all old)
                g = Warning.set (x-> @Tail_Call f x) (Warning.get_all new)
                g 1
            """);
  }

  @AfterClass
  public static void disposeModule() {
    module = null;
  }

  private static Value eval(String expression) {
    return module.invokeMember(MethodNames.Module.EVAL_EXPRESSION, expression);
  }

  private static void assertLimited(String expression) {
    assertEquals(LIMIT, eval("(Warning.get_all (" + expression + ")).length").asInt());
    assertTrue(eval("Warning.limit_reached (" + expression + ")").asBoolean());
  }

  /** The texts of the warnings of an expression's value. */
  private static Set<String> warningsOf(String function, String expression) {
    var texts = eval(function + " (" + expression + ")");
    var result = new TreeSet<String>();
    for (var i = 0L; i < texts.getArraySize(); i++) {
      result.add(texts.getArrayElement(i).asString());
    }
    return result;
  }

  // Note [The Oldest Warnings Are Kept] in MergeWarningsNode: whatever way two values meet, all of
  // the eight older warnings are kept, and the two oldest of the newer ones
  private static final Set<String> OLDEST =
      Set.of("old8", "old7", "old6", "old5", "old4", "old3", "old2", "old1", "new8", "new7");

  private static void assertKeepsTheOldest(String combine) {
    assertEquals(combine, OLDEST, warningsOf("texts", "two_numbers (" + combine + ")"));
  }

  @Test
  public void theOldestAreKeptByAnOperator() {
    assertKeepsTheOldest("old-> new-> old + new");
    assertKeepsTheOldest("old-> new-> new + old");
    assertKeepsTheOldest("old-> new-> old == new");
    assertKeepsTheOldest("old-> new-> new == old");
  }

  @Test
  public void theOldestAreKeptByAnAtom() {
    assertKeepsTheOldest("old-> new-> Pair_Of.Value old new");
    assertKeepsTheOldest("old-> new-> Pair_Of.Value new old");
  }

  @Test
  public void theOldestAreKeptByABuiltin() {
    assertKeepsTheOldest("old-> new-> [1, 2, 3].slice old new");
    assertKeepsTheOldest("old-> new-> [1, 2, 3].slice new old");
  }

  @Test
  public void theOldestAreKeptByAVector() {
    assertKeepsTheOldest("old-> new-> [old, new]");
    assertKeepsTheOldest("old-> new-> [new, old]");
    assertKeepsTheOldest("old-> new-> [new, new, 1, old]");
  }

  @Test
  public void theOldestAreKeptByAVectorWithWarnings() {
    assertKeepsTheOldest("old-> new-> add_warnings_of old [new]");
    assertKeepsTheOldest("old-> new-> add_warnings_of new [old]");
  }

  @Test
  public void theOldestAreKeptByTailCalls() {
    assertKeepsTheOldest("old-> new-> tail_first old new");
    assertKeepsTheOldest("old-> new-> tail_first new old");
  }

  @Test
  public void theOldestAreKeptWhenWrapped() {
    assertEquals(OLDEST, warningsOf("wrapped_texts", "two_numbers (old-> new-> [new, old])"));
    assertEquals(OLDEST, warningsOf("wrapped_texts", "two_numbers (old-> new-> [old, new])"));
  }

  private static void assertKeepsTheOldestWrapped(String combine) {
    assertEquals(combine, OLDEST, warningsOf("wrapped_texts", "two_numbers (" + combine + ")"));
  }

  // a wrapped warning is made later than the one it wraps
  @Test
  public void theOldestAreKeptWhenWrappedTwice() {
    assertKeepsTheOldestWrapped("old-> new-> [[old], new]");
    assertKeepsTheOldestWrapped("old-> new-> [[new], old]");
    assertKeepsTheOldestWrapped("old-> new-> [new, [old]]");
    assertKeepsTheOldestWrapped("old-> new-> [old, [[new]]]");
  }

  @Test
  public void theOldestAreKeptWhenWrappedInAVectorWithWarnings() {
    assertKeepsTheOldestWrapped("old-> new-> add_warnings_of old [new]");
    assertKeepsTheOldestWrapped("old-> new-> add_warnings_of new [old]");
    assertKeepsTheOldestWrapped("old-> new-> [add_warnings_of old [new]]");
    assertKeepsTheOldestWrapped("old-> new-> [add_warnings_of new [old]]");
  }

  // asking for them wrapped first must not change what is kept
  @Test
  public void theOldestAreKeptWhenWrappedBefore() {
    assertKeepsTheOldestWrapped(
        "old-> new-> (x-> (Warning.get_all x wrap_errors=True).length.if_not_error (add_warnings_of"
            + " new x)) [old]");
  }

  // a warning of an item that the vector has itself is there once, wrapped
  @Test
  public void aWarningIsNotThereWrappedAndPlain() {
    var same = "(x-> add_warnings_of x [x]) (many 'a' 1 8)";
    assertEquals(8, eval("(Warning.get_all (" + same + ") wrap_errors=True).length").asInt());
  }

  // the warnings of a vector and those of its items leave it together
  @Test
  public void theOldestAreKeptByWhatAVectorWithWarningsIsUsedIn() {
    for (var vector : new String[] {"add_warnings_of old [new]", "add_warnings_of new [old]"}) {
      for (var use :
          new String[] {
            "kind_of v", "[v]", "v.length", "v.at 0", "v == [1]", "Pair_Of.Value 1 v"
          }) {
        assertKeepsTheOldest("old-> new-> (v-> " + use + ") (" + vector + ")");
        assertLimited("two_numbers (old-> new-> (v-> " + use + ") (" + vector + "))");
      }
    }
  }

  // more than the limit at once
  @Test
  public void theOldestAreKeptWhenSet() {
    assertEquals(
        OLDEST,
        warningsOf(
            "texts",
            "two_numbers (old-> new-> Warning.set 1 (Warning.get_all new + Warning.get_all old))"));
  }

  @Test
  public void fieldsOfAnAtom() {
    assertLimited("Pair_Of.Value (many 'a' 1 8) (many 'b' 2 8)");
  }

  @Test
  public void bothSidesOfAnEquality() {
    assertLimited("(many 'a' 1 8) == (many 'b' 1 8)");
    assertLimited("(many 'a' (Pair_Of.Value 1 2) 8) == (many 'b' (Pair_Of.Value 1 2) 8)");
  }

  @Test
  public void equalityOfAtomsWithWarningsInTheirFields() {
    assertLimited("(Pair_Of.Value (many 'a' 1 8) 2) == (Pair_Of.Value (many 'b' 1 8) 2)");
  }

  @Test
  public void argumentsOfABuiltin() {
    assertLimited("[1, 2, 3].slice (many 'a' 0 8) (many 'b' 2 8)");
    assertLimited("'abc'.replace (many 'a' 'a' 8) (many 'b' 'b' 8)");
  }

  @Test
  public void itemsOfAVector() {
    assertLimited("[many 'a' 1 8, many 'b' 2 8]");
  }

  @Test
  public void aVectorAndItsItems() {
    assertLimited("many 'v' [many 'a' 1 8] 8");
    assertFalse(eval("Warning.limit_reached (many 'v' [many 'a' 1 4] 5)").asBoolean());
    assertTrue(eval("Warning.limit_reached (many 'v' [many 'a' 1 5] 5)").asBoolean());
  }

  // the same warnings on the vector and on its item are not counted twice
  @Test
  public void aVectorWithTheWarningsOfItsItem() {
    var same = "(x-> add_warnings_of x [x]) (many 'a' 1 8)";
    assertEquals(8, eval("(Warning.get_all (" + same + ")).length").asInt());
    assertFalse(eval("Warning.limit_reached (" + same + ")").asBoolean());
  }

  @Test
  public void wrappedWarningsOfAVector() {
    assertEquals(
        LIMIT,
        eval("(Warning.get_all [many 'a' 1 8, many 'b' 2 8] wrap_errors=True).length").asInt());
  }
}

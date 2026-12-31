package org.enso.compiler.core;

import static org.junit.Assert.assertEquals;

import java.util.ArrayList;
import java.util.Arrays;
import org.junit.Test;

public class CodeComparisonTest {
  private static final String PROGRAM =
      """
      from Standard.Base import all

      ## Says it all.
      type T
          ## A value.
          Value a
              b:Integer=1

          double self = self.a * 2

      fn x y =
          x + y

      main =
          x = 1
          text = '''
              # not a comment

              more
          y = fn x
              2
          z = case y of
              # one
              1 -> "one"
              _ -> "other # one"
          w = if x == 1 then "a" else "b"
          [x, y, z, text, w]
      """;

  private static void assertSame(String before, String after) {
    assertEquals(before + "\n---\n" + after, true, CodeComparison.isSameProgram(before, after));
    assertEquals(after + "\n---\n" + before, true, CodeComparison.isSameProgram(after, before));
  }

  private static void assertDifferent(String before, String after) {
    assertEquals(before + "\n---\n" + after, false, CodeComparison.isSameProgram(before, after));
    assertEquals(after + "\n---\n" + before, false, CodeComparison.isSameProgram(after, before));
  }

  private static void assertSameAfter(String from, String to) {
    assertSame(PROGRAM, edited(from, to));
  }

  private static void assertDifferentAfter(String from, String to) {
    assertDifferent(PROGRAM, edited(from, to));
  }

  private static String edited(String from, String to) {
    assertEquals(from, true, PROGRAM.contains(from));
    return PROGRAM.replace(from, to);
  }

  @Test
  public void aCommentOnALineOfItsOwn() {
    assertSameAfter("    y = fn x\n", "    # why\n    y = fn x\n");
    assertSameAfter("main =\n", "# why\nmain =\n");
    assertSameAfter("    x = 1\n", "    x = 1\n    # x = 2\n");
    assertSameAfter("        # one\n", "        # the first one\n");
    assertSameAfter("        # one\n", "");
    assertSameAfter("        2\n", "        # why\n        2\n");
  }

  @Test
  public void aCommentAtTheEndOfALine() {
    assertSameAfter("    x = 1\n", "    x = 1 # why\n");
    assertSameAfter("main =\n", "main = # why\n");
    assertSameAfter("    x + y\n", "    x + y#why\n");
  }

  @Test
  public void documentation() {
    assertSameAfter("    y = fn x\n", "    ## Calls it\n    y = fn x\n");
    assertSameAfter(
        "    y = fn x\n", "    ## Calls it\n       with more\n\n       lines\n    y = fn x\n");
    assertSameAfter("    [x, y, z, text, w]\n", "    ## All\n    [x, y, z, text, w]\n");
    assertSameAfter("## Says it all.\n", "## Says nothing.\n");
    assertSameAfter("## Says it all.\n", "");
    assertSameAfter("    ## A value.\n", "");
    assertSameAfter("    double self", "    ## Twice\n    double self");
    assertSameAfter("fn x y =\n", "## ICON table\n   Adds\nfn x y =\n");
  }

  @Test
  public void blankLinesAndSpaces() {
    assertSameAfter("    x = 1\n", "\n    x = 1\n\n\n");
    assertSameAfter("    x = 1\n", "    x = 1   \n");
    assertSameAfter("    x = 1\n", "    x  =  1\n");
  }

  @Test
  public void metadata() {
    assertSame(PROGRAM, PROGRAM + "\n\n\n#### METADATA ####\n[]\n{\"a\": 1}\n");
  }

  @Test
  public void code() {
    assertDifferentAfter("    x = 1\n", "    x = 2\n");
    assertDifferentAfter("    x = 1\n", "    x1 = 1\n");
    assertDifferentAfter("    x + y\n", "    x - y\n");
    assertDifferentAfter("    x + y\n", "    x +y\n");
    assertDifferentAfter("fn x\n", "fn x x\n");
    assertDifferentAfter("import all", "import Integer");
    assertDifferentAfter("Integer=1", "Integer=2");
    assertDifferentAfter("Integer=1", "Integer");
  }

  @Test
  public void aDisabledLine() {
    assertDifferentAfter("    x = 1\n", "    # x = 1\n");
    assertDifferentAfter("        2\n", "        # 2\n");
    assertDifferentAfter("        2\n", "        ## 2\n");
    assertDifferentAfter("        1 -> \"one\"\n", "        # 1 -> \"one\"\n");
  }

  @Test
  public void whatLooksLikeAComment() {
    assertDifferentAfter("# not a comment", "# not one");
    assertDifferentAfter("other # one", "other # two");
    // a blank line of a text literal
    assertDifferentAfter("comment\n\n", "comment\n");
  }

  @Test
  public void aCommentThatEndsTheBlock() {
    assertDifferentAfter("    y = fn x\n", "# why\n    y = fn x\n");
  }

  @Test
  public void documentationWhereItIsNoStatement() {
    assertDifferentAfter("        2\n", "        ## why\n        2\n");
    var before = "main =\n    if True then\n        1\n    else\n        2\n";
    assertDifferent(before, before.replace("    else", "    ## why\n    else"));
  }

  /** The IR without its positions and ids. */
  private static String code(IR ir) {
    return ir.duplicate(false, true, true, false)
        .showCode()
        .replaceAll("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", "_");
  }

  /** Wherever a comment or a blank line goes: if the programs count as the same, the IR is. */
  @Test
  public void theSameProgramHasTheSameIR() {
    // the IR has the text of the documentation
    var program = PROGRAM.replaceAll("(?m)^ *##.*\n", "");
    var lines = Arrays.asList(program.split("\n"));
    var before = EnsoParser.compile(program);
    var same = 0;
    for (var at = 0; at <= lines.size(); at++) {
      for (var added : new String[] {"", "# c", "    # c", "        # c", "            # c"}) {
        var edited = new ArrayList<>(lines);
        edited.add(at, added);
        var after = String.join("\n", edited) + "\n";
        if (CodeComparison.isSameProgram(program, after)) {
          same++;
          assertEquals(added + " at " + at, code(before), code(EnsoParser.compile(after)));
        }
      }
      if (at < lines.size()) {
        var edited = new ArrayList<>(lines);
        edited.set(at, lines.get(at) + " # c");
        var after = String.join("\n", edited) + "\n";
        if (CodeComparison.isSameProgram(program, after)) {
          same++;
          assertEquals("end of " + at, code(before), code(EnsoParser.compile(after)));
        }
      }
    }
    // most places are fine
    assertEquals("Same: " + same, true, same > 70);
  }
}

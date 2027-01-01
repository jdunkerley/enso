package org.enso.compiler.core;

import static org.junit.Assert.assertEquals;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;
import org.enso.syntax2.Either;
import org.enso.syntax2.TextElement;
import org.enso.syntax2.Token;
import org.enso.syntax2.Tree;
import org.junit.Test;

public class ProgramTextTest {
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

  private static boolean isSame(String before, String after) {
    return new ProgramText(before).isSameProgram(new ProgramText(after));
  }

  private static void assertSame(String before, String after) {
    assertEquals(before + "\n---\n" + after, true, isSame(before, after));
    assertEquals(after + "\n---\n" + before, true, isSame(after, before));
  }

  private static void assertDifferent(String before, String after) {
    assertEquals(before + "\n---\n" + after, false, isSame(before, after));
    assertEquals(after + "\n---\n" + before, false, isSame(after, before));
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
  public void blankLinesAndSpacesAtTheEnd() {
    assertSameAfter("    x = 1\n", "\n    x = 1\n\n\n");
    assertSameAfter("    x = 1\n", "    x = 1   \n");
    assertSameAfter("fn x y =\n", "\n\n\nfn x y =\n");
  }

  @Test
  public void spacesInTheCode() {
    assertDifferentAfter("    x = 1\n", "    x  =  1\n");
    assertDifferentAfter("    x + y\n", "    x+y\n");
    assertDifferentAfter("    x + y\n", "      x + y\n");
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
    // it is an error among the lines of an operator block
    assertDifferent("main =\n    1\n        + 2\n", "main =\n    1\n        + 2\n        ## Why\n");
    assertDifferentAfter("        2\n", "        ## why\n        2\n");
    var before = "main =\n    if True then\n        1\n    else\n        2\n";
    assertDifferent(before, before.replace("    else", "    ## why\n    else"));
    // in parentheses, too, the `else` is joined with its `if`
    before = "main =\n    if True then 1\n    (else 2)\n";
    assertDifferent(before, before.replace("    (else", "    ## why\n    (else"));
    before = before.replace("(else 2)", "((else 2))");
    assertDifferent(before, before.replace("    ((else", "    ## why\n    ((else"));
    // the documentation of another statement keeps nothing apart
    before = "main =\n    x = 1\n    (x)\n";
    assertSame(before, before.replace("    (x)", "    ## why\n    (x)"));
  }

  /** What the parser tells of all trees and tokens; `ProgramText` has to know all of it. */
  @Test
  public void everythingInTheTreesIsDecidedAbout() {
    var positions = Set.of("getStartWhitespace", "getStartCode", "getEndCode");
    var texts = Set.of("getWhitespace", "codeRepr");
    assertEquals(
        "Decide in ProgramText whether the new part of a tree makes another program",
        union(positions, texts, Set.of("getWarnings", "uuid")),
        methodsOf(Tree.class));
    assertEquals(
        "Decide in ProgramText whether the new part of a token makes another program",
        union(positions, texts, Set.of("getCodeLenUtf16", "getCodeLenLineChars16")),
        methodsOf(Token.class));
    assertEquals(
        union(methodsOf(Tree.class), methodsOf(Token.class)), new TreeSet<>(ProgramText.IGNORED));

    var texted = Set.of("source", "startWhitespace", "startCode", "endCode");
    assertEquals(
        "Decide in ProgramText about the new field of a tree",
        union(texted, Set.of("uuid", "fieldWarnings")),
        fieldsOf(Tree.class, "fieldSpan"));
    assertEquals(
        "Decide in ProgramText about the new field of a token",
        union(texted),
        fieldsOf(Token.class, "fieldLeftOffset", "fieldCode"));
  }

  /** `ProgramText` compares what the getters give: none may be missing. */
  @Test
  public void everyFieldOfATreeHasAGetter() throws Exception {
    var seen = new HashSet<Class<?>>();
    var toSee = new ArrayDeque<Class<?>>(List.of(Tree.class, Token.class, TextElement.class));
    while (!toSee.isEmpty()) {
      var type = toSee.remove();
      if (!seen.add(type)) {
        continue;
      }
      toSee.addAll(Arrays.asList(type.getDeclaredClasses()));
      for (var field : type.getDeclaredFields()) {
        if (Modifier.isStatic(field.getModifiers())) {
          continue;
        }
        typesIn(field.getGenericType()).stream()
            .filter(t -> t.getPackage() == Tree.class.getPackage())
            .forEach(toSee::add);
      }
      if (type != Tree.class && type != Token.class && type != Either.class) {
        assertEquals(type.getName(), fieldsOf(type).size(), methodsOf(type).size());
      }
    }
    assertEquals("Classes: " + seen.size(), true, seen.size() > 90);
  }

  private static Set<Class<?>> typesIn(Type type) {
    var types = new HashSet<Class<?>>();
    if (type instanceof Class<?> aClass && aClass.getPackage() != null) {
      types.add(aClass);
    } else if (type instanceof ParameterizedType generic) {
      types.addAll(typesIn(generic.getRawType()));
      for (var argument : generic.getActualTypeArguments()) {
        types.addAll(typesIn(argument));
      }
    }
    return types;
  }

  private static Set<String> methodsOf(Class<?> type) {
    return Arrays.stream(type.getDeclaredMethods())
        .filter(m -> Modifier.isPublic(m.getModifiers()) && !Modifier.isStatic(m.getModifiers()))
        .filter(m -> m.getParameterCount() == 0)
        .map(Method::getName)
        .filter(name -> !Set.of("hashCode", "toString").contains(name))
        .collect(Collectors.toCollection(TreeSet::new));
  }

  private static Set<String> fieldsOf(Class<?> type, String... prefixesOfPositions) {
    return Arrays.stream(type.getDeclaredFields())
        .filter(f -> !Modifier.isStatic(f.getModifiers()))
        .map(Field::getName)
        .filter(name -> Arrays.stream(prefixesOfPositions).noneMatch(name::startsWith))
        .collect(Collectors.toCollection(TreeSet::new));
  }

  @SafeVarargs
  private static Set<String> union(Set<String>... sets) {
    return Arrays.stream(sets).flatMap(Set::stream).collect(Collectors.toCollection(TreeSet::new));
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
        if (isSame(program, after)) {
          same++;
          assertEquals(added + " at " + at, code(before), code(EnsoParser.compile(after)));
        }
      }
      if (at < lines.size()) {
        var edited = new ArrayList<>(lines);
        edited.set(at, lines.get(at) + " # c");
        var after = String.join("\n", edited) + "\n";
        if (isSame(program, after)) {
          same++;
          assertEquals("end of " + at, code(before), code(EnsoParser.compile(after)));
        }
      }
    }
    // most places are fine
    assertEquals("Same: " + same, true, same > 70);
  }
}

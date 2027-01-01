package org.enso.compiler.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Random;
import java.util.TreeSet;
import org.enso.compiler.core.ir.expression.errors.Syntax;
import org.junit.Test;

/**
 * A user who types goes through many texts that are no program. Each of them must become IR, with
 * syntax errors at the places that make no sense, so that the rest of the module still compiles.
 */
public class HalfTypedCodeTest {
  private static final int DEFAULT_TEXTS = 30_000;

  /** What the edits start from. An edit takes some of its lines. */
  private static final String PROGRAM =
      """
      private

      polyglot java import java.lang.Long as Java_Long
      from Standard.Base import all hiding Text, Any
      from project.Data.Table import Table, Column
      import Standard.Base.Errors.Common.Type_Error
      export project.Main.main as Other
      from project.Data export Table, Column

      ## PRIVATE
         A type.
      type Shape a (b : Integer = 2)
          ## A constructor.
          @radius (make_widget 1)
          Circle (radius : Decimal) colour:Text=(default_colour 1)
          private Square
              side : Decimal
              name

          area : Decimal
          area self = case self of
              ## Of a circle.
              Shape.Circle r _ -> 3.14 * r^2 # approximately
              Shape.Square s _ ->
                  s * s
              (x : Integer) -> -x
              -1 -> "text"
              'text' -> 0x1F
              _ -> Error.throw (Illegal_Argument.Error "No area" ..Default)

          @name (make_widget name)
          @Builtin_Method "Shape.scale"
          scale self (~factor : Integer | Decimal = -1) ... = @Tail_Call self.scale factor=(factor - 1)

          foreign js add a b = \"""
              return a + b;

          == self that = self.area == that.area

      foreign js add a b = \"""
          return a + b;

      private main (args : Vector Text) -> Nothing =
          text = 'text \\u{1F600}\\n' + "raw \\"
          long = '''
              A line
                and another\\t
          numbers = [1, 2.5, 0x1F, 1_000, -x]
          ## A function.
          f = \\x y -> x+y * 2
          h : Integer -> (item : Text) -> Integer
          h x = if x > 0 then x else
              h (-x)
          k = ~x -> (y = 1) -> _ -> x + y
          result = numbers
              . map (_ + 1)
              . filter (x-> x != 3 && f x 1 >= 2)
              |> g <| _.to_text
          table.join other on=["a", "b"]
              Join_Kind.Inner
              on_problems=..Ignore
          sum = 1
              + 2
              * 3
          both = item->
              item : Integer
          if result.is_empty then Nothing
          else
              Panic.throw 1
          result
      """;

  /** What an edit puts in. */
  private static final List<String> PIECES =
      List.of(
          ("(¦)¦()¦[¦]¦[]¦{¦}¦'¦\"¦`¦'''¦'''\n¦\"\"\"\n¦#¦##¦\n¦\n  ¦\n    ¦\n        ¦ ¦  ¦:¦ : "
                  + "¦=¦ = ¦=x¦==¦->¦ -> ¦.¦..¦...¦_¦-¦ - ¦+¦ + ¦*¦/¦|¦|>¦<|¦>=¦!¦~¦,¦, ¦\\¦@¦@x "
                  + "¦\\u¦0x¦0b¦1¦1.¦1.5¦x¦x.¦Foo¦x y¦é¦x=1¦ x=1¦(x=1)¦:Integer¦if ¦ then ¦ else "
                  + "¦else ¦case ¦ of¦type ¦private ¦import ¦from ¦export ¦ as ¦ hiding ¦ all"
                  + "¦foreign js ¦polyglot java import ¦self¦ in ")
              .split("¦"));

  @Test
  public void everyTextBecomesIr() {
    assertNull(failure(PROGRAM));
    var random = new Random(numberFromEnv("SEED", 0));
    var failures = new TreeSet<String>();
    for (var i = numberFromEnv("RANDOM_EDITS", DEFAULT_TEXTS); i > 0 && failures.size() < 20; i--) {
      var text = text(random, PROGRAM);
      var failure = failure(text);
      if (failure != null) {
        failures.add(failure + " for:\n" + shrink(text, failure));
      }
    }
    assertEquals("No text fails", "", String.join("\n\n", failures));
  }

  private static int numberFromEnv(String name, int otherwise) {
    var value = System.getenv(name);
    return value == null ? otherwise : Integer.parseInt(value);
  }

  /** Some lines of the program, or some pieces, after a few edits. */
  static String text(Random random, String program) {
    var text = new StringBuilder();
    if (random.nextInt(3) == 0) {
      for (var i = random.nextInt(9); i >= 0; i--) {
        text.append(piece(random));
      }
    } else {
      var lines = program.split("(?<=\n)");
      var from = random.nextInt(lines.length);
      var to = Math.min(lines.length, from + 1 + random.nextInt(12));
      Arrays.stream(lines, from, to).forEach(text::append);
    }
    for (var i = random.nextInt(4); i >= 0; i--) {
      var at = random.nextInt(text.length() + 1);
      var to = Math.min(text.length(), at + 1 + random.nextInt(12));
      switch (random.nextInt(6)) {
        case 0 -> text.setLength(at);
        case 1 -> text.delete(at, to);
        case 2 -> text.insert(random.nextInt(text.length() + 1), text.substring(at, to));
        default -> text.insert(at, piece(random));
      }
    }
    return text.toString();
  }

  private static String piece(Random random) {
    return PIECES.get(random.nextInt(PIECES.size()));
  }

  /** What is wrong with the translation of a text, or {@code null}. */
  static String failure(String text) {
    try {
      check(EnsoParser.compile(text));
      check(EnsoParser.compileBlock(text));
      EnsoParser.compileInline(text).foreach(HalfTypedCodeTest::check);
      return null;
    } catch (RuntimeException | AssertionError ex) {
      var frames = new ArrayList<String>();
      for (var frame : ex.getStackTrace()) {
        if (TreeToIr.class.getName().equals(frame.getClassName())) {
          frames.add(frame.getMethodName() + ":" + frame.getLineNumber());
        }
      }
      return ex + " at " + frames.subList(0, Math.min(3, frames.size()));
    }
  }

  private static Object check(IR ir) {
    if (ir instanceof Syntax error && error.reason() == TreeToIr.UNTRANSLATED) {
      throw new AssertionError("Only the last net caught this");
    }
    ir.children()
        .foreach(
            child -> {
              if (child == null) {
                throw new AssertionError("No child in a " + ir.getClass().getSimpleName());
              }
              return check(child);
            });
    return null;
  }

  /** Leaves out what a text can do without and still fail the same way. */
  static String shrink(String text, String failure) {
    for (var size = text.length(); size > 0; size /= 2) {
      for (var at = 0; at < text.length(); ) {
        var shorter = text.substring(0, at) + text.substring(Math.min(text.length(), at + size));
        if (failure.equals(failure(shorter))) {
          text = shorter;
        } else {
          at += size;
        }
      }
    }
    return text;
  }
}

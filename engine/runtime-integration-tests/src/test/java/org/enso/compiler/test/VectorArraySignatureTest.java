package org.enso.compiler.test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.file.FileVisitResult;
import java.nio.file.FileVisitor;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.HashMap;
import org.enso.compiler.core.EnsoParser;
import org.enso.compiler.core.IR;
import org.enso.compiler.core.ir.Function;
import org.enso.compiler.core.ir.Name;
import org.enso.compiler.core.ir.expression.Comment;
import org.enso.compiler.core.ir.module.scope.Definition;
import org.junit.Test;
import scala.Function1;

public class VectorArraySignatureTest {
  @Test
  public void testParseVectorAndArray() throws Exception {
    var p = Paths.get("../../distribution/").toFile().getCanonicalFile();
    final var vectorAndArray = new Path[2];
    Files.walkFileTree(
        p.toPath(),
        new FileVisitor<Path>() {
          @Override
          public FileVisitResult preVisitDirectory(Path t, BasicFileAttributes bfa)
              throws IOException {
            return FileVisitResult.CONTINUE;
          }

          @Override
          public FileVisitResult visitFile(Path t, BasicFileAttributes bfa) throws IOException {
            if (t.getFileName().toString().equals("Array.enso")) {
              assertNull(vectorAndArray[0]);
              vectorAndArray[0] = t;
            }
            if (t.getFileName().toString().equals("Vector.enso")) {
              assertNull(vectorAndArray[1]);
              vectorAndArray[1] = t;
            }
            return FileVisitResult.CONTINUE;
          }

          @Override
          public FileVisitResult visitFileFailed(Path t, IOException ioe) throws IOException {
            return FileVisitResult.CONTINUE;
          }

          @Override
          public FileVisitResult postVisitDirectory(Path t, IOException ioe) throws IOException {
            return FileVisitResult.CONTINUE;
          }
        });
    assertNotNull("Found Array", vectorAndArray[0]);
    assertNotNull("Found Vector", vectorAndArray[1]);

    var arraySrc = Files.readString(vectorAndArray[0]);
    var vectorSrc = Files.readString(vectorAndArray[1]);

    var arrayIR =
        EnsoParser.compile(arraySrc)
            .preorder()
            .filter(
                (v) -> {
                  if (v instanceof Definition.SugaredType t) {
                    if ("Array".equals(t.name().name())) {
                      return true;
                    }
                  }
                  return false;
                })
            .head();
    var vectorIR =
        EnsoParser.compile(vectorSrc)
            .preorder()
            .filter(
                (v) -> {
                  if (v instanceof Definition.SugaredType t) {
                    if ("Vector".equals(t.name().name())) {
                      return true;
                    }
                  }
                  return false;
                })
            .head();

    var documentation = new HashMap<Function.Binding, Comment.Documentation>();
    var lastDoc = new Comment.Documentation[1];
    final Function1<IR, Object> filter =
        (v) -> {
          if (v instanceof Comment.Documentation d) {
            lastDoc[0] = d;
          }
          if (v instanceof Function.Binding b && b.arguments().head().name() instanceof Name.Self) {
            documentation.put(b, lastDoc[0]);
            lastDoc[0] = null;
          }
          return v instanceof Function.Binding b
              && b.arguments().head().name() instanceof Name.Self;
        };
    var arrayFns = arrayIR.preorder().filter(filter);
    var vectorFns = vectorIR.preorder().filter(filter);
    var arrayNames = arrayFns.map((v) -> v instanceof Function.Binding b ? b.name().name() : null);
    var vectorNames =
        vectorFns.map((v) -> v instanceof Function.Binding b ? b.name().name() : null);

    var missingInArray =
        vectorFns.filter(
            (v) -> v instanceof Function.Binding b && !arrayNames.contains(b.name().name()));
    var missingNamesInArray =
        missingInArray.map((v) -> v instanceof Function.Binding b ? b.name().name() : null);

    var missingInVector =
        arrayFns.filter(
            (v) -> v instanceof Function.Binding b && !vectorNames.contains(b.name().name()));
    var missingNamesInVector =
        missingInVector.map((v) -> v instanceof Function.Binding b ? b.name().name() : null);

    assertTrue(
        "Nothing is missing in vector: " + missingNamesInVector, missingNamesInVector.isEmpty());
    assertTrue(
        "Nothing is missing in array: " + missingNamesInArray, missingNamesInArray.isEmpty());

    vectorFns.foreach(
        (v) -> {
          if (v instanceof Function.Binding b) {
            var name = b.name().name();
            var d = documentation.get(b);
            if (!d.doc().contains("private: true")) {
              assertNotNull("Documentation for " + name, d);

              var head =
                  arrayFns
                      .filter(
                          (av) ->
                              av instanceof Function.Binding ab
                                  && ab.name().name().equals(b.name().name()))
                      .head();
              var ad = documentation.get(head);
              assertNotNull("No documentation for Array." + name, ad);
              var exp =
                  arraysInCode(withoutArgumentDisplay(d.doc()))
                      .replace("a vector", "an array")
                      .replace("vector", "array");
              // `Array.pad` returns the array itself when it is long enough.
              var actual =
                  withoutArgumentDisplay(ad.doc()).replace("Returns an Array", "Returns a Vector");
              assertEquals("Bad documentation for Array." + name, exp, actual);
            }
          }
          return null;
        });
  }

  /**
   * Makes each vector an array, except in what an example returns (from "Returns …" to the next
   * heading or code): a function of {@code Array} returns a vector too.
   */
  private static String arraysInCode(String doc) {
    var result = new StringBuilder();
    var inResult = false;
    for (var line : doc.split("(?<=\n)")) {
      var text = line.strip();
      if (text.startsWith("Returns ")) {
        inResult = true;
      } else if (text.startsWith("#") || text.startsWith("```")) {
        inResult = false;
      }
      result.append(inResult ? line : line.replace("]", "].to_array"));
    }
    return result.toString();
  }

  /**
   * The front matter's {@code arguments} block says which arguments a node shows, like the widget
   * annotations it replaced, and those are not compared either: {@code Vector} has widgets that
   * {@code Array} does not.
   */
  private static String withoutArgumentDisplay(String doc) {
    return doc.replaceAll("(?m)^[ \\t]*arguments[ \\t]*:[ \\t]*\\n(?:[ \\t]+\\S.*\\n)*", "");
  }
}

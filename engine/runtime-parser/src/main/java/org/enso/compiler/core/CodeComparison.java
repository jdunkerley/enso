package org.enso.compiler.core;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.List;
import org.enso.syntax2.ArgumentDefinitionLine;
import org.enso.syntax2.Case;
import org.enso.syntax2.CaseLine;
import org.enso.syntax2.DocLine;
import org.enso.syntax2.Line;
import org.enso.syntax2.Parser;
import org.enso.syntax2.TextElement;
import org.enso.syntax2.Token;
import org.enso.syntax2.Tree;

/**
 * Tells whether two texts of a module are the same program: whether they differ in nothing but
 * comments, documentation, blank lines and spaces that mean nothing.
 *
 * <p>Note [Comparing Programs By Their Trees]
 *
 * <p>The texts are parsed and the trees compared, not the texts without their comments. Whether a
 * {@code #} starts a comment is for the lexer to say (it can be in a text literal), and a comment
 * can change the code around it: the indentation of a comment line opens and closes blocks as that
 * of any other line does.
 *
 * <p>Everything in the trees counts, whatever the parser comes to put there, except what is named
 * here: positions and ids, line breaks (a comment is part of the line break that ends its line),
 * lines with nothing on them, and documentation. What this does not know makes two programs
 * different, which is the safe answer.
 *
 * <p>Documentation counts in one place: between an {@code if} and an {@code else} on a line of its
 * own, where it keeps {@link TreeToIr} from joining the two.
 */
public final class CodeComparison {
  private CodeComparison() {}

  /** The getters of each class of the trees, but for those of positions, ids and warnings. */
  private static final ClassValue<Method[]> PARTS =
      new ClassValue<>() {
        @Override
        protected Method[] computeValue(Class<?> type) {
          return Arrays.stream(type.getDeclaredMethods())
              .filter(m -> m.getName().startsWith("get") && m.getParameterCount() == 0)
              .toArray(Method[]::new);
        }
      };

  /** What separates the code of a file from its metadata; the parser ignores the latter. */
  private static final String METADATA = "\n\n\n#### METADATA ####\n";

  /**
   * @param before the text of a module
   * @param after another one
   * @return whether the code of the two is written differently, but is the same program
   */
  public static boolean isOnlyAnotherText(String before, String after) {
    return !codeOf(before).equals(codeOf(after)) && isSameProgram(before, after);
  }

  /**
   * @param text the text of a module
   * @return the metadata at its end, or an empty text
   */
  public static String metadataOf(String text) {
    return text.substring(codeOf(text).length());
  }

  private static String codeOf(String text) {
    var end = text.lastIndexOf(METADATA);
    return end < 0 ? text : text.substring(0, end);
  }

  /**
   * @param before the text of a module
   * @param after another one
   * @return whether they are the same program; metadata at the end of a text is ignored
   */
  public static boolean isSameProgram(CharSequence before, CharSequence after) {
    return isSame(Parser.parseModule(before), Parser.parseModule(after));
  }

  private static boolean isSame(Object a, Object b) {
    if (a == null || b == null) {
      return a == b;
    }
    if (a instanceof List<?> listA && b instanceof List<?> listB) {
      return isSameList(listA, listB, false);
    }
    if (a.getClass() != b.getClass()) {
      return false;
    }
    if (a instanceof Token.Newline) {
      return true;
    }
    if (a instanceof TextElement.Newline lineA && b instanceof TextElement.Newline lineB) {
      return lineA.getNewline().codeRepr().equals(lineB.getNewline().codeRepr());
    }
    if (a instanceof Token tokenA
        && b instanceof Token tokenB
        && !tokenA.codeRepr().equals(tokenB.codeRepr())) {
      return false;
    }
    if (!a.getClass().getPackage().equals(Tree.class.getPackage())) {
      return a.equals(b);
    }
    // only there is documentation a line of its own; elsewhere it is an error
    if (a instanceof Tree.BodyBlock blockA && b instanceof Tree.BodyBlock blockB) {
      return isSameList(blockA.getStatements(), blockB.getStatements(), true);
    }
    if (a instanceof Tree.TypeDef typeA
        && b instanceof Tree.TypeDef typeB
        && !isSameList(typeA.getBody(), typeB.getBody(), true)) {
      return false;
    }
    for (var part : PARTS.get(a.getClass())) {
      if (a instanceof Tree.TypeDef && part.getName().equals("getBody")) {
        continue;
      }
      if (part.getReturnType() != DocLine.class && !isSame(get(part, a), get(part, b))) {
        return false;
      }
    }
    return true;
  }

  private static Object get(Method part, Object of) {
    try {
      return part.invoke(of);
    } catch (IllegalAccessException | InvocationTargetException ex) {
      throw new IllegalStateException(ex);
    }
  }

  private static boolean isSameList(List<?> a, List<?> b, boolean areStatements) {
    var i = 0;
    var j = 0;
    while (true) {
      var from = i;
      while (i < a.size() && isEmpty(a.get(i), areStatements)) {
        i++;
      }
      var fromOther = j;
      while (j < b.size() && isEmpty(b.get(j), areStatements)) {
        j++;
      }
      if (i == a.size() || j == b.size()) {
        return i == a.size() && j == b.size();
      }
      var nextA = a.get(i);
      var nextB = b.get(j);
      if (areStatements && nextA instanceof Line lineA && nextB instanceof Line lineB) {
        var isDocumentedA = isDocumented(a.subList(from, i), lineA);
        var isDocumentedB = isDocumented(b.subList(fromOther, j), lineB);
        var statementA = withoutDocumentation(lineA.getExpression());
        var statementB = withoutDocumentation(lineB.getExpression());
        if (isDocumentedA != isDocumentedB && statementA instanceof Tree.MultiSegmentApp) {
          return false;
        }
        if (!isSame(statementA, statementB)) {
          return false;
        }
      } else if (!isSame(nextA, nextB)) {
        return false;
      }
      i++;
      j++;
    }
  }

  /** Whether an element of a list is a line with no code on it. */
  private static boolean isEmpty(Object element, boolean isStatement) {
    return switch (element) {
      case Token.Newline ignored -> true;
      case Line line ->
          line.getExpression() == null
              || (isStatement && line.getExpression() instanceof Tree.Documentation);
      case CaseLine line -> line.getCase() == null || isOnlyDocumentation(line.getCase());
      case ArgumentDefinitionLine line -> line.getArgument() == null;
      default -> false;
    };
  }

  private static boolean isOnlyDocumentation(Case branch) {
    return branch.getPattern() == null
        && branch.getArrow() == null
        && branch.getExpression() == null;
  }

  private static boolean isDocumented(List<?> linesBefore, Line line) {
    return line.getExpression() instanceof Tree.ExpressionStatement statement
            && statement.getDocLine() != null
        || linesBefore.stream()
            .anyMatch(l -> l instanceof Line before && before.getExpression() != null);
  }

  private static Tree withoutDocumentation(Tree statement) {
    return statement instanceof Tree.ExpressionStatement documented
        ? documented.getExpression()
        : statement;
  }
}

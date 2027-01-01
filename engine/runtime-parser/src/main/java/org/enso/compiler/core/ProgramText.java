package org.enso.compiler.core;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import org.enso.syntax2.ArgumentDefinitionLine;
import org.enso.syntax2.Case;
import org.enso.syntax2.CaseLine;
import org.enso.syntax2.DocComment;
import org.enso.syntax2.DocLine;
import org.enso.syntax2.Line;
import org.enso.syntax2.Parser;
import org.enso.syntax2.TextElement;
import org.enso.syntax2.Token;
import org.enso.syntax2.Tree;

/**
 * The text of a module, to be compared with another one: are they the same program, but for
 * comments, documentation and blank lines?
 *
 * <p>Note [Comparing Programs]
 *
 * <p>Two texts are the same program if
 *
 * <ul>
 *   <li>their lines of code are the same to the letter, once the comments, the documentation and
 *       the blank lines are gone. Where a comment is, the parser says: a {@code #} can be in a text
 *       literal;
 *   <li>and their trees are the same but for these. The lines of code do not tell that: a comment
 *       line opens and closes blocks by its indentation, as any other line does.
 * </ul>
 *
 * <p>In the trees everything counts except what is named here: positions, ids and warnings ({@link
 * #IGNORED}), line breaks (a comment is part of the line break that ends its line), lines with
 * nothing on them, and documentation. Whatever the parser comes to add makes two programs
 * different, which is the safe answer, and fails {@code ProgramTextTest} until somebody decides
 * about it.
 *
 * <p>Documentation counts in one place: before an {@code else} on a line of its own, where it keeps
 * {@link TreeToIr} from joining it with its {@code if}.
 */
public final class ProgramText {
  /** What separates the code of a file from its metadata; the parser ignores the latter. */
  private static final String METADATA = "\n\n\n#### METADATA ####\n";

  /** What the base classes of the trees and tokens tell that makes no other program. */
  static final Set<String> IGNORED =
      Set.of(
          "getWarnings",
          "uuid",
          "getStartWhitespace",
          "getStartCode",
          "getEndCode",
          "getCodeLenUtf16",
          "getCodeLenLineChars16",
          // both are in the lines of code
          "getWhitespace",
          "codeRepr");

  /** The getters of each class of the trees that count. */
  private static final ClassValue<Method[]> PARTS =
      new ClassValue<>() {
        @Override
        protected Method[] computeValue(Class<?> type) {
          return Arrays.stream(type.getMethods())
              .filter(m -> m.getDeclaringClass() != Object.class)
              .filter(m -> !Modifier.isStatic(m.getModifiers()) && m.getParameterCount() == 0)
              .filter(m -> !Set.of("hashCode", "toString").contains(m.getName()))
              .filter(m -> !IGNORED.contains(m.getName()))
              .toArray(Method[]::new);
        }
      };

  private final String text;
  private Tree.BodyBlock tree;

  public ProgramText(String text) {
    this.text = text;
  }

  /**
   * @return the text, with its metadata
   */
  public String text() {
    return text;
  }

  /**
   * @return the metadata at the end of the text, or an empty text
   */
  public String metadata() {
    return text.substring(code().length());
  }

  private String code() {
    var end = text.lastIndexOf(METADATA);
    return end < 0 ? text : text.substring(0, end);
  }

  /**
   * @return whether the two differ in their metadata at most
   */
  public boolean hasSameCode(ProgramText other) {
    return code().equals(other.code());
  }

  /**
   * @return whether the two differ in their metadata, comments, documentation and blank lines at
   *     most
   */
  public boolean isSameProgram(ProgramText other) {
    var code = code();
    var otherCode = other.code();
    if (code.equals(otherCode)) {
      return true;
    }
    // the lines before and after those that differ are the same to the letter
    var shorter = Math.min(code.length(), otherCode.length());
    var start = 0;
    while (start < shorter && code.charAt(start) == otherCode.charAt(start)) {
      start++;
    }
    start = code.lastIndexOf('\n', start - 1) + 1;
    var same = 0;
    while (same < shorter - start
        && code.charAt(code.length() - 1 - same)
            == otherCode.charAt(otherCode.length() - 1 - same)) {
      same++;
    }
    return linesOfCode(start, code.length() - same)
            .equals(other.linesOfCode(start, otherCode.length() - same))
        && isSame(parsed(), other.parsed());
  }

  private synchronized Tree.BodyBlock parsed() {
    if (tree == null) {
      tree = Parser.parseModule(text);
    }
    return tree;
  }

  /**
   * The lines of code of a part of the text, without comments, documentation, blank lines, and
   * spaces at the end of a line.
   *
   * @param start the start of a line
   * @param end anywhere in the last line
   */
  private List<String> linesOfCode(int start, int end) {
    var code = code();
    var endOfLine = code.indexOf('\n', end);
    var part = new Span(start, endOfLine < 0 ? code.length() : endOfLine);
    var lines = new StringBuilder(code.substring(part.start, part.end));
    var comments = new ArrayList<Span>();
    findComments(parsed(), part, comments);
    for (var comment : comments) {
      for (var i = Math.max(comment.start, start); i < Math.min(comment.end, part.end); i++) {
        if (code.charAt(i) != '\n') {
          lines.setCharAt(i - start, ' ');
        }
      }
    }
    return lines.toString().lines().map(String::stripTrailing).filter(l -> !l.isEmpty()).toList();
  }

  private record Span(int start, int end) {
    Span(long start, long end) {
      this((int) start, (int) end);
    }
  }

  private static void findComments(Object in, Span part, List<Span> comments) {
    switch (in) {
      case null -> {}
      case List<?> list -> list.forEach(element -> findComments(element, part, comments));
      case Tree node when node.getEndCode() < part.start || node.getStartCode() > part.end -> {}
      case TextElement.Newline ignored -> {}
      case Token.Newline line -> {
        if (line.codeRepr().startsWith("#")) {
          comments.add(new Span(line.getStartCode(), line.getEndCode()));
        }
      }
      case DocComment docs -> {
        comments.add(new Span(docs.getOpen().getStartCode(), docs.getOpen().getEndCode()));
        for (var element : docs.getElements()) {
          if (element instanceof TextElement.Section section) {
            comments.add(
                new Span(section.getText().getStartCode(), section.getText().getEndCode()));
          }
        }
      }
      case Object node when isSyntax(node) -> {
        for (var member : PARTS.get(node.getClass())) {
          findComments(get(member, node), part, comments);
        }
      }
      default -> {}
    }
  }

  private static boolean isSyntax(Object node) {
    return node.getClass().getPackage().equals(Tree.class.getPackage());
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
    if (a instanceof Token tokenA
        && b instanceof Token tokenB
        && !tokenA.codeRepr().equals(tokenB.codeRepr())) {
      return false;
    }
    if (!isSyntax(a)) {
      return a.equals(b);
    }
    for (var part : PARTS.get(a.getClass())) {
      if (part.getReturnType() == DocLine.class) {
        continue;
      }
      var partA = get(part, a);
      var partB = get(part, b);
      var isPartSame =
          hasStatements(a, part)
              ? isSameList((List<?>) partA, (List<?>) partB, true)
              : isSame(partA, partB);
      if (!isPartSame) {
        return false;
      }
    }
    return true;
  }

  /** Only there is documentation a line of its own; elsewhere it is an error. */
  private static boolean hasStatements(Object node, Method part) {
    return (node instanceof Tree.BodyBlock && part.getName().equals("getStatements"))
        || (node instanceof Tree.TypeDef && part.getName().equals("getBody"));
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
        if ((isDocumentedA != isDocumentedB && canContinueAnIf(statementA))
            || !isSame(statementA, statementB)) {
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

  private static boolean canContinueAnIf(Tree statement) {
    return switch (statement) {
      case Tree.Group group -> canContinueAnIf(group.getBody());
      case Tree.MultiSegmentApp ignored -> true;
      case null, default -> false;
    };
  }
}

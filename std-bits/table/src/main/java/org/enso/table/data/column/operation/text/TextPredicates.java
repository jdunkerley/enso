package org.enso.table.data.column.operation.text;

import com.ibm.icu.impl.UnicodeRegex;
import java.util.HashMap;
import java.util.Map;
import java.util.function.BiPredicate;
import java.util.regex.Pattern;
import org.enso.base.Regex_Utils;
import org.enso.base.Text_Utils;
import org.enso.table.data.column.operation.comparators.GenericComparators;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.NullType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.column.storage.type.TextType;
import org.enso.table.error.UnexpectedTypeException;

public final class TextPredicates extends GenericComparators<String> {
  public static final TextPredicates STARTS_WITH = new TextPredicates(Text_Utils::starts_with);
  public static final TextPredicates ENDS_WITH = new TextPredicates(Text_Utils::ends_with);
  public static final TextPredicates CONTAINS = new TextPredicates(Text_Utils::contains);
  public static final TextPredicates LIKE = new TextPredicates(TextPredicates::LikePredicate);
  public static final TextPredicates REGEX_MATCH =
      new TextPredicates(TextPredicates::RegexMatchPredicate);

  private TextPredicates(BiPredicate<String, String> predicate) {
    super(TextType.VARIABLE_LENGTH, predicate);
  }

  @Override
  protected boolean onIncomparable(Object left, Object right) {
    throw new UnexpectedTypeException("a Text", right.toString());
  }

  @Override
  public boolean canApplyMap(ColumnStorage<?> left, Object rightValue) {
    var storageType = StorageType.ofStorage(left);
    return storageType instanceof TextType || storageType instanceof NullType;
  }

  @Override
  public boolean canApplyZip(ColumnStorage<?> left, ColumnStorage<?> right) {
    return canApplyMap(left, null);
  }

  private static final Map<String, Pattern> regexCache = new HashMap<>();

  private static Pattern createRegexPatternFromSql(String sqlPattern) {
    String regex = Regex_Utils.sql_like_pattern_to_regex(sqlPattern);
    return createRegexPattern(regex);
  }

  /** What ICU reads in a pattern and Java does not, or not for all of Unicode. */
  private static final Pattern FOR_ICU = Pattern.compile("\\[:|\\\\[pPN]");

  /** Compiles a regular expression as `REGEX_MATCH` does, also for the SQLite library. */
  public static Pattern createRegexPattern(String regex) {
    /*
     * There is <a href="https://bugs.java.com/bugdatabase/view_bug.do?bug_id=8032926">a bug with Java
     * Regex in Unicode normalized mode (CANON_EQ) with quoting</a>. Once that bug is fixed, we should
     * add all relevant Unicode flags here too, consistently with the Default Enso regex engine.
     */
    return Pattern.compile(
        FOR_ICU.matcher(regex).find() ? withPropertiesOfUnicode(regex) : regex, Pattern.DOTALL);
  }

  /**
   * ICU replaces each set of characters by one that Java reads, with {@code [:alpha:]} and {@code
   * \p{Latin}} written out. But it has rules of its own for sets: {@code \w} is the letter w in
   * them, a {@code $} at the end is the end of the text, and {@code &} needs another set after it.
   * So these are written as ICU reads them first.
   */
  private static String withPropertiesOfUnicode(String regex) {
    var result = new StringBuilder(regex.length() + 16);
    int depth = 0;
    for (int i = 0; i < regex.length(); i++) {
      char c = regex.charAt(i);
      if (c == '\\' && i + 1 < regex.length()) {
        char next = regex.charAt(++i);
        if (next == 'Q') {
          // Quoted up to the next \E.
          int end = regex.indexOf("\\E", i);
          end = end < 0 ? regex.length() : end + 2;
          result.append(regex, i - 1, end);
          i = end - 1;
          continue;
        }
        result.append(depth == 0 ? "\\" + next : setForIcu(next));
      } else {
        if (c == '[') {
          if (regex.startsWith("[:", i) && depth > 0) {
            int end = regex.indexOf(":]", i);
            if (end > 0) {
              result.append(regex, i, end + 2);
              i = end + 1;
              continue;
            }
          }
          depth++;
        } else if (c == ']' && depth > 0) {
          depth--;
        } else if (depth > 0 && (c == '$' || (c == '&' && !isIntersection(regex, i)))) {
          result.append('\\');
        }
        result.append(c);
      }
    }
    return UnicodeRegex.fix(result.toString());
  }

  private static boolean isIntersection(String regex, int i) {
    return regex.startsWith("&&", i) || regex.startsWith("&&", i - 1);
  }

  private static String setForIcu(char shorthand) {
    return switch (shorthand) {
      case 'w' -> "A-Za-z0-9_";
      case 'd' -> "0-9";
      case 's' -> "\\u0009-\\u000D\\u0020";
      case 'W' -> "[^A-Za-z0-9_]";
      case 'D' -> "[^0-9]";
      case 'S' -> "[^\\u0009-\\u000D\\u0020]";
      default -> "\\" + shorthand;
    };
  }

  private static boolean LikePredicate(String left, String right) {
    return regexCache
        .computeIfAbsent(right, TextPredicates::createRegexPatternFromSql)
        .matcher(left)
        .matches();
  }

  private static boolean RegexMatchPredicate(String left, String right) {
    return regexCache
        .computeIfAbsent(right, TextPredicates::createRegexPattern)
        .matcher(left)
        .matches();
  }
}

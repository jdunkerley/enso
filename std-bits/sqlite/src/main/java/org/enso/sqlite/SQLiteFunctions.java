package org.enso.sqlite;

import com.ibm.icu.text.BreakIterator;
import java.sql.Connection;
import java.sql.SQLException;
import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.util.IllformedLocaleException;
import java.util.Locale;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;
import org.enso.base.Text_Utils;
import org.enso.base.parser.FormatDetectingNumberParser;
import org.enso.base.parser.NegativeSign;
import org.enso.base.parser.NumberWithSeparators;
import org.enso.base.text.Case;
import org.enso.table.data.column.operation.text.TextPredicates;
import org.enso.table.parsing.BooleanParser;
import org.enso.table.parsing.DatatypeParser;
import org.enso.table.parsing.WhitespaceStrippingParser;
import org.enso.table.parsing.problems.ShortCircuitParseProblemAggregator;
import org.sqlite.Function;
import org.sqlite.SQLiteConnection;

/**
 * Enso's own functions for SQLite.
 *
 * <p>SQLite runs in this process, so a query can call Java. These functions run the code that the
 * in-memory table runs, and so give its answers where SQLite's own functions do not: {@code upper}
 * knows the letters A to Z only, {@code CAST('abc' AS INTEGER)} is 0, and there are no regular
 * expressions.
 *
 * <p>Note [Enso Functions Stay Out Of The File]: another program that opens the file has none of
 * these functions. So they must never be written into it, in a view, an index, a trigger, a
 * generated column or a constraint: that program would fail there. They are registered as {@code
 * SQLITE_DIRECTONLY}, with which SQLite refuses them there itself. {@code regexp} is not: it is a
 * name that SQLite reserves for the operator {@code REGEXP} and leaves to the program, so files of
 * other programs may use it in such places.
 *
 * <p>In each function a missing argument gives a missing result.
 */
public final class SQLiteFunctions {
  /** {@code SQLITE_DIRECTONLY} of {@code sqlite3.h}; the driver has no constant for it. */
  private static final int DIRECT_ONLY = 0x000080000;

  private static final int PURE = Function.FLAG_DETERMINISTIC;

  private static final int ANY_NUMBER = -1;

  private SQLiteFunctions() {}

  /**
   * Makes the functions known to the connection. They go with it when it closes.
   *
   * @param connection a connection to SQLite; it may wrap the driver's (the query log does)
   */
  public static void register(Connection connection) throws SQLException {
    var sqlite = connection.unwrap(SQLiteConnection.class);

    for (var textCase : Case.values()) {
      addWithLocale(
          sqlite,
          "enso_" + textCase.name().toLowerCase(Locale.ROOT),
          (text, locale) -> Text_Utils.toCase(text, textCase, locale));
    }
    addWithLocale(sqlite, "enso_fold", Text_Utils::case_insensitive_key);
    add(sqlite, "enso_length", 1, call -> Text_Utils.grapheme_length(call.text(0)));
    add(sqlite, "enso_reverse", 1, call -> reverse(call.text(0)));

    add(
        sqlite,
        "enso_regex_match",
        2,
        withPattern((pattern, call) -> pattern.matcher(call.text(0)).matches(), 1));
    // `text REGEXP pattern` calls `regexp(pattern, text)`. As everywhere else where SQL has the
    // operator, it is enough that a part of the text matches.
    Function.create(
        sqlite,
        "regexp",
        new ScalarFunction(
            "regexp", withPattern((pattern, call) -> pattern.matcher(call.text(1)).find(), 0)),
        2,
        PURE);

    add(sqlite, "enso_split", 2, withParts((pattern, call) -> split(pattern, call.text(0))));
    add(sqlite, "enso_tokenize", ANY_NUMBER, withParts(SQLiteFunctions::tokenize));
    add(sqlite, "enso_matches", ANY_NUMBER, withParts(SQLiteFunctions::matches));

    add(sqlite, "enso_to_integer", 1, SQLiteFunctions::toInteger);
    add(sqlite, "enso_to_float", 1, SQLiteFunctions::toFloat);
    add(sqlite, "enso_to_boolean", 1, SQLiteFunctions::toBoolean);

    add(sqlite, "enso_format_number", 2, formatNumber());
    add(sqlite, "enso_format_number", 3, formatNumber());

    addGroup(sqlite, "enso_mode", 1, new ModeFunction());
    addGroup(sqlite, "enso_median", 1, new PercentileFunction("enso_median", true));
    addGroup(sqlite, "enso_percentile", 2, new PercentileFunction("enso_percentile", false));
    addGroup(sqlite, "enso_product", 1, new ProductFunction());
    addGroup(sqlite, "enso_shortest", 1, new LengthFunction("enso_shortest", false));
    addGroup(sqlite, "enso_longest", 1, new LengthFunction("enso_longest", true));
  }

  private static void add(
      SQLiteConnection connection, String name, int arguments, ScalarFunction.Body body)
      throws SQLException {
    add(connection, name, arguments, new ScalarFunction(name, body));
  }

  private static void add(
      SQLiteConnection connection, String name, int arguments, Function function)
      throws SQLException {
    Function.create(connection, name, function, arguments, PURE | DIRECT_ONLY);
  }

  private static void addGroup(
      SQLiteConnection connection, String name, int arguments, GroupFunction function)
      throws SQLException {
    // A group without rows may be computed by the function itself and not by a clone.
    function.reset();
    add(connection, name, arguments, function);
  }

  private interface LocaleBody {
    String apply(String text, Locale locale);
  }

  /** {@code name(text)} in the locale of the system, and {@code name(text, 'tr-TR')}. */
  private static void addWithLocale(SQLiteConnection connection, String name, LocaleBody body)
      throws SQLException {
    add(connection, name, 1, call -> body.apply(call.text(0), Locale.getDefault()));
    add(connection, name, 2, call -> body.apply(call.text(0), locale(call.text(1))));
  }

  private static Locale locale(String tag) {
    try {
      return new Locale.Builder().setLanguageTag(tag).build();
    } catch (IllformedLocaleException e) {
      throw new IllegalArgumentException("`" + tag + "` is not a language, such as `en-GB`.");
    }
  }

  /** Reverses the characters that a reader sees: an accent stays on its letter. */
  private static String reverse(String text) {
    var characters = BreakIterator.getCharacterInstance();
    characters.setText(text);
    var reversed = new StringBuilder(text.length());
    int end = characters.last();
    int start;
    while ((start = characters.previous()) != BreakIterator.DONE) {
      reversed.append(text, start, end);
      end = start;
    }
    return reversed.toString();
  }

  private interface PatternBody {
    Object apply(Pattern pattern, ScalarFunction call) throws SQLException;
  }

  private static ScalarFunction.Body withPattern(PatternBody body, int patternArgument) {
    return withPattern(body, patternArgument, TextPredicates::createRegexPattern);
  }

  /**
   * For what finds parts of a text, as {@code Text.tokenize}. The in-memory table compiles the
   * pattern for that in another way than for {@code regex_match}: ICU would read a set of
   * characters by rules of its own, where {@code [\s\S]} is not every character.
   */
  private static ScalarFunction.Body withParts(PatternBody body) {
    return withPattern(body, 1, pattern -> Pattern.compile(pattern, Pattern.DOTALL));
  }

  /** Keeps the last pattern compiled: it is nearly always the same one for all rows. */
  private static ScalarFunction.Body withPattern(
      PatternBody body, int patternArgument, java.util.function.Function<String, Pattern> compile) {
    return new ScalarFunction.Body() {
      private String source;
      private Pattern pattern;

      @Override
      public Object apply(ScalarFunction call) throws SQLException {
        var wanted = call.text(patternArgument);
        if (!wanted.equals(source)) {
          try {
            pattern = compile.apply(wanted);
          } catch (PatternSyntaxException e) {
            throw new IllegalArgumentException(
                "`" + wanted + "` is not a valid regular expression: " + e.getDescription() + ".");
          }
          source = wanted;
        }
        return body.apply(pattern, call);
      }
    };
  }

  /** {@code enso_split(text, pattern)}: the parts between the matches, as an array in JSON. */
  private static String split(Pattern delimiter, String text) {
    var json = new StringBuilder("[");
    var matcher = delimiter.matcher(text);
    int start = 0;
    while (matcher.find()) {
      appendJson(json, text.substring(start, matcher.start())).append(',');
      start = matcher.end();
    }
    return appendJson(json, text.substring(start)).append(']').toString();
  }

  /**
   * {@code enso_tokenize(text, pattern, group...)}: the texts that match, as an array in JSON. With
   * groups, each is what the groups matched, put together.
   */
  private static String tokenize(Pattern pattern, ScalarFunction call) throws SQLException {
    var json = new StringBuilder("[");
    var matcher = pattern.matcher(call.text(0));
    while (matcher.find()) {
      var token = new StringBuilder();
      for (int i = 2; i < call.count(); i++) {
        var group = matcher.group(groupNumber(call, i));
        if (group != null) {
          token.append(group);
        }
      }
      appendJson(
          json.length() == 1 ? json : json.append(','),
          call.count() == 2 ? matcher.group() : token.toString());
    }
    return json.append(']').toString();
  }

  /**
   * {@code enso_matches(text, pattern, group...)}: for each match an array of its groups, or of the
   * whole match if there are none, as an array in JSON. A group that is not a part of it is {@code
   * null}.
   */
  private static String matches(Pattern pattern, ScalarFunction call) throws SQLException {
    var json = new StringBuilder("[");
    var matcher = pattern.matcher(call.text(0));
    while (matcher.find()) {
      json.append(json.length() == 1 ? "[" : ",[");
      if (call.count() == 2) {
        appendJson(json, matcher.group());
      }
      for (int i = 2; i < call.count(); i++) {
        appendJson(i == 2 ? json : json.append(','), matcher.group(groupNumber(call, i)));
      }
      json.append(']');
    }
    return json.append(']').toString();
  }

  private static int groupNumber(ScalarFunction call, int argument) throws SQLException {
    return ((Number) call.value(argument)).intValue();
  }

  private static StringBuilder appendJson(StringBuilder json, String text) {
    if (text == null) {
      return json.append("null");
    }
    json.append('"');
    for (int i = 0; i < text.length(); i++) {
      char character = text.charAt(i);
      if (character == '"' || character == '\\') {
        json.append('\\').append(character);
      } else if (character < ' ') {
        json.append(String.format("\\u%04x", (int) character));
      } else {
        json.append(character);
      }
    }
    return json.append('"');
  }

  /** The whole number that the value is, or the whole part of a number; missing if it is none. */
  private static Object toInteger(ScalarFunction call) throws SQLException {
    return switch (call.value(0)) {
      case String text -> numberParser().parseLong(text);
      // Where an integer operation overflows, SQLite goes on with a float. The smallest such float
      // is 2^63, which is not in the range (`IntegerType.fits` says it is).
      case Double number ->
          number >= Long.MIN_VALUE && number < -(double) Long.MIN_VALUE
              ? (Object) number.longValue()
              : null;
      case Object number -> number;
    };
  }

  private static Object toFloat(ScalarFunction call) throws SQLException {
    return switch (call.value(0)) {
      case String text -> numberParser().parseDouble(text);
      case Object number -> ((Number) number).doubleValue();
    };
  }

  /**
   * A parser for a single number. It is not kept for the next value: it would expect the same
   * format there, so that the result would depend on the order of the rows. For the same reason the
   * separators are fixed, {@code 1,234.5}, where the in-memory table finds out which ones a column
   * uses.
   */
  private static FormatDetectingNumberParser numberParser() {
    return new FormatDetectingNumberParser(
        false,
        true,
        true,
        false,
        NegativeSign.UNKNOWN,
        NumberWithSeparators.fromSeparators(",", "."));
  }

  /** The texts that the in-memory table takes for a Boolean by default. */
  private static final DatatypeParser BOOLEAN_PARSER =
      new WhitespaceStrippingParser(
          new BooleanParser(
              new String[] {"True", "true", "TRUE"}, new String[] {"False", "false", "FALSE"}));

  private static Object toBoolean(ScalarFunction call) throws SQLException {
    return switch (call.value(0)) {
      case String text ->
          BOOLEAN_PARSER.parseSingleValue(text, new ShortCircuitParseProblemAggregator());
      case Object number -> ((Number) number).doubleValue() != 0;
    };
  }

  /** {@code enso_format_number(x, '#,##0.00')}, and with a locale, as {@code Integer.format}. */
  private static ScalarFunction.Body formatNumber() {
    return new ScalarFunction.Body() {
      private String source;
      private Locale sourceLocale;
      private DecimalFormat format;

      @Override
      public Object apply(ScalarFunction call) throws SQLException {
        var wanted = call.text(1);
        var locale = call.count() > 2 ? locale(call.text(2)) : Locale.getDefault();
        if (!wanted.equals(source) || !locale.equals(sourceLocale)) {
          format = new DecimalFormat(wanted, new DecimalFormatSymbols(locale));
          source = wanted;
          sourceLocale = locale;
        }
        if (call.value(0) instanceof Number number) {
          return format.format(number);
        }
        throw new IllegalArgumentException("`" + call.text(0) + "` is not a number.");
      }
    };
  }
}

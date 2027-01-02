package org.enso.sqlite;

import java.time.format.DateTimeFormatter;
import org.enso.base.parser.FormatDetectingNumberParser;
import org.enso.base.parser.FormatDetectingNumberParser.NumberParseDouble;
import org.enso.base.parser.FormatDetectingNumberParser.NumberParseLong;
import org.enso.base.parser.NegativeSign;
import org.enso.base.parser.NumberWithSeparators;
import org.enso.base.time.EnsoDateTimeFormatter;
import org.enso.table.parsing.DatatypeParser;
import org.enso.table.parsing.DateParser;
import org.enso.table.parsing.DateTimeParser;
import org.enso.table.parsing.TimeOfDayParser;
import org.enso.table.parsing.WhitespaceStrippingParser;
import org.enso.table.parsing.problems.ShortCircuitParseProblemAggregator;

/**
 * What a text is, when nobody says what to read it as. It uses the parsers that the in-memory table
 * tries in that case.
 *
 * <p>The numbers are those of `Text_Class` in `Type_Detection.enso` of `Standard.Database`, whose
 * Note [One Number For Each Text] has the reason for their order.
 */
final class TextClass {
  private static final long DATE = 1;
  private static final long DATE_TIME = 2;
  private static final long TIME = 5;
  private static final long INTEGER = 8;
  private static final long FLOAT = 9;
  private static final long OTHER_NUMBER = 10;
  private static final long BOOLEAN = 12;
  private static final long TEXT = 14;

  private static final EnsoDateTimeFormatter ISO_DATE =
      EnsoDateTimeFormatter.makeISOConstant(DateTimeFormatter.ISO_DATE, "iso_date");
  private static final DatatypeParser DATE_PARSER =
      new WhitespaceStrippingParser(new DateParser(new EnsoDateTimeFormatter[] {ISO_DATE}));
  private static final DatatypeParser DATE_TIME_PARSER =
      new WhitespaceStrippingParser(
          new DateTimeParser(
              new EnsoDateTimeFormatter[] {
                EnsoDateTimeFormatter.default_enso_zoned_date_time_formatter(), ISO_DATE
              }));
  private static final DatatypeParser TIME_PARSER =
      new WhitespaceStrippingParser(
          new TimeOfDayParser(
              new EnsoDateTimeFormatter[] {
                EnsoDateTimeFormatter.makeISOConstant(DateTimeFormatter.ISO_TIME, "iso_time")
              }));

  private TextClass() {}

  static long of(String text) {
    // A date has two hyphens, and a time a colon. Most texts have neither, and to fail at reading
    // one
    // takes long.
    if (text.indexOf(':') >= 0 || text.indexOf('-', 1) >= 0) {
      if (reads(DATE_PARSER, text)) {
        return DATE;
      }
      if (reads(DATE_TIME_PARSER, text)) {
        return DATE_TIME;
      }
      if (reads(TIME_PARSER, text)) {
        return TIME;
      }
    }
    return numberOrOther(text);
  }

  private static boolean reads(DatatypeParser parser, String text) {
    var problems = new ShortCircuitParseProblemAggregator();
    parser.parseSingleValue(text, problems);
    return !problems.hasProblems();
  }

  private static long numberOrOther(String text) {
    if (parseNumber(text, NumberWithSeparators.COMMA_DOT, true) instanceof NumberParseLong) {
      return INTEGER;
    }
    if (parseNumber(text, NumberWithSeparators.COMMA_DOT, false)
        instanceof NumberParseDouble(double number, _)) {
      // SQLite has no NaN.
      return Double.isNaN(number) ? OTHER_NUMBER : FLOAT;
    }
    if (SQLiteFunctions.readBoolean(text) != null) {
      return BOOLEAN;
    }
    for (var separators : NumberWithSeparators.UNKNOWN.meanings()) {
      if (parseNumber(text, separators, true) instanceof NumberParseLong
          || parseNumber(text, separators, false) instanceof NumberParseDouble) {
        return OTHER_NUMBER;
      }
    }
    return TEXT;
  }

  private static FormatDetectingNumberParser.NumberParseResult parseNumber(
      String text, NumberWithSeparators separators, boolean isInteger) {
    return new FormatDetectingNumberParser(
            false, false, true, false, NegativeSign.UNKNOWN, separators)
        .parse(text, isInteger);
  }
}

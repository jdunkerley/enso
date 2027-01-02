package org.enso.sqlite;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoField;
import java.time.temporal.ChronoUnit;
import java.time.temporal.IsoFields;
import java.time.temporal.Temporal;
import java.time.temporal.TemporalUnit;
import org.enso.base.time.EnsoDateTimeFormatter;
import org.enso.polyglot.common_utils.Core_Date_Utils;
import org.enso.table.parsing.DateParser;
import org.enso.table.parsing.DatatypeParser;
import org.enso.table.parsing.DateTimeParser;
import org.enso.table.parsing.TimeOfDayParser;
import org.enso.table.parsing.WhitespaceStrippingParser;
import org.enso.table.parsing.problems.ShortCircuitParseProblemAggregator;

/**
 * What the operations of dates and times do, on the texts that {@link SQLiteDates} describes. They
 * run the code of {@code java.time} that the in-memory table runs. A moment with a zone is looked at
 * in the system zone.
 */
final class SQLiteDateFunctions {
  private static final DatatypeParser DATE_PARSER =
      new WhitespaceStrippingParser(
          new DateParser(
              new EnsoDateTimeFormatter[] {
                EnsoDateTimeFormatter.makeISOConstant(DateTimeFormatter.ISO_DATE, "iso_date")
              }));

  private static final DatatypeParser TIME_PARSER =
      new WhitespaceStrippingParser(
          new TimeOfDayParser(
              new EnsoDateTimeFormatter[] {
                EnsoDateTimeFormatter.makeISOConstant(DateTimeFormatter.ISO_TIME, "iso_time")
              }));

  private static final DatatypeParser DATE_TIME_PARSER =
      new WhitespaceStrippingParser(
          new DateTimeParser(
              new EnsoDateTimeFormatter[] {
                EnsoDateTimeFormatter.default_enso_zoned_date_time_formatter(),
                EnsoDateTimeFormatter.makeISOConstant(DateTimeFormatter.ISO_DATE, "iso_date")
              }));

  private SQLiteDateFunctions() {}

  /**
   * The date, time, date and time or moment in the system zone that a text holds.
   *
   * @throws IllegalArgumentException if it holds none
   */
  static Temporal value(String text) {
    var instant = SQLiteDates.parseZoned(text);
    if (instant != null) {
      return instant.atZone(Core_Date_Utils.defaultSystemZone());
    }
    Temporal result = SQLiteDates.parseLocal(text);
    if (result == null) {
      result = SQLiteDates.parseDate(text);
    }
    if (result == null) {
      result = SQLiteDates.parseTime(text);
    }
    if (result == null) {
      throw new IllegalArgumentException("`" + text + "` is no date or time.");
    }
    return result;
  }

  static long part(String text, String part) {
    var value = value(text);
    return switch (part) {
      case "year" -> value.getLong(ChronoField.YEAR);
      case "quarter" -> value.getLong(IsoFields.QUARTER_OF_YEAR);
      case "month" -> value.getLong(ChronoField.MONTH_OF_YEAR);
      case "week" -> value.getLong(IsoFields.WEEK_OF_WEEK_BASED_YEAR);
      case "day" -> value.getLong(ChronoField.DAY_OF_MONTH);
      case "day_of_week" -> value.getLong(ChronoField.DAY_OF_WEEK);
      case "day_of_year" -> value.getLong(ChronoField.DAY_OF_YEAR);
      case "hour" -> value.getLong(ChronoField.HOUR_OF_DAY);
      case "minute" -> value.getLong(ChronoField.MINUTE_OF_HOUR);
      case "second" -> value.getLong(ChronoField.SECOND_OF_MINUTE);
      case "millisecond" -> value.getLong(ChronoField.NANO_OF_SECOND) / 1_000_000;
      case "microsecond" -> value.getLong(ChronoField.NANO_OF_SECOND) / 1_000 % 1_000;
      case "nanosecond" -> value.getLong(ChronoField.NANO_OF_SECOND) % 1_000;
      default -> throw new IllegalArgumentException("Unknown part of a date: " + part);
    };
  }

  private static TemporalUnit unit(String name) {
    return switch (name) {
      case "year" -> ChronoUnit.YEARS;
      case "quarter" -> IsoFields.QUARTER_YEARS;
      case "month" -> ChronoUnit.MONTHS;
      case "week" -> ChronoUnit.WEEKS;
      case "day" -> ChronoUnit.DAYS;
      case "hour" -> ChronoUnit.HOURS;
      case "minute" -> ChronoUnit.MINUTES;
      case "second" -> ChronoUnit.SECONDS;
      case "millisecond" -> ChronoUnit.MILLIS;
      case "microsecond" -> ChronoUnit.MICROS;
      case "nanosecond" -> ChronoUnit.NANOS;
      default -> throw new IllegalArgumentException("Unknown period: " + name);
    };
  }

  /** Adds to a date or time; the result is written in the same form. */
  static String add(String text, long amount, String unit) {
    var result = value(text).plus(amount, unit(unit));
    return switch (result) {
      case java.time.ZonedDateTime moment -> SQLiteDates.zonedText(moment);
      case LocalDateTime moment -> SQLiteDates.text(moment);
      case LocalDate date -> SQLiteDates.text(date);
      default -> SQLiteDates.text((java.time.LocalTime) result);
    };
  }

  /** The number of whole periods from one value to another of the same kind. */
  static long difference(String start, String end, String unit) {
    return unit(unit).between(value(start), value(end));
  }

  static String firstOfMonth(String text) {
    return SQLiteDates.text(LocalDate.from(value(text)).withDayOfMonth(1));
  }

  static String endOfMonth(String text) {
    var date = LocalDate.from(value(text));
    return SQLiteDates.text(date.withDayOfMonth(date.lengthOfMonth()));
  }

  /** The date that the in-memory table reads in a text by default, or null. */
  static Object parseDate(String text) {
    var date = (LocalDate) parse(DATE_PARSER, text);
    return date == null || outOfRange(date.getYear()) ? null : SQLiteDates.text(date);
  }

  static Object parseTime(String text) {
    var time = (java.time.LocalTime) parse(TIME_PARSER, text);
    return time == null ? null : SQLiteDates.text(time);
  }

  static Object parseDateTime(String text, boolean withZone) {
    var moment = (java.time.ZonedDateTime) parse(DATE_TIME_PARSER, text);
    if (moment == null
        || outOfRange(moment.withZoneSameInstant(java.time.ZoneOffset.UTC).getYear())) {
      return null;
    }
    return withZone ? SQLiteDates.zonedText(moment) : SQLiteDates.localText(moment);
  }

  private static boolean outOfRange(int year) {
    return year < 0 || year > 9999;
  }

  private static Object parse(DatatypeParser parser, String text) {
    return ((org.enso.table.parsing.IncrementalDatatypeParser) parser)
        .parseSingleValue(text, new ShortCircuitParseProblemAggregator());
  }
}

package org.enso.sqlite;

import java.sql.Connection;
import java.sql.SQLException;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.temporal.ChronoField;
import java.util.ArrayList;
import java.util.StringJoiner;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.enso.polyglot.common_utils.Core_Date_Utils;

/**
 * Dates and times in SQLite, which has no type for them. A column declared as one holds text:
 * {@code 2024-02-29}, {@code 10:11:12.5}, {@code 2024-02-29 10:11:12.5} and, with a zone, the same
 * in UTC followed by {@code +00:00}. That is the only form Enso writes: the seconds always, and of
 * them no more digits than needed, so that the order of the texts is the order of the moments.
 *
 * <p>Other programs write other forms. {@code T} for the space, no seconds, trailing zeros, {@code
 * Z} and other offsets are read as well; {@link #canonical} gives their text in Enso's form. Nothing
 * else is read: a number or another text is never guessed to be a date.
 */
public final class SQLiteDates {
  /** The kind of a column, by its declared type or by what its values are. */
  public static final String DATE = "date";

  public static final String TIME = "time";

  /** A date and time with no zone. */
  public static final String LOCAL = "local";

  /** A date and time with a zone, held in UTC. */
  public static final String ZONED = "zoned";

  /** A text without a zone, taken in the system zone and given as a zoned one. */
  public static final String LOCAL_AS_ZONED = "local as zoned";

  /** A zoned text, given as the date and time of the system zone. */
  public static final String ZONED_AS_LOCAL = "zoned as local";

  private static final DateTimeFormatter TIME_FORMAT =
      new DateTimeFormatterBuilder()
          .appendPattern("HH:mm:ss")
          .appendFraction(ChronoField.NANO_OF_SECOND, 0, 9, true)
          .toFormatter();

  private static final String DATE_PATTERN = "([0-9]{4})-([0-9]{2})-([0-9]{2})";
  private static final String TIME_PATTERN =
      "([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\\.([0-9]{1,9}))?)?";
  private static final Pattern DATE_TEXT = Pattern.compile(DATE_PATTERN);
  private static final Pattern TIME_TEXT = Pattern.compile(TIME_PATTERN);
  private static final Pattern DATE_TIME_TEXT =
      Pattern.compile(
          DATE_PATTERN + "[ T]" + TIME_PATTERN + "(Z|[+-](?:0[0-9]|1[0-8]):[0-5][0-9])?");

  private SQLiteDates() {}

  public static String text(LocalDate date) {
    checkYear(date.getYear());
    return date.toString();
  }

  public static String text(LocalTime time) {
    return TIME_FORMAT.format(time);
  }

  public static String text(LocalDateTime moment) {
    return text(moment.toLocalDate()) + " " + text(moment.toLocalTime());
  }

  /** The text of a moment in a column with a zone: in UTC. */
  public static String zonedText(ZonedDateTime moment) {
    return text(LocalDateTime.ofInstant(moment.toInstant(), ZoneOffset.UTC)) + "+00:00";
  }

  /** The text of a moment in a column without a zone: as its own clock shows it. */
  public static String localText(ZonedDateTime moment) {
    return text(moment.toLocalDateTime());
  }

  private static void checkYear(int year) {
    if (year < 0 || year > 9999) {
      throw new IllegalArgumentException("SQLite holds dates of the years 0 to 9999, not " + year);
    }
  }

  public static LocalDate parseDate(String text) {
    Matcher match = DATE_TEXT.matcher(text);
    return match.matches() ? date(match) : null;
  }

  public static LocalTime parseTime(String text) {
    Matcher match = TIME_TEXT.matcher(text);
    return match.matches() ? time(match, 1) : null;
  }

  /** A date and time without an offset, or null. */
  public static LocalDateTime parseLocal(String text) {
    Matcher match = DATE_TIME_TEXT.matcher(text);
    return match.matches() && match.group(8) == null ? dateTime(match) : null;
  }

  /** A date and time that says its offset from UTC, or null. */
  public static Instant parseZoned(String text) {
    Matcher match = DATE_TIME_TEXT.matcher(text);
    if (!match.matches() || match.group(8) == null) {
      return null;
    }
    LocalDateTime local = dateTime(match);
    try {
      return local == null ? null : local.toInstant(ZoneOffset.of(match.group(8)));
    } catch (DateTimeException e) {
      // No zone is further from UTC than 18 hours.
      return null;
    }
  }

  private static LocalDate date(Matcher match) {
    try {
      return LocalDate.of(number(match, 1), number(match, 2), number(match, 3));
    } catch (DateTimeException e) {
      return null;
    }
  }

  private static LocalTime time(Matcher match, int first) {
    String fraction = match.group(first + 3);
    int nanos =
        fraction == null
            ? 0
            : Integer.parseInt(fraction) * (int) Math.pow(10, 9 - fraction.length());
    try {
      return LocalTime.of(
          number(match, first),
          number(match, first + 1),
          match.group(first + 2) == null ? 0 : number(match, first + 2),
          nanos);
    } catch (DateTimeException e) {
      return null;
    }
  }

  private static LocalDateTime dateTime(Matcher match) {
    LocalDate date = date(match);
    LocalTime time = time(match, 4);
    return date == null || time == null ? null : LocalDateTime.of(date, time);
  }

  private static int number(Matcher match, int group) {
    return Integer.parseInt(match.group(group));
  }

  /** The text in Enso's form for a column of the kind, or null if the value is no such date. */
  public static String canonical(Object value, String kind) {
    if (!(value instanceof String text)) {
      return null;
    }
    try {
      return switch (kind) {
        case DATE -> {
          var date = parseDate(text);
          yield date == null ? null : text(date);
        }
        case TIME -> {
          var time = parseTime(text);
          yield time == null ? null : text(time);
        }
        case LOCAL -> {
          var moment = parseLocal(text);
          yield moment == null ? null : text(moment);
        }
        case ZONED -> {
          var instant = parseZoned(text);
          yield instant == null ? null : zonedText(instant.atZone(ZoneOffset.UTC));
        }
        case LOCAL_AS_ZONED -> {
          var moment = parseLocal(text);
          yield moment == null
              ? null
              : zonedText(moment.atZone(Core_Date_Utils.defaultSystemZone()));
        }
        case ZONED_AS_LOCAL -> {
          var instant = parseZoned(text);
          yield instant == null
              ? null
              : localText(instant.atZone(Core_Date_Utils.defaultSystemZone()));
        }
        default -> throw new IllegalArgumentException("Unknown kind of date: " + kind);
      };
    } catch (IllegalArgumentException e) {
      // A moment of the first or last year, which its offset takes out of them.
      return null;
    }
  }

  /**
   * What the values of columns declared as dates are. One result for each column:
   *
   * <ul>
   *   <li>{@code kind}: every value is a date of the kind in Enso's form, or there is none;
   *   <li>{@code kind?}: every value is one, some in another form;
   *   <li>{@code integers} or {@code numbers}: every value is a number;
   *   <li>{@code !value}: anything else, with a value that is no date of the kind.
   * </ul>
   *
   * <p>SQLite itself looks for a value that is not in Enso's form, and only a column that has one
   * is read here: a million values take a fraction of a second so, and seconds otherwise. The table
   * is read once for all its columns that are looked for such a value, and once for all that have
   * one.
   *
   * @param connection the connection to ask
   * @param table the table, as SQL names it
   * @param columns its columns, as SQL names them
   * @param declared for each column {@link #DATE}, {@link #TIME}, {@link #LOCAL} or {@link
   *     #ZONED}. A column declared {@link #LOCAL} whose values all say an offset is a zoned one.
   * @param isView whether the table is a view, which is computed: it is read only once
   */
  public static String[] survey(
      Connection connection, String table, String[] columns, String[] declared, boolean isView)
      throws SQLException {
    var result = new String[columns.length];
    var toRead = new ArrayList<Integer>();
    try (var statement = connection.createStatement()) {
      if (isView) {
        for (int i = 0; i < columns.length; i++) {
          toRead.add(i);
        }
      } else {
        var other = new StringBuilder();
        for (int i = 0; i < columns.length; i++) {
          other.append(i == 0 ? "SELECT " : ", ").append("max(").append(columns[i]);
          other.append(" IS NOT NULL AND NOT ").append(inEnsoForm(columns[i], declared[i]));
          other.append(')');
        }
        try (var found = statement.executeQuery(other.append(" FROM ").append(table).toString())) {
          found.next();
          for (int i = 0; i < columns.length; i++) {
            if (found.getInt(i + 1) == 0) {
              result[i] = declared[i];
            } else {
              toRead.add(i);
            }
          }
        }
      }
      if (toRead.isEmpty()) {
        return result;
      }

      var surveys = new Survey[toRead.size()];
      var query = new StringJoiner(", ", "SELECT ", " FROM " + table);
      for (int j = 0; j < surveys.length; j++) {
        surveys[j] = new Survey(declared[toRead.get(j)]);
        query.add(columns[toRead.get(j)]);
      }
      try (var rows = statement.executeQuery(query.toString())) {
        int undecided = surveys.length;
        while (undecided > 0 && rows.next()) {
          for (int j = 0; j < surveys.length; j++) {
            if (surveys[j].unreadable == null) {
              surveys[j].add(rows.getObject(j + 1));
              if (surveys[j].unreadable != null) {
                undecided--;
              }
            }
          }
        }
      }
      for (int j = 0; j < surveys.length; j++) {
        result[toRead.get(j)] = surveys[j].result();
      }
    }
    return result;
  }

  /**
   * SQL that holds for a text in Enso's form only. It must not hold for any value that {@link
   * #canonical} would change or reject.
   */
  private static String inEnsoForm(String column, String kind) {
    return switch (kind) {
      case DATE -> dateForm(column);
      case TIME -> timeForm(column);
      case LOCAL ->
          "(" + dateForm("substr(" + column + ", 1, 10)") + " AND substr(" + column
              + ", 11, 1) = ' ' AND " + timeForm("substr(" + column + ", 12)") + ")";
      case ZONED ->
          "(substr(" + column + ", -6) = '+00:00' AND "
              + inEnsoForm("substr(" + column + ", 1, length(" + column + ") - 6)", LOCAL) + ")";
      default -> throw new IllegalArgumentException("Unknown kind of date: " + kind);
    };
  }

  private static String dateForm(String text) {
    // Every month has 28 days. `date`, which is slower, moves a day that does not exist to the
    // next month.
    return "(" + text + " GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]' AND (substr(" + text
        + ", 6, 2) BETWEEN '01' AND '12' AND substr(" + text + ", 9) BETWEEN '01' AND '28' OR date("
        + text + ") IS " + text + "))";
  }

  private static String timeForm(String text) {
    String seconds = "[0-2][0-9]:[0-5][0-9]:[0-5][0-9]";
    return "(substr(" + text + ", 1, 2) <= '23' AND (" + text + " GLOB '" + seconds + "' OR ("
        + text + " GLOB '" + seconds + ".*[1-9]' AND length(" + text
        + ") <= 18 AND substr(" + text + ", 10) NOT GLOB '*[^0-9]*')))";
  }

  private static final class Survey {
    private String kind;
    private String unreadable;
    private boolean dates;
    private boolean otherForms;
    private boolean integers;
    private boolean floats;

    Survey(String declared) {
      this.kind = declared;
    }

    void add(Object value) {
      if (value == null) {
        return;
      }
      if (value instanceof Integer || value instanceof Long) {
        integers = true;
      } else if (value instanceof Double) {
        floats = true;
      } else if (value instanceof String text) {
        if (!dates && kind.equals(LOCAL) && parseZoned(text) != null) {
          kind = ZONED;
        }
        String canonical = canonical(text, kind);
        if (canonical == null) {
          unreadable = text;
          return;
        }
        dates = true;
        otherForms |= !canonical.equals(text);
      } else {
        unreadable = "binary data";
        return;
      }
      if (dates && (integers || floats)) {
        unreadable = String.valueOf(value instanceof String ? "a number" : value);
      }
    }

    String result() {
      if (unreadable != null) {
        return "!" + unreadable;
      }
      if (floats) {
        return "numbers";
      }
      if (integers) {
        return "integers";
      }
      return otherForms ? kind + "?" : kind;
    }
  }
}

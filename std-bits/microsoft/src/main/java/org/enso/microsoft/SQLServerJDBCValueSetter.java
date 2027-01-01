package org.enso.microsoft;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.temporal.ChronoField;
import org.enso.database.JDBCValueSetter;

/**
 * Binds the dates and times of an upload as bulk copy can read them. It sends them as text, which
 * it reads on the client: a value with more places of a second than its column keeps is rejected,
 * where a plain insert would round it, and so is one without seconds, as {@code java.time} writes a
 * whole minute.
 */
final class SQLServerJDBCValueSetter extends JDBCValueSetter {
  /** For each column, the places of a second it keeps; -1 for one that is no time. */
  private final int[] places;

  SQLServerJDBCValueSetter(int[] places) {
    this.places = places;
  }

  @Override
  public void setZonedDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime value)
      throws SQLException {
    int digits = places[columnIndex - 1];
    if (digits < 0) {
      super.setZonedDateTime(stmt, columnIndex, value);
    } else {
      var rounded = round(value, digits);
      stmt.setString(
          columnIndex,
          dateTime(digits).appendOffset("+HH:MM", "+00:00").toFormatter().format(rounded));
    }
  }

  @Override
  public void setLocalDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime value)
      throws SQLException {
    int digits = places[columnIndex - 1];
    if (digits < 0) {
      super.setLocalDateTime(stmt, columnIndex, value);
    } else {
      stmt.setString(
          columnIndex,
          dateTime(digits).toFormatter().format(round(value, digits).toLocalDateTime()));
    }
  }

  @Override
  public void setLocalTime(PreparedStatement stmt, int columnIndex, LocalTime value)
      throws SQLException {
    int digits = places[columnIndex - 1];
    if (digits < 0) {
      super.setLocalTime(stmt, columnIndex, value);
    } else {
      long unit = unit(digits);
      long nanos = (value.toNanoOfDay() + unit / 2) / unit * unit;
      // The last moment of a day is not rounded up into the next one.
      if (nanos >= LocalTime.MAX.toNanoOfDay()) {
        nanos = value.toNanoOfDay() / unit * unit;
      }
      stmt.setString(columnIndex, time(digits).format(LocalTime.ofNanoOfDay(nanos)));
    }
  }

  private static long unit(int digits) {
    return (long) Math.pow(10, 9 - digits);
  }

  private static ZonedDateTime round(ZonedDateTime value, int digits) {
    long unit = unit(digits);
    var later = value.plusNanos(unit / 2);
    return later.withNano((int) (later.getNano() / unit * unit));
  }

  private static DateTimeFormatter time(int digits) {
    return withFraction(new DateTimeFormatterBuilder().appendPattern("HH:mm:ss"), digits)
        .toFormatter();
  }

  private static DateTimeFormatterBuilder dateTime(int digits) {
    return withFraction(
        new DateTimeFormatterBuilder().appendPattern("uuuu-MM-dd'T'HH:mm:ss"), digits);
  }

  private static DateTimeFormatterBuilder withFraction(DateTimeFormatterBuilder text, int digits) {
    return digits == 0
        ? text
        : text.appendFraction(ChronoField.NANO_OF_SECOND, digits, digits, true);
  }
}

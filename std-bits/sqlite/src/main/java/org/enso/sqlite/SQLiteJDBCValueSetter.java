package org.enso.sqlite;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.util.function.Supplier;
import org.enso.database.JDBCValueSetter;

/**
 * Dates and times are bound as the text that {@link SQLiteDates} describes. The driver would write
 * {@code 2024-02-29T10:00}, and a date as a number of milliseconds.
 */
public class SQLiteJDBCValueSetter extends JDBCValueSetter {
  @Override
  public void setZonedDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime value)
      throws SQLException {
    bind(stmt, columnIndex, () -> SQLiteDates.zonedText(value));
  }

  @Override
  public void setLocalDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime value)
      throws SQLException {
    bind(stmt, columnIndex, () -> SQLiteDates.localText(value));
  }

  @Override
  public void setLocalDate(PreparedStatement stmt, int columnIndex, LocalDate value)
      throws SQLException {
    bind(stmt, columnIndex, () -> SQLiteDates.text(value));
  }

  @Override
  public void setLocalTime(PreparedStatement stmt, int columnIndex, LocalTime value)
      throws SQLException {
    bind(stmt, columnIndex, () -> SQLiteDates.text(value));
  }

  /** A value with no such text is a failure of the query, and so an {@code SQL_Error}. */
  private static void bind(PreparedStatement stmt, int columnIndex, Supplier<String> text)
      throws SQLException {
    String value;
    try {
      value = text.get();
    } catch (IllegalArgumentException e) {
      throw new SQLException(e.getMessage(), e);
    }
    stmt.setString(columnIndex, value);
  }
}

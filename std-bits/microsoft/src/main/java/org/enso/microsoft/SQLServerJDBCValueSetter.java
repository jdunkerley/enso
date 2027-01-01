package org.enso.microsoft;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import org.enso.database.JDBCValueSetter;

/**
 * Binds the values of an upload to SQL Server. Bulk copy sends a date and time as the text that
 * {@code toString} gives, and cannot read one without seconds, which is how {@code java.time}
 * writes a whole minute.
 */
public final class SQLServerJDBCValueSetter extends JDBCValueSetter {
  private static final DateTimeFormatter LOCAL =
      DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss");
  private static final DateTimeFormatter WITH_OFFSET =
      DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ssxxx");

  @Override
  public void setZonedDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime zonedDateTime)
      throws SQLException {
    if (isWholeMinute(zonedDateTime)) {
      stmt.setString(columnIndex, WITH_OFFSET.format(zonedDateTime));
    } else {
      super.setZonedDateTime(stmt, columnIndex, zonedDateTime);
    }
  }

  @Override
  public void setLocalDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime zonedDateTime)
      throws SQLException {
    if (isWholeMinute(zonedDateTime)) {
      stmt.setString(columnIndex, LOCAL.format(zonedDateTime));
    } else {
      super.setLocalDateTime(stmt, columnIndex, zonedDateTime);
    }
  }

  private static boolean isWholeMinute(ZonedDateTime value) {
    return value.getSecond() == 0 && value.getNano() == 0;
  }
}

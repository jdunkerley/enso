package org.enso.microsoft;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.ZonedDateTime;
import org.enso.database.JDBCValueSetter;

/** Binds the values of an upload's plain inserts to SQL Server. */
final class SQLServerJDBCValueSetter extends JDBCValueSetter {
  @Override
  public void setZonedDateTime(PreparedStatement stmt, int columnIndex, ZonedDateTime value)
      throws SQLException {
    super.setZonedDateTime(stmt, columnIndex, SQLServerColumn.atWholeMinutes(value));
  }
}

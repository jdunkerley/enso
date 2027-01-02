package org.enso.duckdb;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.LocalTime;
import org.enso.database.JDBCValueSetter;
import org.enso.table.geometry.Geometry;

public class DuckDBJDBCValueSetter extends JDBCValueSetter {
  @Override
  public void setLocalTime(PreparedStatement stmt, int columnIndex, LocalTime localTime)
      throws SQLException {
    stmt.setObject(columnIndex, localTime);
  }

  @Override
  public void setLocalDate(PreparedStatement stmt, int columnIndex, LocalDate localDate)
      throws SQLException {
    stmt.setObject(columnIndex, localDate);
  }

  /** DuckDB casts text to a geometry by itself, and bytes not. */
  @Override
  public void setGeometry(PreparedStatement stmt, int columnIndex, Geometry geometry)
      throws SQLException {
    stmt.setString(columnIndex, geometry.toWkt());
  }
}

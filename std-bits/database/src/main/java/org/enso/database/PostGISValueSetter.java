package org.enso.database;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Types;
import org.enso.table.geometry.Geometry;

/** PostgreSQL with PostGIS reads a geometry from text that says its coordinate system. */
public class PostGISValueSetter extends JDBCValueSetter {
  @Override
  public void setGeometry(PreparedStatement stmt, int columnIndex, Geometry geometry)
      throws SQLException {
    // Of no type, so that the server takes the one that the place needs.
    stmt.setObject(columnIndex, "SRID=" + geometry.getCrs() + ";" + geometry.toWkt(), Types.OTHER);
  }
}

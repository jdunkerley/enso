package org.enso.duckdb;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Time;
import java.time.LocalTime;
import java.time.OffsetTime;
import org.enso.database.fetchers.BaseColumnFetcher;
import org.enso.database.fetchers.ColumnFetcher;
import org.enso.database.fetchers.ColumnFetcherFactory;
import org.enso.database.fetchers.GenericColumnFetcher;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.storage.type.AnyObjectType;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.column.storage.type.TimeOfDayType;
import org.enso.table.geometry.Geometry;
import org.enso.table.problems.ProblemAggregator;

public class DuckDBColumnFetcherFactory extends ColumnFetcherFactory.DefaultColumnFetcherFactory {
  public static final ColumnFetcherFactory INSTANCE = new DuckDBColumnFetcherFactory();

  @Override
  public ColumnFetcher forStorageType(
      StorageType<?> storageType,
      int index,
      String columnName,
      ProblemAggregator problemAggregator) {
    // JDBC column indices are 1-based.
    int colIndex = index + 1;
    return switch (storageType) {
      case TimeOfDayType todt ->
          new GenericColumnFetcher<>(colIndex, columnName, todt, problemAggregator) {
            @Override
            public Object getValue(ResultSet resultSet) throws SQLException {
              var object = resultSet.getObject(index());
              if (object instanceof LocalTime lt) {
                return lt;
              } else if (object instanceof OffsetTime ot) {
                return ot.toLocalTime();
              } else if (object instanceof Time sqlt) {
                return sqlt.toLocalTime();
              } else {
                return null;
              }
            }
          };
      case GeometryType type ->
          new GenericColumnFetcher<>(colIndex, columnName, type, problemAggregator) {
            @Override
            public Object getValue(ResultSet resultSet) throws SQLException {
              var wkb = resultSet.getBytes(index());
              return wkb == null ? null : Geometry.fromWkb(wkb, type.crs());
            }
          };
      case AnyObjectType _ -> new UntypedColumnFetcher(colIndex, columnName, problemAggregator);
      default -> super.forStorageType(storageType, index, columnName, problemAggregator);
    };
  }

  /** For a type that we do not have, whose values are kept as the driver gives them. */
  private static final class UntypedColumnFetcher extends BaseColumnFetcher {
    private boolean isChecked = false;

    UntypedColumnFetcher(int index, String name, ProblemAggregator problemAggregator) {
      super(index, name, Builder.getInferredBuilder(DEFAULT_SIZE, problemAggregator));
    }

    @Override
    public Object getValue(ResultSet resultSet) throws SQLException {
      if (!isChecked) {
        var type = resultSet.getMetaData().getColumnTypeName(index());
        if (type.startsWith("GEOMETRY(")) {
          throw new SQLException(
              "Column "
                  + name()
                  + " is in a coordinate system without an EPSG number, "
                  + type.substring(0, Math.min(type.length(), 50))
                  + ". Convert it in the query: ST_Transform(\""
                  + name()
                  + "\", 'EPSG:4326').");
        }
        isChecked = true;
      }
      return super.getValue(resultSet);
    }
  }
}

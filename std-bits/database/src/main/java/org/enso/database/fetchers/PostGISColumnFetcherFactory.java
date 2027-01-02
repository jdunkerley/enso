package org.enso.database.fetchers;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.HexFormat;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;
import org.enso.table.geometry.Geometry;
import org.enso.table.geometry.InvalidGeometryException;
import org.enso.table.problems.ProblemAggregator;

/** PostgreSQL gives a PostGIS geometry as the hexadecimal text of its EWKB. */
public class PostGISColumnFetcherFactory extends ColumnFetcherFactory.DefaultColumnFetcherFactory {
  public static final ColumnFetcherFactory INSTANCE = new PostGISColumnFetcherFactory();

  /**
   * The coordinate system of the first value of each of the given columns of what a statement
   * reads, looking at no more than {@code maxRows} rows: 0 for a value that is stored without one,
   * and -1 where there is no value.
   *
   * @param columns the indices of the columns, starting at 0
   */
  public static int[] firstSystems(PreparedStatement statement, int[] columns, int maxRows)
      throws SQLException {
    var systems = new int[columns.length];
    Arrays.fill(systems, -1);
    statement.setMaxRows(maxRows);
    // `executeQuery` fails for a query that ends with a semicolon and a comment.
    if (!statement.execute()) {
      return systems;
    }
    try (var resultSet = statement.getResultSet()) {
      int missing = columns.length;
      while (missing > 0 && resultSet.next()) {
        for (int i = 0; i < columns.length; i++) {
          var hex = systems[i] < 0 ? resultSet.getString(columns[i] + 1) : null;
          if (hex != null) {
            systems[i] = GeometryFetcher.sridOf(HexFormat.of().parseHex(hex));
            missing--;
          }
        }
      }
    }
    return systems;
  }

  @Override
  public ColumnFetcher forStorageType(
      StorageType<?> storageType,
      int index,
      String columnName,
      ProblemAggregator problemAggregator) {
    if (storageType instanceof GeometryType declared) {
      // JDBC column indices are 1-based.
      return new GeometryFetcher(index + 1, columnName, declared, problemAggregator);
    }
    return super.forStorageType(storageType, index, columnName, problemAggregator);
  }

  /**
   * The database does not say the coordinate system of a computed column, so the column is in that
   * of its first value. The builder is therefore made when that value arrives.
   */
  private static final class GeometryFetcher implements ColumnFetcher {
    private static final int EWKB_HAS_SRID = 0x20000000;

    private static final String[] KINDS = {
      "",
      "Point",
      "LineString",
      "Polygon",
      "MultiPoint",
      "MultiLineString",
      "MultiPolygon",
      "GeometryCollection",
      "CircularString",
      "CompoundCurve",
      "CurvePolygon",
      "MultiCurve",
      "MultiSurface",
      "Curve",
      "Surface",
      "PolyhedralSurface",
      "TIN",
      "Triangle"
    };

    private final int index;
    private final String name;
    private final GeometryType declared;
    private final ProblemAggregator problemAggregator;
    private GeometryType type;
    private Builder builder;
    private int leadingNulls = 0;

    GeometryFetcher(
        int index, String name, GeometryType declared, ProblemAggregator problemAggregator) {
      this.index = index;
      this.name = name;
      this.declared = declared;
      this.problemAggregator = problemAggregator;
    }

    @Override
    public String name() {
      return name;
    }

    @Override
    public Object getValue(ResultSet resultSet) throws SQLException {
      var hex = resultSet.getString(index);
      if (hex == null) {
        return null;
      }
      var ewkb = HexFormat.of().parseHex(hex);
      if (type == null) {
        int srid = sridOf(ewkb);
        type = srid == 0 ? declared : new GeometryType(srid);
      }
      try {
        return Geometry.fromWkb(ewkb, type.crs());
      } catch (InvalidGeometryException e) {
        throw new SQLException(
            "Column "
                + name
                + " holds a "
                + kindOf(ewkb)
                + ", which Enso cannot read. Convert it in the query, for a curve with"
                + " ST_CurveToLine(\""
                + name
                + "\").",
            e);
      }
    }

    @Override
    public void append(ResultSet resultSet) throws SQLException {
      appendValue(getValue(resultSet));
    }

    @Override
    public void appendValue(Object value) {
      if (value == null) {
        if (builder == null) {
          leadingNulls++;
        } else {
          builder.appendNulls(1);
        }
        return;
      }
      if (builder == null) {
        makeBuilder(
            value instanceof Geometry geometry ? new GeometryType(geometry.getCrs()) : null);
      }
      builder.append(value);
    }

    @Override
    public Column seal() {
      if (builder == null) {
        makeBuilder(null);
      }
      return new Column(name, builder.seal());
    }

    private void makeBuilder(GeometryType ofValue) {
      var chosen = ofValue != null ? ofValue : declared;
      builder = chosen.makeBuilder(1024, problemAggregator);
      builder.appendNulls(leadingNulls);
    }

    private static int sridOf(byte[] ewkb) {
      var buffer = reader(ewkb);
      return (buffer.getInt(1) & EWKB_HAS_SRID) != 0 ? buffer.getInt(5) : 0;
    }

    /** The name of the kind of geometry, as PostGIS writes it. */
    private static String kindOf(byte[] ewkb) {
      // The high bits say that there are heights, measures or a coordinate system.
      int code = (reader(ewkb).getInt(1) & 0x0FFFFFFF) % 1000;
      return code > 0 && code < KINDS.length ? KINDS[code] : "geometry of kind " + code;
    }

    private static ByteBuffer reader(byte[] ewkb) {
      var order = ewkb[0] == 1 ? ByteOrder.LITTLE_ENDIAN : ByteOrder.BIG_ENDIAN;
      return ByteBuffer.wrap(ewkb).order(order);
    }
  }
}

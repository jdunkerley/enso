package org.enso.geo;

import java.util.Arrays;
import java.util.function.Function;
import java.util.function.ToDoubleFunction;
import java.util.stream.LongStream;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.column.storage.type.TextType;
import org.enso.table.data.table.Column;
import org.enso.table.geometry.Geometry;
import org.enso.table.geometry.GeometryRowException;
import org.enso.table.geometry.PointStorage;
import org.enso.table.problems.BlackholeProblemAggregator;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.io.ParseException;
import org.locationtech.jts.io.WKTReader;

/**
 * The calculations of the `st_*` functions on tables in memory. `Standard.Table` finds this class
 * through `Spatial_Engine_SPI`.
 *
 * <p>Each function takes whole columns and gives a storage. Nothing gives Nothing. The functions
 * that give meters expect longitude and latitude, which the caller has checked.
 */
public final class SpatialEngine {
  private SpatialEngine() {}

  /** How an area, a length or a distance is changed from meters to the unit. */
  private static double scaled(double meters, double factor) {
    return meters * factor;
  }

  public static ColumnStorage<?> distance(Column from, Column to, double factor) {
    var left = geometries(from);
    var right = geometries(to);
    return calculate(
        left.getSize(),
        row -> {
          var a = left.getItemBoxed(row);
          var b = right.getItemBoxed(row);
          if (a == null || b == null) {
            return Double.NaN;
          }
          checkPoint(row, from, a);
          checkPoint(row, to, b);
          return a.isEmpty() || b.isEmpty()
              ? Double.NaN
              : scaled(Ellipsoid.distance(a.getX(), a.getY(), b.getX(), b.getY()), factor);
        });
  }

  private static void checkPoint(long row, Column column, Geometry geometry) {
    if (!geometry.getKind().equals("POINT")) {
      throw new GeometryRowException(
          row,
          column.getName()
              + " is a "
              + geometry.getKind()
              + ", and this measures between two points. Use `st_centroid` for its middle.");
    }
  }

  public static ColumnStorage<?> length(Column column, double factor) {
    return measure(column, geometry -> scaled(Ellipsoid.length(geometry), factor));
  }

  public static ColumnStorage<?> perimeter(Column column, double factor) {
    return measure(column, geometry -> scaled(Ellipsoid.perimeter(geometry), factor));
  }

  public static ColumnStorage<?> area(Column column, double factor) {
    return measure(column, geometry -> scaled(Ellipsoid.area(geometry), factor));
  }

  /** The longitude of the middle, as in `ST_X(ST_Centroid(…))`. */
  public static ColumnStorage<?> longitude(Column column) {
    return measure(
        column, geometry -> isPoint(geometry) ? geometry.getX() : centroid(geometry).getX());
  }

  public static ColumnStorage<?> latitude(Column column) {
    return measure(
        column, geometry -> isPoint(geometry) ? geometry.getY() : centroid(geometry).getY());
  }

  public static ColumnStorage<?> minimumLongitude(Column column) {
    return bound(column, Envelope::getMinX);
  }

  public static ColumnStorage<?> maximumLongitude(Column column) {
    return bound(column, Envelope::getMaxX);
  }

  public static ColumnStorage<?> minimumLatitude(Column column) {
    return bound(column, Envelope::getMinY);
  }

  public static ColumnStorage<?> maximumLatitude(Column column) {
    return bound(column, Envelope::getMaxY);
  }

  private static ColumnStorage<?> bound(Column column, ToDoubleFunction<Envelope> bound) {
    return measure(
        column,
        geometry -> {
          var box = JtsGeometries.toJts(geometry).getEnvelopeInternal();
          return box.isNull() ? null : bound.applyAsDouble(box);
        });
  }

  private static boolean isPoint(Geometry geometry) {
    return geometry.getKind().equals("POINT");
  }

  private static Geometry centroid(Geometry geometry) {
    return JtsGeometries.fromJts(JtsGeometries.toJts(geometry).getCentroid(), geometry.getCrs());
  }

  public static ColumnStorage<?> centroid(Column column) {
    return change(column, SpatialEngine::centroid);
  }

  /** The box around each geometry, or a point or a line if it is that narrow. */
  public static ColumnStorage<?> extent(Column column) {
    return change(
        column,
        geometry ->
            JtsGeometries.fromJts(JtsGeometries.toJts(geometry).getEnvelope(), geometry.getCrs()));
  }

  public static ColumnStorage<?> fromWkt(Column column, int crs) {
    return parse(
        column,
        new GeometryType(crs),
        text -> {
          try {
            var geometry = new WKTReader(JtsGeometries.factory()).read(text);
            return JtsGeometries.fromJts(geometry, crs);
          } catch (ParseException e) {
            throw new IllegalArgumentException("it is not WKT. " + e.getMessage());
          }
        });
  }

  /** The coordinate system of the column is that of its first geometry. */
  public static ColumnStorage<?> fromGeoJson(Column column, int defaultCrs) {
    return parse(column, null, text -> GeoJsonReader.read(text, defaultCrs));
  }

  private static ColumnStorage<?> parse(
      Column column, GeometryType type, Function<String, Geometry> read) {
    var texts = TextType.VARIABLE_LENGTH.asTypedStorage(resolve(column));
    var geometries = new Geometry[Builder.checkSize(texts.getSize())];
    for (int row = 0; row < geometries.length; row++) {
      var text = texts.getItemBoxed(row);
      if (text != null) {
        geometries[row] = parse(row, text, read);
        if (type == null) {
          type = new GeometryType(geometries[row].getCrs());
        }
      }
    }
    return build(geometries, type == null ? GeometryType.LONGITUDE_LATITUDE : type);
  }

  private static Geometry parse(int row, String text, Function<String, Geometry> read) {
    Geometry geometry;
    try {
      geometry = read.apply(text);
    } catch (IllegalArgumentException e) {
      var start = text.length() > 40 ? text.substring(0, 40) + "…" : text;
      throw new GeometryRowException(row, "'" + start + "' is not a geometry: " + e.getMessage());
    }
    var box = JtsGeometries.toJts(geometry).getEnvelopeInternal();
    if (!box.isNull()) {
      PointStorage.checkPlace(row, box.getMinX(), box.getMinY(), geometry.getCrs());
      PointStorage.checkPlace(row, box.getMaxX(), box.getMaxY(), geometry.getCrs());
    }
    return geometry;
  }

  private static ColumnStorage<?> resolve(Column column) {
    return ColumnStorageWithInferredStorage.resolveStorage(column);
  }

  private static ColumnStorage<Geometry> geometries(Column column) {
    return GeometryType.LONGITUDE_LATITUDE.asTypedStorage(resolve(column));
  }

  private static ColumnStorage<?> change(Column column, Function<Geometry, Geometry> function) {
    var storage = geometries(column);
    var results = new Geometry[Builder.checkSize(storage.getSize())];
    Arrays.parallelSetAll(
        results,
        row -> {
          var geometry = storage.getItemBoxed(row);
          return geometry == null ? null : function.apply(geometry);
        });
    return build(results, (GeometryType) StorageType.ofStorage(storage));
  }

  private static ColumnStorage<?> build(Geometry[] geometries, GeometryType type) {
    var builder = Builder.getForGeometry(type, geometries.length);
    for (var geometry : geometries) {
      builder.append(geometry);
    }
    return builder.seal();
  }

  private interface Measure {
    /** Null, or NaN, for Nothing. */
    Double of(Geometry geometry);
  }

  private static ColumnStorage<?> measure(Column column, Measure measure) {
    var storage = geometries(column);
    return calculate(
        storage.getSize(),
        row -> {
          var geometry = storage.getItemBoxed(row);
          var result = geometry == null ? null : measure.of(geometry);
          return result == null ? Double.NaN : result;
        });
  }

  private interface RowCalculation {
    double at(long row);
  }

  /** On several threads, as no row needs another one. NaN stands for Nothing. */
  private static ColumnStorage<?> calculate(long size, RowCalculation calculation) {
    var results =
        LongStream.range(0, Builder.checkSize(size))
            .parallel()
            .mapToDouble(calculation::at)
            .toArray();
    var builder =
        Builder.getForDouble(FloatType.FLOAT_64, size, BlackholeProblemAggregator.INSTANCE);
    for (double result : results) {
      if (Double.isNaN(result)) {
        builder.appendNulls(1);
      } else {
        builder.appendDouble(result);
      }
    }
    return builder.seal();
  }
}

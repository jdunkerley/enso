package org.enso.geo;

import java.io.IOException;
import java.io.StringReader;
import java.util.concurrent.atomic.LongAccumulator;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.LongFunction;
import java.util.function.ToDoubleFunction;
import java.util.stream.IntStream;
import org.enso.base.ProgressReporter;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.BuilderForType;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.NullType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.column.storage.type.TextType;
import org.enso.table.data.table.Column;
import org.enso.table.geometry.Geometry;
import org.enso.table.geometry.GeometryRowException;
import org.enso.table.geometry.Places;
import org.enso.table.problems.BlackholeProblemAggregator;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.io.ParseException;
import org.locationtech.jts.io.WKTReader;

/**
 * The calculations of the `st_*` functions on tables in memory. `Standard.Table` finds this class
 * through `Spatial_Engine_SPI`.
 *
 * <p>Each function takes whole columns. Nothing gives Nothing. The functions that measure expect
 * longitude and latitude, which the caller has checked, and the size of the unit of the result in
 * meters or square meters.
 */
public final class SpatialEngine {
  /** How many rows are worked on before we look whether we should stop. */
  private static final int BLOCK = 1 << 12;

  private SpatialEngine() {}

  /**
   * @param storage the new column
   * @param wide the rows with a shape that is so wide that the result may surprise
   * @param opposite the rows with an edge between (nearly) opposite points of the earth, which has
   *     no single shortest line: they give Nothing
   */
  public record Result(ColumnStorage<?> storage, Rows wide, Rows opposite) {}

  /** How many rows something was found in, and the first of them. */
  public static final class Rows {
    private final LongAdder count = new LongAdder();
    private final LongAccumulator first = new LongAccumulator(Math::min, Long.MAX_VALUE);

    private void add(long row) {
      count.increment();
      first.accumulate(row);
    }

    public long count() {
      return count.sum();
    }

    public long first() {
      return first.get();
    }
  }

  /** What a shape in longitude and latitude means for a calculation. */
  private enum Width {
    NORMAL,
    /** The result may surprise. */
    WIDE,
    /** There is no result. */
    OPPOSITE
  }

  public static Result distance(Column from, Column to, double unit) {
    var left = geometries(from);
    var right = geometries(to);
    // Between opposite points there are many shortest lines, all of one length.
    return new Result(
        doubles(
            "st_distance",
            left.getSize(),
            row -> {
              var a = left.getItemBoxed(row);
              var b = right.getItemBoxed(row);
              if (a == null || b == null) {
                return null;
              }
              checkPoint(row, from, a);
              checkPoint(row, to, b);
              return a.isEmpty() || b.isEmpty()
                  ? null
                  : Ellipsoid.distance(a.getX(), a.getY(), b.getX(), b.getY()) / unit;
            }),
        new Rows(),
        new Rows());
  }

  private static void checkPoint(long row, Column column, Geometry geometry) {
    if (!isPoint(geometry)) {
      throw new GeometryRowException(
          row,
          column.getName()
              + " is a "
              + geometry.getKind()
              + ", and this measures between two points. Use `st_centroid` for its middle.");
    }
  }

  public static Result length(Column column, double unit) {
    return measure(
        "st_length",
        column,
        SpatialEngine::widthOfEdges,
        geometry -> Ellipsoid.length(geometry) / unit,
        (row, geometry) -> {
          if (geometry.getKind().endsWith("POINT")) {
            throw new GeometryRowException(
                row,
                column.getName()
                    + " is a "
                    + geometry.getKind()
                    + ", which has no length. For the distance between two points use"
                    + " `st_distance`.");
          }
        });
  }

  public static Result perimeter(Column column, double unit) {
    return measure(
        "st_perimeter",
        column,
        SpatialEngine::widthOfEdges,
        geometry -> Ellipsoid.perimeter(geometry) / unit);
  }

  public static Result area(Column column, double unit) {
    return measure(
        "st_area",
        column,
        SpatialEngine::widthOfEdges,
        geometry -> Ellipsoid.area(geometry) / unit);
  }

  /** The longitude of the middle, as in `ST_X(ST_Centroid(…))`. */
  public static Result longitude(Column column) {
    return measure(
        "st_longitude", column, SpatialEngine::widthOfShape, geometry -> middle(geometry).getX());
  }

  public static Result latitude(Column column) {
    return measure(
        "st_latitude", column, SpatialEngine::widthOfShape, geometry -> middle(geometry).getY());
  }

  private static org.locationtech.jts.geom.Coordinate middle(
      org.locationtech.jts.geom.Geometry geometry) {
    var coordinate = geometry.getCentroid().getCoordinate();
    return coordinate == null
        ? new org.locationtech.jts.geom.Coordinate(Double.NaN, Double.NaN)
        : coordinate;
  }

  public static Result minimumLongitude(Column column) {
    return bound("st_longitude", column, Envelope::getMinX);
  }

  public static Result maximumLongitude(Column column) {
    return bound("st_longitude", column, Envelope::getMaxX);
  }

  public static Result minimumLatitude(Column column) {
    return bound("st_latitude", column, Envelope::getMinY);
  }

  public static Result maximumLatitude(Column column) {
    return bound("st_latitude", column, Envelope::getMaxY);
  }

  private static Result bound(String name, Column column, ToDoubleFunction<Envelope> bound) {
    return measure(
        name,
        column,
        geometry -> Width.NORMAL,
        geometry -> {
          var box = geometry.getEnvelopeInternal();
          return box.isNull() ? Double.NaN : bound.applyAsDouble(box);
        });
  }

  public static Result centroid(Column column) {
    return change("st_centroid", column, org.locationtech.jts.geom.Geometry::getCentroid);
  }

  /** The box around each geometry, or a point or a line if it is that narrow. */
  public static Result extent(Column column) {
    return change("st_extent", column, org.locationtech.jts.geom.Geometry::getEnvelope);
  }

  /** An edge that spans half the earth or more is measured the other way round. */
  private static Width widthOfEdges(org.locationtech.jts.geom.Geometry geometry) {
    var widest = new Width[] {Width.NORMAL};
    JtsGeometries.forEachEdge(
        geometry,
        (x1, y1, x2, y2) -> {
          if (Ellipsoid.haveManyShortestLines(x1, y1, x2, y2)) {
            widest[0] = Width.OPPOSITE;
          } else if (widest[0] == Width.NORMAL && Math.abs(x2 - x1) >= 180) {
            widest[0] = Width.WIDE;
          }
        });
    return widest[0];
  }

  /** The flat map, on which middles and boxes are calculated, can mislead. */
  private static Width widthOfShape(org.locationtech.jts.geom.Geometry geometry) {
    return geometry.getEnvelopeInternal().getWidth() > 180 ? Width.WIDE : Width.NORMAL;
  }

  public static ColumnStorage<?> fromWkt(Column column, int crs) {
    return parse("st_from_wkt", column, crs, text -> readWkt(text, crs));
  }

  /**
   * The reader stops after one geometry, and ignores what follows. Within a collection, what
   * follows is an error, or a second part.
   */
  private static GeometryText readWkt(String text, int crs) {
    try {
      var input = new StringReader("GEOMETRYCOLLECTION (" + text + "\n)");
      var all = new WKTReader(JtsGeometries.factory()).read(input);
      if (all.getNumGeometries() != 1 || input.read() != -1) {
        throw new IllegalArgumentException("it is not WKT of one geometry.");
      }
      return new GeometryText(all.getGeometryN(0), crs);
    } catch (ParseException | IOException e) {
      throw new IllegalArgumentException("it is not WKT. " + e.getMessage());
    }
  }

  /** What was read from a text. */
  record GeometryText(org.locationtech.jts.geom.Geometry shape, int crs) {}

  /** The coordinate system of the column is that of its first geometry. */
  public static ColumnStorage<?> fromGeoJson(Column column, int defaultCrs) {
    return parse(
        "st_from_geojson", column, defaultCrs, text -> GeoJsonReader.read(text, defaultCrs));
  }

  private static ColumnStorage<?> parse(
      String name, Column column, int defaultCrs, Function<String, GeometryText> read) {
    var storage = resolve(column);
    long size = storage.getSize();
    if (StorageType.ofStorage(storage) instanceof NullType) {
      return Builder.makeEmpty(new GeometryType(defaultCrs), size);
    }
    var texts = TextType.VARIABLE_LENGTH.asTypedStorage(storage);
    var result = new ColumnOfUnknownSystem(size, defaultCrs);
    forEachRow(
        name,
        size,
        row -> {
          var text = texts.getItemBoxed(row);
          return text == null ? null : parse(row, text, read);
        },
        result::append);
    return result.seal();
  }

  /** A column whose coordinate system is that of the first geometry in it. */
  private static final class ColumnOfUnknownSystem {
    private final long size;
    private final int defaultCrs;
    private int missing = 0;
    private BuilderForType<Geometry> builder = null;

    ColumnOfUnknownSystem(long size, int defaultCrs) {
      this.size = size;
      this.defaultCrs = defaultCrs;
    }

    void append(Geometry geometry) {
      if (builder == null && geometry == null) {
        missing++;
        return;
      }
      if (builder == null) {
        start(geometry.getCrs());
      }
      builder.append(geometry);
    }

    private void start(int crs) {
      builder = Builder.getForGeometry(new GeometryType(crs), size);
      builder.appendNulls(missing);
    }

    ColumnStorage<Geometry> seal() {
      if (builder == null) {
        start(defaultCrs);
      }
      return builder.seal();
    }
  }

  private static Geometry parse(long row, String text, Function<String, GeometryText> read) {
    GeometryText geometry;
    try {
      geometry = read.apply(text);
    } catch (IllegalArgumentException e) {
      var start = text.length() > 40 ? text.substring(0, 40) + "…" : text;
      throw new GeometryRowException(row, "'" + start + "' is not a geometry: " + e.getMessage());
    }
    var shape = geometry.shape();
    var box = shape.getEnvelopeInternal();
    if (!box.isNull()) {
      checkCorner(row, box.getMinX(), box.getMinY(), geometry.crs());
      checkCorner(row, box.getMaxX(), box.getMaxY(), geometry.crs());
      JtsGeometries.snap(shape, geometry.crs());
    }
    return JtsGeometries.fromJts(shape, geometry.crs());
  }

  private static void checkCorner(long row, double x, double y, int crs) {
    var problem = Places.findProblem(x, y, crs);
    if (problem != null) {
      throw new GeometryRowException(row, problem);
    }
  }

  private static ColumnStorage<?> resolve(Column column) {
    return ColumnStorageWithInferredStorage.resolveStorage(column);
  }

  private static ColumnStorage<Geometry> geometries(Column column) {
    return GeometryType.LONGITUDE_LATITUDE.asTypedStorage(resolve(column));
  }

  private static boolean isPoint(Geometry geometry) {
    return geometry.getKind().equals("POINT");
  }

  private interface RowCheck {
    void check(long row, Geometry geometry);
  }

  private static Result measure(
      String name,
      Column column,
      Function<org.locationtech.jts.geom.Geometry, Width> width,
      ToDoubleFunction<org.locationtech.jts.geom.Geometry> measure) {
    return measure(name, column, width, measure, (row, geometry) -> {});
  }

  private static Result measure(
      String name,
      Column column,
      Function<org.locationtech.jts.geom.Geometry, Width> width,
      ToDoubleFunction<org.locationtech.jts.geom.Geometry> measure,
      RowCheck check) {
    var storage = geometries(column);
    var wide = new Rows();
    var opposite = new Rows();
    boolean inDegrees = isInDegrees(storage);
    var numbers =
        doubles(
            name,
            storage.getSize(),
            row -> {
              var geometry = storage.getItemBoxed(row);
              if (geometry == null) {
                return null;
              }
              check.check(row, geometry);
              var shape = JtsGeometries.toJts(geometry);
              switch (inDegrees ? width.apply(shape) : Width.NORMAL) {
                case NORMAL -> {}
                case WIDE -> wide.add(row);
                case OPPOSITE -> {
                  opposite.add(row);
                  return null;
                }
              }
              return measure.applyAsDouble(shape);
            });
    return new Result(numbers, wide, opposite);
  }

  private static boolean isInDegrees(ColumnStorage<Geometry> storage) {
    return StorageType.ofStorage(storage) instanceof GeometryType type
        && Places.isLongitudeLatitude(type.crs());
  }

  private static Result change(
      String name,
      Column column,
      Function<org.locationtech.jts.geom.Geometry, org.locationtech.jts.geom.Geometry> function) {
    var storage = geometries(column);
    var type = (GeometryType) StorageType.ofStorage(storage);
    var wide = new Rows();
    boolean inDegrees = isInDegrees(storage);
    var builder = Builder.getForGeometry(type, storage.getSize());
    forEachRow(
        name,
        storage.getSize(),
        row -> {
          var geometry = storage.getItemBoxed(row);
          if (geometry == null) {
            return null;
          }
          var shape = JtsGeometries.toJts(geometry);
          if (inDegrees && widthOfShape(shape) == Width.WIDE) {
            wide.add(row);
          }
          return JtsGeometries.fromJts(function.apply(shape), type.crs());
        },
        builder::append);
    return new Result(builder.seal(), wide, new Rows());
  }

  /** A column of numbers, in which null and NaN are Nothing. */
  private static ColumnStorage<?> doubles(
      String name, long size, LongFunction<Double> calculation) {
    var builder =
        Builder.getForDouble(FloatType.FLOAT_64, size, BlackholeProblemAggregator.INSTANCE);
    forEachRow(
        name,
        size,
        calculation,
        result -> {
          if (result == null || result.isNaN()) {
            builder.appendNulls(1);
          } else {
            builder.appendDouble(result);
          }
        });
    return builder.seal();
  }

  /**
   * Calculates something for each row, on several threads, and hands the results over in the order
   * of the rows. It works in blocks: between them it can be stopped, and only one block of results
   * is held.
   *
   * @throws GeometryRowException for the first row that gives one
   */
  private static <R> void forEachRow(
      String name, long size, LongFunction<R> calculation, Consumer<R> receive) {
    long blocks = (size + BLOCK - 1) / BLOCK;
    var results = new Object[(int) Math.min(size, BLOCK)];
    try (var progress = ProgressReporter.createWithStep(name, blocks, 1)) {
      for (long start = 0; start < size; start += BLOCK) {
        long first = start;
        int length = (int) Math.min(BLOCK, size - start);
        IntStream.range(0, length)
            .parallel()
            .forEach(i -> results[i] = resultOrFailure(calculation, first + i));
        for (int i = 0; i < length; i++) {
          if (results[i] instanceof GeometryRowException failure) {
            throw failure;
          }
          @SuppressWarnings("unchecked")
          var result = (R) results[i];
          receive.accept(result);
        }
        // Looks whether it should stop, too.
        progress.advance();
      }
    }
  }

  private static Object resultOrFailure(LongFunction<?> calculation, long row) {
    try {
      return calculation.apply(row);
    } catch (GeometryRowException failure) {
      return failure;
    }
  }
}

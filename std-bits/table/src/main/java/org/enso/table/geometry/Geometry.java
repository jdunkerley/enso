package org.enso.table.geometry;

import java.lang.invoke.MethodHandles;
import java.lang.invoke.VarHandle;
import java.nio.ByteOrder;
import java.util.Arrays;
import org.enso.base.polyglot.ValueWithEquality;

/**
 * A geometry: a point, a line, a polygon or several of them, with the number of its coordinate
 * system. It never changes.
 *
 * <p>It is kept as WKB, which it may share with the column it is in. Calculations are not here, but
 * in {@code Standard.Geo}.
 */
public final class Geometry implements ValueWithEquality {
  /* Note [The One Form Of A Geometry]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Two geometries are equal if they have the same kind, the same points in the same order and the
   * same coordinate system. So that this is the equality of their bytes, every geometry is brought
   * into one form (`WkbNormaliser`): ISO WKB, little-endian, without a coordinate system inside,
   * with 0.0 for -0.0 and one NaN for the coordinates of an empty point. It is the form that DuckDB
   * gives and takes, so that its bytes are only checked.
   */

  /**
   * The number of the coordinate system in longitude and latitude (WGS 84), which is the default.
   */
  public static final int LONGITUDE_LATITUDE = 4326;

  private static final VarHandle LONGS =
      MethodHandles.byteArrayViewVarHandle(long[].class, ByteOrder.LITTLE_ENDIAN);

  /** The bytes of a point: the byte order, the kind and two coordinates. */
  private static final int POINT_LENGTH = 1 + Integer.BYTES + 2 * Double.BYTES;

  private final byte[] bytes;
  private final int start;
  private final int length;
  private final int crs;
  private int hash;

  private Geometry(byte[] bytes, int start, int length, int crs) {
    this.bytes = bytes;
    this.start = start;
    this.length = length;
    this.crs = crs;
  }

  /**
   * @param wkb the geometry as WKB or EWKB, which is not changed afterwards
   * @param crs the EPSG number of its coordinate system
   */
  public static Geometry fromWkb(byte[] wkb, int crs) {
    var normal = WkbNormaliser.normalise(wkb, crs);
    return new Geometry(normal, 0, normal.length, crs);
  }

  /** A part of bytes that are in the one form already. */
  static Geometry ofNormalised(byte[] bytes, int start, int length, int crs) {
    return new Geometry(bytes, start, length, crs);
  }

  public static Geometry point(double x, double y, int crs) {
    var bytes = new byte[POINT_LENGTH];
    bytes[0] = 1;
    bytes[1] = 1;
    LONGS.set(bytes, 5, WkbNormaliser.normalBits(Double.doubleToRawLongBits(x)));
    LONGS.set(bytes, 5 + Double.BYTES, WkbNormaliser.normalBits(Double.doubleToRawLongBits(y)));
    return new Geometry(bytes, 0, POINT_LENGTH, crs);
  }

  /** The EPSG number of the coordinate system. */
  public int getCrs() {
    return crs;
  }

  /** The name of the kind, as in WKT: {@code POINT}, {@code MULTIPOLYGON}. */
  public String getKind() {
    return reader().kind().name();
  }

  public boolean isEmpty() {
    return countPoints() == 0;
  }

  /** The number of points that it is made of. */
  public long countPoints() {
    return GeometryWriter.countPoints(reader());
  }

  /**
   * The first coordinate of a point, its longitude; or null if this is not a point with a place.
   */
  public Double getX() {
    return coordinate(0);
  }

  /**
   * The second coordinate of a point, its latitude; or null if this is not a point with a place.
   */
  public Double getY() {
    return coordinate(1);
  }

  private Double coordinate(int index) {
    var reader = reader();
    if (reader.kind() != GeometryKind.POINT || isEmpty()) {
      return null;
    }
    return Double.longBitsToDouble((long) LONGS.get(bytes, start + 5 + index * Double.BYTES));
  }

  public byte[] toWkb() {
    return Arrays.copyOfRange(bytes, start, start + length);
  }

  /** The whole geometry as WKT. */
  public String toWkt() {
    return GeometryWriter.toWkt(reader());
  }

  /** As WKT if it is a point, else its kind and its size: {@code POLYGON (412 points)}. */
  public String toDisplayText() {
    return GeometryWriter.toDisplayText(reader());
  }

  /**
   * As a GeoJSON geometry. One that is not in longitude and latitude, which GeoJSON expects, says
   * so in a member {@code crs}, as GeoJSON did before RFC 7946.
   */
  public String toGeoJson() {
    return isPlaced() ? GeometryWriter.toGeoJson(reader(), crs) : "null";
  }

  /**
   * Whether each of its points has a longitude and a latitude, or it is empty. One with NaN or
   * infinity there has no GeoJSON: it is {@code null}.
   */
  public boolean isPlaced() {
    return GeometryWriter.isPlaced(reader());
  }

  /** The same geometry with bytes of its own, so that it does not hold on to those of a column. */
  public Geometry detached() {
    return length == bytes.length ? this : new Geometry(toWkb(), 0, length, crs);
  }

  int length() {
    return length;
  }

  void copyTo(byte[] target, int at) {
    System.arraycopy(bytes, start, target, at, length);
  }

  private WkbReader reader() {
    return new WkbReader(bytes, start);
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof Geometry that
        && crs == that.crs
        && Arrays.equals(
            bytes, start, start + length, that.bytes, that.start, that.start + that.length);
  }

  @Override
  public int hashCode() {
    if (hash == 0) {
      long h = crs;
      int i = start;
      int end = start + length;
      for (; i + Long.BYTES <= end; i += Long.BYTES) {
        h = (h ^ (long) LONGS.get(bytes, i)) * 0x9E3779B97F4A7C15L;
        h ^= h >>> 32;
      }
      for (; i < end; i++) {
        h = h * 31 + bytes[i];
      }
      int folded = Long.hashCode(h);
      hash = folded == 0 ? 1 : folded;
    }
    return hash;
  }

  @Override
  public String toString() {
    return toWkt();
  }
}

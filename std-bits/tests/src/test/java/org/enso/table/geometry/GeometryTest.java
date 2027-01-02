package org.enso.table.geometry;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.HexFormat;
import java.util.List;
import java.util.Random;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.AnyObjectType;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.problems.BlackholeProblemAggregator;
import org.junit.Test;

public class GeometryTest {
  private static final int WGS84 = Geometry.LONGITUDE_LATITUDE;

  /** Writes WKB as another program may: in either byte order, with any type code. */
  private static final class Wkb {
    private final ByteBuffer out;

    Wkb(ByteOrder order) {
      out = ByteBuffer.allocate(4096).order(order);
    }

    Wkb start(int code) {
      out.put((byte) (out.order() == ByteOrder.LITTLE_ENDIAN ? 1 : 0)).putInt(code);
      return this;
    }

    Wkb count(int count) {
      out.putInt(count);
      return this;
    }

    Wkb numbers(double... numbers) {
      for (var number : numbers) {
        out.putDouble(number);
      }
      return this;
    }

    byte[] bytes() {
      return java.util.Arrays.copyOf(out.array(), out.position());
    }

    Geometry geometry() {
      return Geometry.fromWkb(bytes(), WGS84);
    }
  }

  private static Wkb wkb() {
    return new Wkb(ByteOrder.LITTLE_ENDIAN);
  }

  private static Wkb square(Wkb wkb) {
    return wkb.start(3).count(1).count(5).numbers(0, 0, 1, 0, 1, 1, 0, 1, 0, 0);
  }

  @Test
  public void aPoint() {
    var point = Geometry.point(-0.1167, 51.5103, WGS84);
    assertEquals("POINT", point.getKind());
    assertEquals(-0.1167, point.getX(), 0);
    assertEquals(51.5103, point.getY(), 0);
    assertEquals(1, point.countPoints());
    assertEquals("POINT (-0.1167 51.5103)", point.toWkt());
    assertEquals(point.toWkt(), point.toDisplayText());
    assertEquals("{\"type\":\"Point\",\"coordinates\":[-0.1167,51.5103]}", point.toGeoJson());
    assertEquals(point, Geometry.fromWkb(point.toWkb(), WGS84));
  }

  @Test
  public void everyKind() {
    var line = wkb().start(2).count(2).numbers(0, 0, 1, 1.5).geometry();
    assertEquals("LINESTRING (0 0, 1 1.5)", line.toWkt());
    assertEquals("LINESTRING (2 points)", line.toDisplayText());
    assertEquals("{\"type\":\"LineString\",\"coordinates\":[[0,0],[1,1.5]]}", line.toGeoJson());
    assertNull(line.getX());

    var square = square(wkb()).geometry();
    assertEquals("POLYGON ((0 0, 1 0, 1 1, 0 1, 0 0))", square.toWkt());
    assertEquals("POLYGON (5 points)", square.toDisplayText());
    assertEquals(
        "{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}",
        square.toGeoJson());

    var points = wkb().start(4).count(2).start(1).numbers(1, 2).start(1).numbers(3, 4).geometry();
    assertEquals("MULTIPOINT ((1 2), (3 4))", points.toWkt());
    assertEquals("{\"type\":\"MultiPoint\",\"coordinates\":[[1,2],[3,4]]}", points.toGeoJson());

    var lines = wkb().start(5).count(1).start(2).count(2).numbers(0, 0, 1, 1).geometry();
    assertEquals("MULTILINESTRING ((0 0, 1 1))", lines.toWkt());
    assertEquals(
        "{\"type\":\"MultiLineString\",\"coordinates\":[[[0,0],[1,1]]]}", lines.toGeoJson());

    var polygons = square(wkb().start(6).count(1)).geometry();
    assertEquals("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 1, 0 0)))", polygons.toWkt());
    assertEquals(
        "{\"type\":\"MultiPolygon\",\"coordinates\":[[[[0,0],[1,0],[1,1],[0,1],[0,0]]]]}",
        polygons.toGeoJson());

    var both = wkb().start(7).count(2).start(1).numbers(1, 2).start(2).count(0).geometry();
    assertEquals("GEOMETRYCOLLECTION (POINT (1 2), LINESTRING EMPTY)", both.toWkt());
    assertEquals(
        "{\"type\":\"GeometryCollection\",\"geometries\":[{\"type\":\"Point\",\"coordinates\":[1,2]},"
            + "{\"type\":\"LineString\",\"coordinates\":[]}]}",
        both.toGeoJson());
  }

  @Test
  public void emptyGeometries() {
    var point = wkb().start(1).numbers(Double.NaN, Double.NaN).geometry();
    assertTrue(point.isEmpty());
    assertNull(point.getX());
    assertEquals("POINT EMPTY", point.toWkt());
    assertEquals("{\"type\":\"Point\",\"coordinates\":[]}", point.toGeoJson());
    for (int code = 2; code <= 7; code++) {
      var empty = wkb().start(code).count(0).geometry();
      assertTrue(empty.isEmpty());
      assertEquals(empty.getKind() + " EMPTY", empty.toWkt());
      assertEquals(empty.toWkt(), empty.toDisplayText());
    }
    assertFalse(Geometry.point(0, 0, WGS84).isEmpty());
  }

  @Test
  public void numbersAreWrittenInFull() {
    assertEquals(
        "POINT (0.0000001 123456789012345680000)",
        Geometry.point(1e-7, 123456789012345680000.0, WGS84).toWkt());
    assertEquals("POINT (100 -3)", Geometry.point(100, -3, WGS84).toWkt());
  }

  @Test
  public void heightAndMeasure() {
    var withHeight = wkb().start(1001).numbers(1, 2, 3).geometry();
    assertEquals("POINT Z (1 2 3)", withHeight.toWkt());
    assertEquals("{\"type\":\"Point\",\"coordinates\":[1,2,3]}", withHeight.toGeoJson());
    var withMeasure = wkb().start(2001).numbers(1, 2, 3).geometry();
    assertEquals("POINT M (1 2 3)", withMeasure.toWkt());
    assertEquals("{\"type\":\"Point\",\"coordinates\":[1,2]}", withMeasure.toGeoJson());
    assertNotEquals(withHeight, withMeasure);
    assertEquals("POINT ZM (1 2 3 4)", wkb().start(3001).numbers(1, 2, 3, 4).geometry().toWkt());
  }

  @Test
  public void coordinatesThatAreNoNumberGiveValidJson() {
    var noHeight = wkb().start(1001).numbers(1, 2, Double.NaN).geometry();
    assertTrue(noHeight.isPlaced());
    assertEquals("{\"type\":\"Point\",\"coordinates\":[1,2]}", noHeight.toGeoJson());
    for (var wrong : new double[] {Double.NaN, Double.POSITIVE_INFINITY}) {
      var inALine = wkb().start(2).count(2).numbers(0, 0, 1, wrong);
      var inAPolygon = wkb().start(3).count(1).count(1).numbers(wrong, 1);
      var inACollection = wkb().start(7).count(2).start(1).numbers(1, 2).start(1).numbers(wrong, 2);
      for (var geometry : List.of(inALine, inAPolygon, inACollection)) {
        assertFalse(geometry.geometry().isPlaced());
        assertEquals("null", geometry.geometry().toGeoJson());
      }
    }
    assertTrue(wkb().start(7).count(0).geometry().isPlaced());
  }

  @Test
  public void oneFormForEveryWriter() {
    var expected = square(wkb().start(6).count(1)).geometry();
    var bigEndian = square(new Wkb(ByteOrder.BIG_ENDIAN).start(6).count(1)).geometry();
    assertEquals(expected, bigEndian);
    assertEquals(expected.hashCode(), bigEndian.hashCode());

    // EWKB, as PostGIS writes it: flags for the height and the coordinate system.
    var ewkb = wkb().start(0xA0000001).count(WGS84).numbers(1, 2, 3).geometry();
    assertEquals(wkb().start(1001).numbers(1, 2, 3).geometry(), ewkb);

    assertEquals(Geometry.point(0, 1, WGS84), wkb().start(1).numbers(-0.0, 1).geometry());
    assertEquals(Geometry.point(0, 1, WGS84), Geometry.point(-0.0, 1, WGS84));
    var otherNaN = Double.longBitsToDouble(0xFFF8000000000001L);
    assertEquals(
        wkb().start(1).numbers(Double.NaN, Double.NaN).geometry(),
        wkb().start(1).numbers(otherNaN, otherNaN).geometry());
  }

  @Test
  public void bytesInTheOneFormAreNotCopied() {
    var bytes = square(wkb()).bytes();
    assertSame(bytes, WkbNormaliser.normalise(bytes, WGS84));
  }

  @Test
  public void wrongBytes() {
    var good = square(wkb()).bytes();
    for (int length = 0; length < good.length; length++) {
      var part = java.util.Arrays.copyOf(good, length);
      assertThrows(InvalidGeometryException.class, () -> Geometry.fromWkb(part, WGS84));
    }
    assertThrows(
        InvalidGeometryException.class,
        () -> Geometry.fromWkb(java.util.Arrays.copyOf(good, good.length + 1), WGS84));
    // A curve, a line in a multipoint, more points than bytes, a negative number of points.
    assertThrows(InvalidGeometryException.class, () -> wkb().start(8).count(0).geometry());
    assertThrows(
        InvalidGeometryException.class, () -> wkb().start(4).count(1).start(2).count(0).geometry());
    assertThrows(
        InvalidGeometryException.class, () -> wkb().start(2).count(Integer.MAX_VALUE).geometry());
    assertThrows(InvalidGeometryException.class, () -> wkb().start(2).count(-1).geometry());
    var nested = wkb();
    for (int i = 0; i < 100; i++) {
      nested.start(7).count(1);
    }
    assertThrows(InvalidGeometryException.class, () -> nested.start(7).count(0).geometry());
  }

  @Test
  public void randomBytesGiveAnErrorAndNothingElse() {
    var random = new Random(1);
    var good = square(wkb().start(6).count(1)).bytes();
    for (int i = 0; i < 20_000; i++) {
      var bytes = good.clone();
      for (int j = 0; j < 3; j++) {
        bytes[random.nextInt(bytes.length)] = (byte) random.nextInt();
      }
      try {
        var geometry = Geometry.fromWkb(bytes, WGS84);
        geometry.toWkt();
        geometry.toGeoJson();
      } catch (InvalidGeometryException | CoordinateSystemMismatchException e) {
        // As it should be.
      }
    }
  }

  @Test
  public void otherCoordinateSystems() {
    var point = Geometry.point(530000, 180000, 27700);
    assertNotEquals(point, Geometry.point(530000, 180000, WGS84));
    assertEquals(
        "{\"type\":\"Point\",\"coordinates\":[530000,180000],"
            + "\"crs\":{\"type\":\"name\",\"properties\":{\"name\":\"EPSG:27700\"}}}",
        point.toGeoJson());
    assertThrows(
        CoordinateSystemMismatchException.class,
        () -> Geometry.fromWkb(wkb().start(0x20000001).count(27700).numbers(1, 2).bytes(), WGS84));
  }

  @Test
  public void aColumn() {
    var builder = Builder.getForGeometry(GeometryType.LONGITUDE_LATITUDE, 1);
    builder.appendNulls(2);
    int size = 100_000;
    for (int i = 0; i < size; i++) {
      builder.append(i % 10 == 0 ? null : Geometry.point(i, -i, WGS84));
    }
    // Larger than a page of the storage.
    int many = 2_000_000;
    var line = ByteBuffer.allocate(9 + 16 * many).order(ByteOrder.LITTLE_ENDIAN);
    line.put((byte) 1).putInt(2).putInt(many);
    builder.append(Geometry.fromWkb(line.array(), WGS84));
    builder.append(Geometry.point(7, 8, WGS84));
    builder.appendNulls(1);

    var column = builder.seal();
    assertEquals(GeometryType.LONGITUDE_LATITUDE, StorageType.ofStorage(column));
    assertEquals(size + 5, column.getSize());
    assertTrue(column.isNothing(0));
    assertNull(column.getItemBoxed(1));
    for (int i = 0; i < size; i++) {
      assertEquals(i % 10 == 0, column.isNothing(i + 2));
      assertEquals(i % 10 == 0 ? null : Geometry.point(i, -i, WGS84), column.getItemBoxed(i + 2));
    }
    assertEquals(many, column.getItemBoxed(size + 2).countPoints());
    assertEquals("POINT (7 8)", column.getItemBoxed(size + 3).toWkt());
    assertNull(column.getItemBoxed(size + 4));
    assertThrows(IndexOutOfBoundsException.class, () -> column.getItemBoxed(size + 5));

    var copy = Builder.getForGeometry(GeometryType.LONGITUDE_LATITUDE, 0);
    copy.appendBulkStorage(column);
    var copied = copy.seal();
    assertEquals(column.getSize(), copied.getSize());
    assertEquals("POINT (7 8)", copied.getItemBoxed(size + 3).detached().toWkt());
  }

  private static ColumnStorage<?> infer(Object... items) {
    var builder = Builder.getInferredBuilder(items.length, BlackholeProblemAggregator.INSTANCE);
    for (var item : items) {
      builder.append(item);
    }
    return builder.seal();
  }

  @Test
  public void theTypeIsInferred() {
    var point = Geometry.point(1, 2, 27700);
    assertEquals(new GeometryType(27700), StorageType.ofStorage(infer(null, point)));
    assertEquals(AnyObjectType.INSTANCE, StorageType.ofStorage(infer(point, "text")));
    assertEquals(AnyObjectType.INSTANCE, StorageType.ofStorage(infer(1L, point)));
    assertEquals(point, infer(point, "text").getItemBoxed(0));
    assertThrows(
        CoordinateSystemMismatchException.class, () -> infer(point, Geometry.point(1, 2, WGS84)));
  }

  @Test
  public void theBytesAreThoseOfOtherPrograms() {
    // SELECT hex(ST_AsWKB(ST_GeomFromText('POINT (1 2)'))) in DuckDB.
    var bytes = HexFormat.of().parseHex("0101000000000000000000f03f0000000000000040");
    assertEquals(Geometry.point(1, 2, WGS84), Geometry.fromWkb(bytes, WGS84));
  }
}

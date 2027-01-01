package org.enso.geo;

import java.util.function.Consumer;
import org.enso.table.geometry.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.LineString;
import org.locationtech.jts.geom.Polygon;
import org.locationtech.jts.io.ByteOrderValues;
import org.locationtech.jts.io.Ordinate;
import org.locationtech.jts.io.ParseException;
import org.locationtech.jts.io.WKBReader;
import org.locationtech.jts.io.WKBWriter;

/** From our geometries to those of JTS, which calculates with them, and back. */
final class JtsGeometries {
  private static final GeometryFactory FACTORY = new GeometryFactory();

  private JtsGeometries() {}

  static GeometryFactory factory() {
    return FACTORY;
  }

  static org.locationtech.jts.geom.Geometry toJts(Geometry geometry) {
    try {
      return new WKBReader(FACTORY).read(geometry.toWkb());
    } catch (ParseException e) {
      throw new IllegalStateException("A geometry that was checked cannot be read.", e);
    }
  }

  static Geometry fromJts(org.locationtech.jts.geom.Geometry geometry, int crs) {
    var ordinates = Ordinate.createXY();
    var first = geometry.getCoordinate();
    if (first != null && !Double.isNaN(first.getZ())) {
      ordinates.add(Ordinate.Z);
    }
    if (first != null && !Double.isNaN(first.getM())) {
      ordinates.add(Ordinate.M);
    }
    var writer = new WKBWriter(ordinates.size(), ByteOrderValues.LITTLE_ENDIAN);
    writer.setOutputOrdinates(ordinates);
    return Geometry.fromWkb(writer.write(geometry), crs);
  }

  static void forEachPolygon(
      org.locationtech.jts.geom.Geometry geometry, Consumer<Polygon> action) {
    if (geometry instanceof Polygon polygon) {
      action.accept(polygon);
    } else {
      forEachPart(geometry, part -> forEachPolygon(part, action));
    }
  }

  /** The lines themselves, and not the outlines of polygons. */
  static void forEachLine(
      org.locationtech.jts.geom.Geometry geometry, Consumer<LineString> action) {
    if (geometry instanceof LineString line) {
      action.accept(line);
    } else {
      forEachPart(geometry, part -> forEachLine(part, action));
    }
  }

  private static void forEachPart(
      org.locationtech.jts.geom.Geometry geometry,
      Consumer<org.locationtech.jts.geom.Geometry> action) {
    for (int i = 0; i < geometry.getNumGeometries(); i++) {
      var part = geometry.getGeometryN(i);
      if (part != geometry) {
        action.accept(part);
      }
    }
  }
}

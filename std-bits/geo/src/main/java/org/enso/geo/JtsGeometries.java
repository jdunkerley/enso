package org.enso.geo;

import java.util.function.Consumer;
import org.enso.table.geometry.Geometry;
import org.enso.table.geometry.Places;
import org.locationtech.jts.geom.CoordinateFilter;
import org.locationtech.jts.geom.CoordinateSequence;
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

  /** It has heights if any of its points has one. Those of the other points are NaN then. */
  static Geometry fromJts(org.locationtech.jts.geom.Geometry geometry, int crs) {
    boolean hasZ = false;
    boolean hasM = false;
    for (var point : geometry.getCoordinates()) {
      hasZ |= !Double.isNaN(point.getZ());
      hasM |= !Double.isNaN(point.getM());
    }
    var ordinates = Ordinate.createXY();
    if (hasZ) {
      ordinates.add(Ordinate.Z);
    }
    if (hasM) {
      ordinates.add(Ordinate.M);
    }
    var writer = new WKBWriter(ordinates.size(), ByteOrderValues.LITTLE_ENDIAN);
    writer.setOutputOrdinates(ordinates);
    return Geometry.fromWkb(writer.write(geometry), crs);
  }

  /** Takes back what rounding put over the limits of longitude and latitude. */
  static void snap(org.locationtech.jts.geom.Geometry geometry, int crs) {
    CoordinateFilter filter =
        point -> {
          point.setX(Places.snapX(point.getX(), crs));
          point.setY(Places.snapY(point.getY(), crs));
        };
    geometry.apply(filter);
    geometry.geometryChanged();
  }

  /** The most degrees of longitude between two points that an edge connects. */
  static double maximumEdgeWidth(org.locationtech.jts.geom.Geometry geometry) {
    var maximum = new double[1];
    Consumer<CoordinateSequence> measure =
        points -> {
          for (int i = 1; i < points.size(); i++) {
            maximum[0] = Math.max(maximum[0], Math.abs(points.getX(i) - points.getX(i - 1)));
          }
        };
    forEachLine(geometry, line -> measure.accept(line.getCoordinateSequence()));
    forEachPolygon(
        geometry,
        polygon -> {
          measure.accept(polygon.getExteriorRing().getCoordinateSequence());
          for (int i = 0; i < polygon.getNumInteriorRing(); i++) {
            measure.accept(polygon.getInteriorRingN(i).getCoordinateSequence());
          }
        });
    return maximum[0];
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

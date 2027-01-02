package org.enso.geo;

import net.sf.geographiclib.Geodesic;
import net.sf.geographiclib.GeodesicMask;
import net.sf.geographiclib.PolygonArea;
import org.enso.table.geometry.Places;
import org.locationtech.jts.geom.CoordinateSequence;
import org.locationtech.jts.geom.Geometry;

/**
 * Measures on the ellipsoid of WGS 84, in meters, for geometries in longitude and latitude. DuckDB
 * measures with the same library, GeographicLib.
 */
final class Ellipsoid {
  private static final Geodesic EARTH = Geodesic.WGS84;

  private Ellipsoid() {}

  static double distance(double lon1, double lat1, double lon2, double lat2) {
    return EARTH.Inverse(lat1, lon1, lat2, lon2, GeodesicMask.DISTANCE).s12;
  }

  /**
   * Whether two places are opposite points of the earth, but for rounding. There is no single
   * shortest line between such places. At a pole, every longitude is the same place.
   */
  static boolean areOpposite(double lon1, double lat1, double lon2, double lat2) {
    if (Math.abs(lat1 + lat2) > Places.TOLERANCE) {
      return false;
    }
    double turn = Math.IEEEremainder(lon2 - lon1 - 180, 360);
    return Math.abs(turn) * Math.cos(Math.toRadians(lat1)) <= Places.TOLERANCE;
  }

  /** The length of the lines; a polygon has none. */
  static double length(Geometry geometry) {
    var sum = new double[1];
    JtsGeometries.forEachLine(geometry, line -> sum[0] += length(line.getCoordinateSequence()));
    return sum[0];
  }

  private static double length(CoordinateSequence points) {
    double sum = 0;
    for (int i = 1; i < points.size(); i++) {
      sum += distance(points.getX(i - 1), points.getY(i - 1), points.getX(i), points.getY(i));
    }
    return sum;
  }

  /** The length of the borders of the polygons, with those of their holes. */
  static double perimeter(Geometry geometry) {
    var sum = new double[1];
    JtsGeometries.forEachPolygon(
        geometry,
        polygon -> {
          sum[0] += length(polygon.getExteriorRing().getCoordinateSequence());
          for (int i = 0; i < polygon.getNumInteriorRing(); i++) {
            sum[0] += length(polygon.getInteriorRingN(i).getCoordinateSequence());
          }
        });
    return sum[0];
  }

  /** The area of the polygons without their holes, in square meters. */
  static double area(Geometry geometry) {
    var sum = new double[1];
    JtsGeometries.forEachPolygon(
        geometry,
        polygon -> {
          sum[0] += area(polygon.getExteriorRing().getCoordinateSequence());
          for (int i = 0; i < polygon.getNumInteriorRing(); i++) {
            sum[0] -= area(polygon.getInteriorRingN(i).getCoordinateSequence());
          }
        });
    return sum[0];
  }

  private static double area(CoordinateSequence ring) {
    var area = new PolygonArea(EARTH, false);
    // The last point of a ring is the first one again.
    for (int i = 0; i < ring.size() - 1; i++) {
      area.AddPoint(ring.getY(i), ring.getX(i));
    }
    // Signed, as the points may go around in either direction.
    return Math.abs(area.Compute(false, true).area);
  }
}

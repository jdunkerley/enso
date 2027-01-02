package org.enso.table.geometry;

/**
 * What longitudes and latitudes can be. Other coordinate systems have limits that we do not know.
 */
public final class Places {
  private static final double MAX_LONGITUDE = 180;
  private static final double MAX_LATITUDE = 90;

  /** How far rounding may take a number over its limit, in degrees: a tenth of a millimeter. */
  private static final double TOLERANCE = 1e-9;

  private Places() {}

  /**
   * Whether the coordinates are degrees on the ellipsoid of GPS, or nearly: WGS 84, NAD83, ETRS89.
   */
  public static boolean isLongitudeLatitude(int crs) {
    return crs == Geometry.LONGITUDE_LATITUDE || crs == 4269 || crs == 4258;
  }

  /** The first coordinate, without what rounding took over the limit. */
  public static double snapX(double x, int crs) {
    return snap(x, MAX_LONGITUDE, crs);
  }

  /** The second coordinate, without what rounding took over the limit. */
  public static double snapY(double y, int crs) {
    return snap(y, MAX_LATITUDE, crs);
  }

  private static double snap(double value, double limit, int crs) {
    double over = Math.abs(value) - limit;
    return crs == Geometry.LONGITUDE_LATITUDE && over > 0 && over <= TOLERANCE
        ? Math.copySign(limit, value)
        : value;
  }

  /**
   * @return why these coordinates are no place in their coordinate system, or null if they are one
   */
  public static String findProblem(double x, double y, int crs) {
    if (!Double.isFinite(x) || !Double.isFinite(y)) {
      return x + ", " + y + " is not a place.";
    }
    if (crs != Geometry.LONGITUDE_LATITUDE
        || (isWithin(x, MAX_LONGITUDE) && isWithin(y, MAX_LATITUDE))) {
      return null;
    }
    return "there is no longitude " + x + " with latitude " + y + ". " + hint(x, y);
  }

  private static String hint(double x, double y) {
    if (isWithin(x, MAX_LATITUDE) && isWithin(y, MAX_LONGITUDE)) {
      return "Longitude and latitude look swapped: the longitude comes first.";
    }
    if (x > 0 && isWithin(x, 2 * MAX_LONGITUDE) && isWithin(y, MAX_LATITUDE)) {
      return "Longitudes go from -180 to 180 here: subtract 360 from those above 180.";
    }
    return "If this is a national grid or another system, set `coordinate_system`.";
  }

  private static boolean isWithin(double value, double limit) {
    return Math.abs(value) <= limit + TOLERANCE;
  }
}

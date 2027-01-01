package org.enso.table.geometry;

/** The kinds of geometry, in the order of their codes in WKB (1 to 7). */
public enum GeometryKind {
  POINT("Point"),
  LINESTRING("LineString"),
  POLYGON("Polygon"),
  MULTIPOINT("MultiPoint"),
  MULTILINESTRING("MultiLineString"),
  MULTIPOLYGON("MultiPolygon"),
  GEOMETRYCOLLECTION("GeometryCollection");

  private static final GeometryKind[] KINDS = values();

  private final String geoJsonName;

  GeometryKind(String geoJsonName) {
    this.geoJsonName = geoJsonName;
  }

  /** The name in GeoJSON; the name of the constant is the one in WKT. */
  String geoJsonName() {
    return geoJsonName;
  }

  /** The kind with this code in WKB, without the dimensions. */
  static GeometryKind ofCode(int code) {
    if (code < 1 || code > KINDS.length) {
      throw new InvalidGeometryException(
          "Geometries of type " + code + " in WKB (such as curves) are not supported.");
    }
    return KINDS[code - 1];
  }

  /** The kind that every part of this one has, or null if they may differ. */
  GeometryKind partKind() {
    return switch (this) {
      case MULTIPOINT -> POINT;
      case MULTILINESTRING -> LINESTRING;
      case MULTIPOLYGON -> POLYGON;
      default -> null;
    };
  }
}

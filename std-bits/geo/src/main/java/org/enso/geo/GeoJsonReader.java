package org.enso.geo;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import java.util.function.IntFunction;
import org.enso.geo.SpatialEngine.GeometryText;
import org.enso.table.geometry.Geometry;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.LinearRing;
import org.locationtech.jts.geom.Polygon;

/** Reads a geometry of GeoJSON. */
final class GeoJsonReader {
  private static final ObjectMapper MAPPER =
      new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
  private static final GeometryFactory FACTORY = JtsGeometries.factory();
  private static final int MAX_DEPTH = 32;

  private GeoJsonReader() {}

  /**
   * @param defaultCrs the coordinate system of a geometry that does not say one
   * @throws IllegalArgumentException if the text is not a geometry of GeoJSON
   */
  static GeometryText read(String text, int defaultCrs) {
    JsonNode json;
    try {
      json = MAPPER.readTree(text);
    } catch (JsonProcessingException e) {
      throw new IllegalArgumentException("it is not one value of JSON.");
    }
    return new GeometryText(geometry(json, 0), coordinateSystem(json, defaultCrs));
  }

  /** From the member {@code crs} of older GeoJSON, which we write too. */
  private static int coordinateSystem(JsonNode json, int defaultCrs) {
    var crs = json.get("crs");
    if (crs == null || crs.isNull()) {
      return defaultCrs;
    }
    var name = crs.path("properties").path("name").asText();
    if (name.endsWith("CRS84")) {
      return Geometry.LONGITUDE_LATITUDE;
    }
    // `EPSG:27700`, or `urn:ogc:def:crs:EPSG::27700`.
    if (name.contains("EPSG:")) {
      try {
        return Integer.parseInt(name.substring(name.lastIndexOf(':') + 1));
      } catch (NumberFormatException e) {
        // It is not a number that we know.
      }
    }
    throw new IllegalArgumentException("its coordinate system '" + name + "' is not known.");
  }

  private static org.locationtech.jts.geom.Geometry geometry(JsonNode json, int depth) {
    if (depth > MAX_DEPTH) {
      throw new IllegalArgumentException("its collections are nested too deeply.");
    }
    var type = json.path("type").asText();
    var coordinates = json.path("coordinates");
    return switch (type) {
      case "Point" ->
          coordinates.isArray() && coordinates.isEmpty()
              ? FACTORY.createPoint()
              : FACTORY.createPoint(coordinate(coordinates));
      case "LineString" -> FACTORY.createLineString(line(coordinates));
      case "Polygon" -> polygon(coordinates);
      case "MultiPoint" -> FACTORY.createMultiPointFromCoords(line(coordinates));
      case "MultiLineString" ->
          FACTORY.createMultiLineString(
              parts(
                  coordinates,
                  part -> FACTORY.createLineString(line(part)),
                  org.locationtech.jts.geom.LineString[]::new));
      case "MultiPolygon" ->
          FACTORY.createMultiPolygon(parts(coordinates, GeoJsonReader::polygon, Polygon[]::new));
      case "GeometryCollection" ->
          FACTORY.createGeometryCollection(
              parts(
                  json.path("geometries"),
                  part -> geometry(part, depth + 1),
                  org.locationtech.jts.geom.Geometry[]::new));
      case "Feature", "FeatureCollection" ->
          throw new IllegalArgumentException(
              "it is a whole " + type + ", and not a geometry. Take its member `geometry`.");
      default -> throw new IllegalArgumentException("it is not a geometry of GeoJSON.");
    };
  }

  private static Polygon polygon(JsonNode json) {
    var rings = parts(json, ring -> FACTORY.createLinearRing(line(ring)), LinearRing[]::new);
    if (rings.length == 0) {
      return FACTORY.createPolygon();
    }
    var holes = java.util.Arrays.copyOfRange(rings, 1, rings.length);
    return FACTORY.createPolygon(rings[0], holes);
  }

  private static Coordinate[] line(JsonNode json) {
    return parts(json, GeoJsonReader::coordinate, Coordinate[]::new);
  }

  private static <T> T[] parts(JsonNode json, Function<JsonNode, T> read, IntFunction<T[]> array) {
    if (!json.isArray()) {
      throw new IllegalArgumentException("it has no coordinates.");
    }
    List<T> parts = new ArrayList<>(json.size());
    for (var part : json) {
      parts.add(read.apply(part));
    }
    return parts.toArray(array);
  }

  private static Coordinate coordinate(JsonNode json) {
    if (json.size() < 2 || !json.get(0).isNumber() || !json.get(1).isNumber()) {
      throw new IllegalArgumentException("a position in it is not two numbers.");
    }
    double x = json.get(0).asDouble();
    double y = json.get(1).asDouble();
    return json.size() > 2 && json.get(2).isNumber()
        ? new Coordinate(x, y, json.get(2).asDouble())
        : new Coordinate(x, y);
  }
}

package org.enso.table.geometry;

import java.math.BigDecimal;
import org.enso.table.geometry.WkbReader.Header;

/** Writes geometries as WKT and GeoJSON. */
final class GeometryWriter {
  private GeometryWriter() {}

  static long countPoints(WkbReader in) {
    var header = in.readHeader();
    return switch (header.kind()) {
      case POINT -> {
        var point = new double[4];
        in.readPoint(point, header);
        yield isEmptyPoint(point) ? 0 : 1;
      }
      case LINESTRING -> countAndSkip(in, header);
      case POLYGON -> {
        long sum = 0;
        for (int i = in.readCount(); i > 0; i--) {
          sum += countAndSkip(in, header);
        }
        yield sum;
      }
      default -> {
        long sum = 0;
        for (int i = in.readCount(); i > 0; i--) {
          sum += countPoints(in);
        }
        yield sum;
      }
    };
  }

  private static long countAndSkip(WkbReader in, Header header) {
    int count = in.readCount();
    in.skipPoints(count, header);
    return count;
  }

  private static boolean isEmptyPoint(double[] point) {
    return Double.isNaN(point[0]) && Double.isNaN(point[1]);
  }

  static String toDisplayText(WkbReader in) {
    var kind = in.kind();
    if (kind == GeometryKind.POINT) {
      return toWkt(in);
    }
    long points = countPoints(in);
    if (points == 0) {
      return kind + " EMPTY";
    }
    return kind + " (" + points + (points == 1 ? " point)" : " points)");
  }

  static String toWkt(WkbReader in) {
    var out = new StringBuilder();
    writeWkt(in, out);
    return out.toString();
  }

  private static void writeWkt(WkbReader in, StringBuilder out) {
    var header = in.readHeader();
    out.append(header.kind());
    if (header.hasZ() || header.hasM()) {
      out.append(header.hasZ() ? (header.hasM() ? " ZM" : " Z") : " M");
    }
    out.append(' ');
    if (header.kind() == GeometryKind.GEOMETRYCOLLECTION) {
      int parts = in.readCount();
      if (parts == 0) {
        out.append("EMPTY");
        return;
      }
      for (int i = 0; i < parts; i++) {
        out.append(i == 0 ? "(" : ", ");
        writeWkt(in, out);
      }
      out.append(')');
    } else {
      writeWktBody(in, header, out);
    }
  }

  private static void writeWktBody(WkbReader in, Header header, StringBuilder out) {
    switch (header.kind()) {
      case POINT -> {
        var point = new double[4];
        in.readPoint(point, header);
        if (isEmptyPoint(point)) {
          out.append("EMPTY");
        } else {
          out.append('(');
          writeNumbers(point, header.coordinates(), " ", out);
          out.append(')');
        }
      }
      case LINESTRING -> writeWktPoints(in, header, out);
      default -> {
        int parts = in.readCount();
        if (parts == 0) {
          out.append("EMPTY");
          return;
        }
        for (int i = 0; i < parts; i++) {
          out.append(i == 0 ? "(" : ", ");
          if (header.kind() == GeometryKind.POLYGON) {
            writeWktPoints(in, header, out);
          } else {
            writeWktBody(in, in.readHeader(), out);
          }
        }
        out.append(')');
      }
    }
  }

  private static void writeWktPoints(WkbReader in, Header header, StringBuilder out) {
    int count = in.readCount();
    if (count == 0) {
      out.append("EMPTY");
      return;
    }
    var point = new double[4];
    for (int i = 0; i < count; i++) {
      out.append(i == 0 ? "(" : ", ");
      in.readPoint(point, header);
      writeNumbers(point, header.coordinates(), " ", out);
    }
    out.append(')');
  }

  /** Whether each point of a geometry has a longitude and a latitude, or it is empty. */
  static boolean isPlaced(WkbReader in) {
    var header = in.readHeader();
    boolean result = true;
    switch (header.kind()) {
      case POINT -> {
        var point = new double[4];
        in.readPoint(point, header);
        result = isEmptyPoint(point) || isPlaced(point);
      }
      case LINESTRING -> result = arePlaced(in, header);
      case POLYGON -> {
        for (int i = in.readCount(); i > 0; i--) {
          result &= arePlaced(in, header);
        }
      }
      default -> {
        for (int i = in.readCount(); i > 0; i--) {
          result &= isPlaced(in);
        }
      }
    }
    return result;
  }

  private static boolean arePlaced(WkbReader in, Header header) {
    var point = new double[4];
    boolean result = true;
    for (int i = in.readCount(); i > 0; i--) {
      in.readPoint(point, header);
      result &= isPlaced(point);
    }
    return result;
  }

  private static boolean isPlaced(double[] point) {
    return Double.isFinite(point[0]) && Double.isFinite(point[1]);
  }

  static String toGeoJson(WkbReader in, int crs) {
    var out = new StringBuilder();
    writeGeoJson(in, out);
    if (crs != Geometry.LONGITUDE_LATITUDE) {
      out.setLength(out.length() - 1);
      out.append(",\"crs\":{\"type\":\"name\",\"properties\":{\"name\":\"EPSG:")
          .append(crs)
          .append("\"}}}");
    }
    return out.toString();
  }

  private static void writeGeoJson(WkbReader in, StringBuilder out) {
    var header = in.readHeader();
    out.append("{\"type\":\"").append(header.kind().geoJsonName()).append("\",");
    if (header.kind() == GeometryKind.GEOMETRYCOLLECTION) {
      out.append("\"geometries\":[");
      int parts = in.readCount();
      for (int i = 0; i < parts; i++) {
        if (i > 0) {
          out.append(',');
        }
        writeGeoJson(in, out);
      }
      out.append("]}");
    } else {
      out.append("\"coordinates\":");
      writeGeoJsonBody(in, header, out);
      out.append('}');
    }
  }

  private static void writeGeoJsonBody(WkbReader in, Header header, StringBuilder out) {
    switch (header.kind()) {
      case POINT -> writeGeoJsonPoint(in, header, new double[4], out);
      case LINESTRING -> writeGeoJsonPoints(in, header, out);
      default -> {
        out.append('[');
        int parts = in.readCount();
        for (int i = 0; i < parts; i++) {
          if (i > 0) {
            out.append(',');
          }
          if (header.kind() == GeometryKind.POLYGON) {
            writeGeoJsonPoints(in, header, out);
          } else {
            writeGeoJsonBody(in, in.readHeader(), out);
          }
        }
        out.append(']');
      }
    }
  }

  private static void writeGeoJsonPoints(WkbReader in, Header header, StringBuilder out) {
    var point = new double[4];
    out.append('[');
    int count = in.readCount();
    for (int i = 0; i < count; i++) {
      if (i > 0) {
        out.append(',');
      }
      writeGeoJsonPoint(in, header, point, out);
    }
    out.append(']');
  }

  /** A point of GeoJSON can have a height, but no measure (M), and JSON has no NaN. */
  private static void writeGeoJsonPoint(
      WkbReader in, Header header, double[] point, StringBuilder out) {
    in.readPoint(point, header);
    out.append('[');
    if (!isEmptyPoint(point)) {
      boolean hasHeight = header.hasZ() && Double.isFinite(point[2]);
      writeNumbers(point, hasHeight ? 3 : 2, ",", out);
    }
    out.append(']');
  }

  private static void writeNumbers(
      double[] numbers, int count, String separator, StringBuilder out) {
    for (int i = 0; i < count; i++) {
      if (i > 0) {
        out.append(separator);
      }
      writeNumber(numbers[i], out);
    }
  }

  /** The shortest text that reads back as the same number, never with an exponent. */
  private static void writeNumber(double number, StringBuilder out) {
    long whole = (long) number;
    if (whole == number && Math.abs(number) < 1e15) {
      out.append(whole);
      return;
    }
    var text = Double.toString(number);
    out.append(
        text.indexOf('E') < 0 || !Double.isFinite(number)
            ? text
            : new BigDecimal(text).stripTrailingZeros().toPlainString());
  }
}

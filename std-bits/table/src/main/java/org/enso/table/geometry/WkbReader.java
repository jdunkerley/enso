package org.enso.table.geometry;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Reads a geometry that is in the one form (Note [The One Form Of A Geometry]) from its start. */
final class WkbReader {
  private final ByteBuffer in;

  WkbReader(byte[] bytes, int start) {
    in = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).position(start);
  }

  record Header(GeometryKind kind, boolean hasZ, boolean hasM) {
    int coordinates() {
      return 2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0);
    }
  }

  /** The kind of the geometry that comes next. */
  GeometryKind kind() {
    return GeometryKind.ofCode(in.getInt(in.position() + 1) % 1000);
  }

  Header readHeader() {
    in.get();
    int code = in.getInt();
    int dimensions = code / 1000;
    return new Header(
        GeometryKind.ofCode(code % 1000),
        dimensions == 1 || dimensions == 3,
        dimensions == 2 || dimensions == 3);
  }

  int readCount() {
    return in.getInt();
  }

  void readPoint(double[] point, Header header) {
    for (int i = 0; i < header.coordinates(); i++) {
      point[i] = in.getDouble();
    }
  }

  void skipPoints(long count, Header header) {
    in.position(Math.toIntExact(in.position() + count * header.coordinates() * Double.BYTES));
  }
}

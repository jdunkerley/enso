package org.enso.table.geometry;

import java.nio.BufferUnderflowException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/** Checks WKB, and brings it into the one form: Note [The One Form Of A Geometry]. */
final class WkbNormaliser {
  // The flags of EWKB, which PostGIS writes.
  private static final int EWKB_Z = 0x80000000;
  private static final int EWKB_M = 0x40000000;
  private static final int EWKB_SRID = 0x20000000;

  private static final int MAX_DEPTH = 32;
  private static final long NAN = Double.doubleToLongBits(Double.NaN);

  private final ByteBuffer in;
  private final int crs;

  /** Where the normal form goes, once the input was seen to differ from it. */
  private ByteBuffer out;

  private WkbNormaliser(byte[] wkb, int crs) {
    this.in = ByteBuffer.wrap(wkb);
    this.crs = crs;
  }

  /** The bytes themselves if they are in the one form already. */
  static byte[] normalise(byte[] wkb, int crs) {
    var normaliser = new WkbNormaliser(wkb, crs);
    try {
      normaliser.geometry(null, 0);
    } catch (BufferUnderflowException e) {
      throw new InvalidGeometryException("The bytes of a geometry (WKB) end too early.");
    }
    if (normaliser.in.hasRemaining()) {
      throw new InvalidGeometryException("The bytes of a geometry (WKB) go on after its end.");
    }
    return normaliser.out == null
        ? wkb
        : Arrays.copyOf(normaliser.out.array(), normaliser.out.position());
  }

  static long normalBits(long bits) {
    if (bits == Long.MIN_VALUE) {
      return 0; // -0.0
    }
    return Double.isNaN(Double.longBitsToDouble(bits)) ? NAN : bits;
  }

  private void geometry(GeometryKind expected, int depth) {
    if (depth > MAX_DEPTH) {
      throw new InvalidGeometryException("The collections of a geometry are nested too deeply.");
    }
    int start = in.position();
    byte order = in.get();
    if (order != 0 && order != 1) {
      throw new InvalidGeometryException("These bytes are not a geometry (WKB).");
    }
    in.order(order == 1 ? ByteOrder.LITTLE_ENDIAN : ByteOrder.BIG_ENDIAN);
    int code = in.getInt();
    boolean hasZ = (code & EWKB_Z) != 0;
    boolean hasM = (code & EWKB_M) != 0;
    boolean hasSrid = (code & EWKB_SRID) != 0;
    int isoCode = code & ~(EWKB_Z | EWKB_M | EWKB_SRID);
    int dimensions = isoCode / 1000;
    if (dimensions > 3) {
      throw new InvalidGeometryException("These bytes are not a geometry (WKB).");
    }
    hasZ |= dimensions == 1 || dimensions == 3;
    hasM |= dimensions == 2 || dimensions == 3;
    var kind = GeometryKind.ofCode(isoCode % 1000);
    if (expected != null && kind != expected) {
      throw new InvalidGeometryException(
          "A part of a geometry is a " + kind + " in the wrong place.");
    }
    if (hasSrid) {
      int srid = in.getInt();
      if (srid != 0 && srid != crs) {
        throw new CoordinateSystemMismatchException(srid, crs);
      }
    }

    int normalCode = kind.ordinal() + 1 + (hasZ ? 1000 : 0) + (hasM ? 2000 : 0);
    if (out == null && (order != 1 || code != normalCode)) {
      startOutput(start);
    }
    if (out != null) {
      out.put((byte) 1).putInt(normalCode);
    }

    int coordinates = 2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0);
    switch (kind) {
      case POINT -> numbers(coordinates);
      case LINESTRING -> numbers((long) count() * coordinates);
      case POLYGON -> {
        int rings = count();
        for (int i = 0; i < rings; i++) {
          numbers((long) count() * coordinates);
        }
      }
      default -> {
        int parts = count();
        var inputOrder = in.order();
        for (int i = 0; i < parts; i++) {
          geometry(kind.partKind(), depth + 1);
        }
        in.order(inputOrder);
      }
    }
  }

  /** The input up to {@code end} was in the one form. */
  private void startOutput(int end) {
    out = ByteBuffer.allocate(in.capacity()).order(ByteOrder.LITTLE_ENDIAN);
    out.put(in.array(), 0, end);
  }

  private int count() {
    int count = in.getInt();
    if (count < 0) {
      throw new InvalidGeometryException("These bytes are not a geometry (WKB).");
    }
    if (out != null) {
      out.putInt(count);
    }
    return count;
  }

  private void numbers(long count) {
    if (count * Double.BYTES > in.remaining()) {
      throw new BufferUnderflowException();
    }
    for (long i = 0; i < count; i++) {
      long bits = in.getLong();
      long normal = normalBits(bits);
      if (out == null && normal != bits) {
        startOutput(in.position() - Long.BYTES);
      }
      if (out != null) {
        out.putLong(normal);
      }
    }
  }
}

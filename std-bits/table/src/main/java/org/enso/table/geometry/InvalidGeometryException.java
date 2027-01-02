package org.enso.table.geometry;

/** Bytes that are no geometry, or one of a kind we do not know. */
public final class InvalidGeometryException extends IllegalArgumentException {
  InvalidGeometryException(String message) {
    super(message);
  }
}

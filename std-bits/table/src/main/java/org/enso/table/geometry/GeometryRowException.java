package org.enso.table.geometry;

/** A value in one row cannot be used. The message starts with the number of the row. */
public final class GeometryRowException extends IllegalArgumentException {
  public GeometryRowException(long row, String message) {
    super("Row " + row + ": " + message);
  }
}

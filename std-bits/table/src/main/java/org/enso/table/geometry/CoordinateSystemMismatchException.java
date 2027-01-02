package org.enso.table.geometry;

/** Geometries in two coordinate systems met, in a column or in a comparison. */
public final class CoordinateSystemMismatchException extends IllegalArgumentException {
  private final int left;
  private final int right;

  public CoordinateSystemMismatchException(int left, int right) {
    super("Geometries in EPSG:" + left + " and EPSG:" + right + " met.");
    this.left = left;
    this.right = right;
  }

  public int getLeft() {
    return left;
  }

  public int getRight() {
    return right;
  }
}

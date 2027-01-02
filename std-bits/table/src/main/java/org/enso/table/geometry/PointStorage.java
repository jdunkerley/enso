package org.enso.table.geometry;

import org.enso.table.data.column.operation.cast.CastOperation;
import org.enso.table.data.column.storage.ColumnDoubleStorage;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.table.Column;
import org.enso.table.problems.BlackholeProblemAggregator;
import org.graalvm.polyglot.Context;

/** Points made from two columns of numbers, which are not copied. */
public final class PointStorage implements ColumnStorage<Geometry> {
  private final long uniqueKey = ColumnStorage.getNextUniqueKey();
  private final GeometryType type;
  private final ColumnDoubleStorage x;
  private final ColumnDoubleStorage y;

  private PointStorage(GeometryType type, ColumnDoubleStorage x, ColumnDoubleStorage y) {
    this.type = type;
    this.x = x;
    this.y = y;
  }

  /**
   * @param x the longitudes, or the first coordinates in another system
   * @param y the latitudes, or the second coordinates
   * @throws GeometryRowException if a row has numbers that are no place
   */
  public static PointStorage of(Column x, Column y, int crs) {
    var points = new PointStorage(new GeometryType(crs), toDoubles(x), toDoubles(y));
    points.checkPlaces();
    return points;
  }

  private static ColumnDoubleStorage toDoubles(Column column) {
    return FloatType.FLOAT_64.asTypedStorage(
        CastOperation.apply(column, FloatType.FLOAT_64, BlackholeProblemAggregator.INSTANCE)
            .getStorage());
  }

  private void checkPlaces() {
    var context = Context.getCurrent();
    for (long i = 0; i < getSize(); i++) {
      if (!isNothing(i)) {
        var problem = Places.findProblem(x.getItemAsDouble(i), y.getItemAsDouble(i), type.crs());
        if (problem != null) {
          throw new GeometryRowException(i, problem);
        }
      }
      context.safepoint();
    }
  }

  @Override
  public long uniqueKey() {
    return uniqueKey;
  }

  @Override
  public long getSize() {
    return x.getSize();
  }

  @Override
  public char typeChar() {
    return type.typeChar();
  }

  @Override
  public long typeSize() {
    return type.size();
  }

  @Override
  public boolean isNothing(long index) {
    return x.isNothing(index) || y.isNothing(index);
  }

  @Override
  public Geometry getItemBoxed(long index) {
    if (isNothing(index)) {
      return null;
    }
    int crs = type.crs();
    return Geometry.point(
        Places.snapX(x.getItemAsDouble(index), crs),
        Places.snapY(y.getItemAsDouble(index), crs),
        crs);
  }
}

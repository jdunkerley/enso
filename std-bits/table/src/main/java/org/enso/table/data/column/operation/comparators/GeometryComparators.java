package org.enso.table.data.column.operation.comparators;

import org.enso.table.data.column.operation.BinaryOperationTyped;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;

/** Geometries are equal or not, but none is before another. */
final class GeometryComparators {
  private GeometryComparators() {}

  static BinaryOperationTyped<Boolean> eq(GeometryType type, Object right) {
    checkSameSystem(type, right);
    return new GenericComparators<>(type, Object::equals, false);
  }

  static BinaryOperationTyped<Boolean> notEq(GeometryType type, Object right) {
    checkSameSystem(type, right);
    return new GenericComparators<>(type, (a, b) -> !a.equals(b), true);
  }

  private static void checkSameSystem(GeometryType type, Object right) {
    if (right instanceof Column column
        && StorageType.ofStorage(ColumnStorageWithInferredStorage.resolveStorage(column))
            instanceof GeometryType other) {
      type.checkSameSystem(other.crs());
    }
  }
}

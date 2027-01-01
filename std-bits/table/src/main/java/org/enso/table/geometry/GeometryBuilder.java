package org.enso.table.geometry;

import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.BuilderForType;
import org.enso.table.data.column.builder.BuilderWithRetyping;
import org.enso.table.data.column.builder.StorageTypeMismatchException;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.NullType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.error.ValueTypeMismatchException;

/**
 * Builds a column of geometries in one coordinate system. One in another system is an error, also
 * where a type is inferred: a column of both would have no right answer for any calculation.
 */
public final class GeometryBuilder implements BuilderForType<Geometry>, BuilderWithRetyping {
  private final GeometryType type;
  private final PackedWkb values;

  public GeometryBuilder(GeometryType type, int capacity) {
    this.type = type;
    this.values = new PackedWkb(capacity);
  }

  @Override
  public boolean accepts(Object o) {
    return o instanceof Geometry;
  }

  @Override
  public GeometryBuilder append(Object o) {
    if (o == null) {
      return appendNulls(1);
    }
    var geometry = type.valueAsType(o);
    if (geometry == null) {
      throw new ValueTypeMismatchException(type, o);
    }
    values.add(geometry);
    return this;
  }

  @Override
  public GeometryBuilder appendNulls(int count) {
    values.addNothing(count);
    return this;
  }

  @Override
  public void appendBulkStorage(ColumnStorage<?> storage) {
    switch (StorageType.ofStorage(storage)) {
      case NullType _ -> appendNulls(Builder.checkSize(storage.getSize()));
      case GeometryType other -> {
        type.checkSameSystem(other.crs());
        for (var geometry : other.asTypedStorage(storage)) {
          append(geometry);
        }
      }
      case StorageType<?> other -> throw new StorageTypeMismatchException(type, other);
    }
  }

  @Override
  public long getCurrentSize() {
    return values.size();
  }

  @Override
  public ColumnStorage<Geometry> seal() {
    values.trim();
    return new GeometryStorage(type, values);
  }

  @Override
  public void copyDataTo(Object[] items) {
    for (int i = 0; i < values.size(); i++) {
      items[i] = values.get(i, type.crs());
    }
  }

  @Override
  public boolean canRetypeTo(StorageType<?> type) {
    return false;
  }

  @Override
  public Builder retypeTo(StorageType<?> type) {
    throw new UnsupportedOperationException();
  }
}

package org.enso.table.geometry;

import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.GeometryType;

/** A column of geometries, whose bytes are packed one after the other: see {@link PackedWkb}. */
final class GeometryStorage implements ColumnStorage<Geometry> {
  private final long uniqueKey = ColumnStorage.getNextUniqueKey();
  private final GeometryType type;
  private final PackedWkb values;

  GeometryStorage(GeometryType type, PackedWkb values) {
    this.type = type;
    this.values = values;
  }

  @Override
  public long uniqueKey() {
    return uniqueKey;
  }

  @Override
  public long getSize() {
    return values.size();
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
    return values.isNothing(checkIndex(index));
  }

  @Override
  public Geometry getItemBoxed(long index) {
    return values.get(checkIndex(index), type.crs());
  }

  private int checkIndex(long index) {
    if (index < 0 || index >= values.size()) {
      throw new IndexOutOfBoundsException(index);
    }
    return (int) index;
  }
}

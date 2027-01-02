package org.enso.table.data.column.operation.cast;

import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.AnyObjectType;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.NullType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.geometry.Geometry;

/**
 * Only geometries can become geometries here, in the coordinate system that they are in: a cast
 * calculates no coordinates, and reads no text.
 */
final class ToGeometryStorageConverter implements StorageConverter<Geometry> {
  private final GeometryType targetType;

  ToGeometryStorageConverter(GeometryType targetType) {
    this.targetType = targetType;
  }

  @Override
  public boolean canApply(StorageType<?> sourceType) {
    return sourceType instanceof GeometryType
        || sourceType instanceof NullType
        || sourceType instanceof AnyObjectType;
  }

  @Override
  public ColumnStorage<Geometry> cast(
      ColumnStorage<?> storage, CastProblemAggregator problemAggregator) {
    var resolved = ColumnStorageWithInferredStorage.resolveStorage(storage);
    if (StorageType.ofStorage(resolved) instanceof GeometryType type) {
      targetType.checkSameSystem(type.crs());
      return type.asTypedStorage(resolved);
    }

    var builder = Builder.getForGeometry(targetType, storage.getSize());
    for (var value : resolved) {
      var geometry = targetType.valueAsType(value);
      if (geometry == null && value != null) {
        problemAggregator.reportConversionFailure(value);
      }
      builder.append(geometry);
    }
    return builder.seal();
  }
}

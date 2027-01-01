package org.enso.table.geometry;

import java.util.function.Function;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.operation.StorageIterators;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.data.column.storage.type.TextType;
import org.enso.table.data.table.Column;

/** The columns of text that need no calculation with geometries. */
public final class GeometryColumns {
  private GeometryColumns() {}

  public static ColumnStorage<String> kinds(Column column) {
    return toText(column, Geometry::getKind);
  }

  public static ColumnStorage<String> toWkt(Column column) {
    return toText(column, Geometry::toWkt);
  }

  public static ColumnStorage<String> toGeoJson(Column column) {
    return toText(column, Geometry::toGeoJson);
  }

  private static ColumnStorage<String> toText(Column column, Function<Geometry, String> write) {
    var storage =
        GeometryType.LONGITUDE_LATITUDE.asTypedStorage(
            ColumnStorageWithInferredStorage.resolveStorage(column));
    return StorageIterators.mapOverStorage(
        storage,
        Builder.getForText(TextType.VARIABLE_LENGTH, storage.getSize()),
        (_, geometry) -> write.apply(geometry));
  }
}

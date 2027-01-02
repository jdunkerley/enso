package org.enso.table.data.column.storage.type;

import org.enso.base.polyglot.EnsoMeta;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.BuilderForType;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.geometry.CoordinateSystemMismatchException;
import org.enso.table.geometry.Geometry;
import org.enso.table.problems.ProblemAggregator;
import org.graalvm.polyglot.Value;

/**
 * Geometries of any kind, all in one coordinate system.
 *
 * @param crs the EPSG number of the coordinate system
 */
public record GeometryType(int crs) implements StorageType<Geometry> {
  public static final GeometryType LONGITUDE_LATITUDE =
      new GeometryType(Geometry.LONGITUDE_LATITUDE);

  @Override
  public char typeChar() {
    return 'G';
  }

  @Override
  public long size() {
    return crs;
  }

  @Override
  public Value asEnsoValueType() {
    return EnsoMeta.makeInstance(
        StorageType.ENSO_MODULE, StorageType.ENSO_TYPE_NAME, ensoConstructorName(), crs);
  }

  @Override
  public String ensoConstructorName() {
    return "Geometry";
  }

  @Override
  public boolean isOfType(StorageType<?> other) {
    return other instanceof GeometryType;
  }

  @Override
  public Geometry valueAsType(Object value) {
    if (!(value instanceof Geometry geometry)) {
      return null;
    }
    checkSameSystem(geometry.getCrs());
    return geometry;
  }

  /** Throws if geometries of this type cannot meet ones in the other system. */
  public void checkSameSystem(int otherCrs) {
    if (crs != otherCrs) {
      throw new CoordinateSystemMismatchException(crs, otherCrs);
    }
  }

  @Override
  public BuilderForType<Geometry> makeBuilder(
      long initialCapacity, ProblemAggregator problemAggregator) {
    return Builder.getForGeometry(this, initialCapacity);
  }

  @Override
  public ColumnStorage<Geometry> asTypedStorage(ColumnStorage<?> storage) {
    if (StorageType.ofStorage(storage) instanceof GeometryType) {
      @SuppressWarnings("unchecked")
      var output = (ColumnStorage<Geometry>) storage;
      return output;
    }
    throw new IllegalArgumentException("Storage is not of GeometryType");
  }
}

package org.enso.database_test_suite;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.GeometryType;
import org.enso.table.geometry.Geometry;

/**
 * A column of points that interrupts the running Enso code when one of them is read, and counts how
 * many are read then. It shows whether a calculation stops, and not only the code after it.
 */
public final class InterruptingPoints implements ColumnStorage<Geometry> {
  private static final Geometry POINT = Geometry.point(1, 2, Geometry.LONGITUDE_LATITUDE);

  private final long uniqueKey = ColumnStorage.getNextUniqueKey();
  private final long size;
  private final Runnable interrupt;
  private final AtomicBoolean isArmed = new AtomicBoolean(false);
  private final AtomicLong readAfterwards = new AtomicLong();

  public InterruptingPoints(long size) throws ReflectiveOperationException {
    this.size = size;
    this.interrupt = GuestInterrupt.interrupter();
  }

  /** The next point that is read interrupts. */
  public void arm() {
    readAfterwards.set(0);
    isArmed.set(true);
  }

  public long getReadAfterwards() {
    return readAfterwards.get();
  }

  @Override
  public Geometry getItemBoxed(long index) {
    readAfterwards.incrementAndGet();
    if (isArmed.compareAndSet(true, false)) {
      interrupt.run();
    }
    return POINT;
  }

  @Override
  public boolean isNothing(long index) {
    return false;
  }

  @Override
  public long uniqueKey() {
    return uniqueKey;
  }

  @Override
  public long getSize() {
    return size;
  }

  @Override
  public char typeChar() {
    return GeometryType.LONGITUDE_LATITUDE.typeChar();
  }

  @Override
  public long typeSize() {
    return GeometryType.LONGITUDE_LATITUDE.size();
  }
}

package org.enso.table.util;

import java.util.Arrays;
import java.util.BitSet;
import org.enso.table.data.column.storage.ColumnLongStorage;
import org.enso.table.data.column.storage.ValueIsNothingException;
import org.enso.table.data.table.Column;

/** Which rows of a table the table visualization shows on a page. */
public final class TableVizRows {
  private TableVizRows() {}

  /** The numbers in a column of row numbers. */
  public static long[] numbers(Column rowNumbers) {
    if (!(rowNumbers.getStorage() instanceof ColumnLongStorage storage)) {
      throw new IllegalArgumentException("Not a column of row numbers: " + rowNumbers.getName());
    }
    var numbers = new long[Math.toIntExact(storage.getSize())];
    for (var i = 0; i < numbers.length; i++) {
      try {
        numbers[i] = storage.getItemAsLong(i);
      } catch (ValueIsNothingException e) {
        throw new IllegalArgumentException("A row number is missing.", e);
      }
    }
    return numbers;
  }

  /**
   * At most {@code count} rows from place {@code start} of those that are shown.
   *
   * @param order the numbers of all the rows, in the order they are sorted in
   * @param kept the numbers of the rows the filters keep, or null when there are no filters
   */
  public static long[] page(long[] order, long[] kept, long start, long count) {
    if (kept == null) return part(order, start, count);
    var isKept = new BitSet(order.length);
    for (var row : kept) isKept.set(Math.toIntExact(row));
    return part(Arrays.stream(order).filter(row -> isKept.get((int) row)).toArray(), start, count);
  }

  /** At most {@code count} of the {@code rows} from place {@code start}. */
  public static long[] part(long[] rows, long start, long count) {
    var from = (int) Math.min(start, rows.length);
    return Arrays.copyOfRange(rows, from, (int) Math.min(from + count, rows.length));
  }
}

package org.enso.sqlite;

import java.sql.SQLException;
import java.util.Arrays;
import org.enso.table.aggregations.Percentile;

/**
 * {@code enso_percentile(x, p)} and {@code enso_median(x)}, as {@code
 * org.enso.table.aggregations.Percentile}. SQLite's own fail if one of the values is infinite.
 */
final class PercentileFunction extends GroupFunction {
  private final boolean isMedian;
  private double percentile = 0.5;
  private double[] values;
  private int count;

  PercentileFunction(String name, boolean isMedian) {
    super(name);
    this.isMedian = isMedian;
  }

  @Override
  void reset() {
    values = new double[16];
    count = 0;
  }

  @Override
  void add() throws SQLException {
    var value = value();
    if (!(value instanceof Number number)) {
      throw new IllegalArgumentException("`" + value + "` is not a number.");
    }
    if (!isMedian) {
      percentile = parameter();
    }
    if (count == values.length) {
      values = Arrays.copyOf(values, count * 2);
    }
    values[count++] = number.doubleValue();
  }

  @Override
  Object compute() {
    if (count == 0) {
      return null;
    }
    // (A running window goes on adding behind the sorted values.)
    Arrays.sort(values, 0, count);
    // Counted from 1, as in memory, where the same rounding is wanted.
    double position = (count - 1) * percentile + 1;
    if (position <= 1) {
      return values[0];
    } else if (position >= count) {
      return values[count - 1];
    }
    int before = (int) position;
    return Percentile.interpolate(values[before - 1], values[before], position - before);
  }
}

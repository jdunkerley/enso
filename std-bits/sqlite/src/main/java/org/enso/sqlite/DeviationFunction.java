package org.enso.sqlite;

import java.sql.SQLException;
import org.sqlite.Function;
import org.sqlite.core.Codes;

/**
 * {@code enso_deviation} and {@code enso_deviation_population}: the standard deviation of a group,
 * which SQLite does not have.
 *
 * <p>It follows the mean and the squares of the distances from it (Welford). The sum of the squares
 * of the values themselves does not fit into a whole number already for a few Unix timestamps, and
 * as floating point numbers such sums lose the small difference that matters.
 */
final class DeviationFunction extends Function.Aggregate {
  private final boolean isPopulation;

  // Each group is computed by a clone of this, which is never used itself.
  private long count = 0;
  private double mean = 0;
  private double squares = 0;

  DeviationFunction(boolean isPopulation) {
    this.isPopulation = isPopulation;
  }

  @Override
  protected void xStep() throws SQLException {
    if (value_type(0) == Codes.SQLITE_NULL) {
      return;
    }
    var value = value_double(0);
    count++;
    var distance = value - mean;
    mean += distance / count;
    squares += distance * (value - mean);
  }

  @Override
  protected void xFinal() throws SQLException {
    var divisor = isPopulation ? count : count - 1;
    if (divisor < 1) {
      result();
    } else {
      result(Math.sqrt(squares / divisor));
    }
  }
}

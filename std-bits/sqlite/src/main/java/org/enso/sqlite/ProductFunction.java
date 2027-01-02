package org.enso.sqlite;

import java.math.BigInteger;
import java.sql.SQLException;

/**
 * {@code enso_product}: exact for whole numbers, which fail where the product is too large for one.
 * With a float among the values it is the product of floats.
 */
final class ProductFunction extends GroupFunction {
  /** The product of whole numbers; null before the first value. */
  private BigInteger exact;

  private double approximate;
  private boolean hasFloat;

  ProductFunction() {
    super("enso_product");
  }

  @Override
  void reset() {
    exact = null;
    approximate = 1;
    hasFloat = false;
  }

  @Override
  void add() throws SQLException {
    if (!(value() instanceof Number factor)) {
      throw new IllegalArgumentException("`" + text() + "` is not a number.");
    }
    approximate *= factor.doubleValue();
    if (factor instanceof Long whole) {
      multiply(BigInteger.valueOf(whole));
    } else {
      hasFloat = true;
    }
  }

  private void multiply(BigInteger factor) {
    if (exact == null) {
      exact = factor;
    } else if (exact.bitLength() <= Long.SIZE || factor.signum() == 0) {
      exact = exact.multiply(factor);
    }
    // Otherwise it is too large and stays so, unless a zero comes: no need to let it grow.
  }

  @Override
  Object compute() {
    if (hasFloat) {
      return approximate;
    } else if (exact == null) {
      return null;
    } else if (exact.bitLength() >= Long.SIZE) {
      throw new IllegalArgumentException(
          "The product is too large for a whole number. Cast the column to Float first.");
    }
    return exact.longValue();
  }
}

package org.enso.sqlite;

/** {@code enso_product}: exact for whole numbers, which fail where they get too large. */
final class ProductFunction extends GroupFunction {
  /** A Long, or a Double from the first value that is one; null before the first value. */
  private Object product;

  /** Whole numbers only grow when they are multiplied, unless one of them is zero. */
  private boolean isTooLarge;

  ProductFunction() {
    super("enso_product");
  }

  @Override
  void reset() {
    product = null;
    isTooLarge = false;
  }

  @Override
  void add(Object value) {
    if (!(value instanceof Number factor)) {
      throw new IllegalArgumentException("`" + value + "` is not a number.");
    }
    if (product == null) {
      product = factor;
    } else if (product instanceof Long soFar && factor instanceof Long whole) {
      if (whole == 0) {
        product = 0L;
        isTooLarge = false;
      } else if (!isTooLarge) {
        try {
          product = Math.multiplyExact(soFar.longValue(), whole.longValue());
        } catch (ArithmeticException overflow) {
          isTooLarge = true;
        }
      }
    } else {
      product = ((Number) product).doubleValue() * factor.doubleValue();
    }
  }

  @Override
  Object compute() {
    if (isTooLarge) {
      throw new IllegalArgumentException(
          "The product is too large for a whole number. Cast the column to Float first.");
    }
    return product;
  }
}

package org.enso.table.data.column.builder;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.BitSet;
import org.enso.base.polyglot.NumericConverter;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.BigDecimalType;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.error.ValueTypeMismatchException;
import org.enso.table.problems.ProblemAggregator;
import org.graalvm.polyglot.Context;

/** A double builder variant that preserves types and can be retyped to Mixed. */
final class InferredDoubleBuilder extends DoubleBuilder implements BuilderWithRetyping {
  /**
   * Converts the provided LongBuilder to a DoubleBuilder.
   *
   * <p>The original LongBuilder becomes invalidated after this operation and should no longer be
   * used.
   */
  static InferredDoubleBuilder retypeFromLongBuilder(
      BuilderForLong longBuilder, ProblemAggregator problemAggregator) {
    var newBuilder =
        new InferredDoubleBuilder(
            Builder.checkSize(longBuilder.getCurrentSize()), problemAggregator);
    long currentSize = longBuilder.getCurrentSize();
    Context context = Context.getCurrent();
    for (long i = 0; i < currentSize; i++) {
      if (longBuilder.isNothing(i)) {
        newBuilder.appendNulls(1);
      } else {
        newBuilder.appendLong(longBuilder.getLong(i));
      }
      context.safepoint();
    }
    return newBuilder;
  }

  /**
   * Converts the builder of decimals to one of floats, for a value no decimal can be: an infinite
   * number or none. The precision the decimals lose is reported, as it is for large integers.
   */
  static InferredDoubleBuilder retypeFromBigDecimalBuilder(
      BigDecimalBuilder decimals, ProblemAggregator problemAggregator) {
    int size = Builder.checkSize(decimals.getCurrentSize());
    var newBuilder = new InferredDoubleBuilder(size, problemAggregator);
    Context context = Context.getCurrent();
    for (int i = 0; i < size; i++) {
      newBuilder.append(decimals.data[i]);
      context.safepoint();
    }
    return newBuilder;
  }

  /**
   * Stores the raw data as passed to append, in order to be able to reconstruct the original values
   * when retyping to mixed.
   */
  private Number[] rawData;

  /** Whether a value is infinite or not a number, so that these cannot all be decimals. */
  private boolean hasNonFinite = false;

  /**
   * Specifies at which indices we encountered integers that can be reconstructed from double
   * without loss of precision.
   *
   * <p>This is used for reconstructing the original values when retyping to mixed. Integers that
   * are small enough can be reconstructed from their double values, so we do not need to store them
   * as `rawData`, instead we only mark that they need to be converted back into integers when
   * retyping. This allows us to completely avoid allocating the `rawData` array for most practical
   * scenarios when the integers are not too large. The cost of allocating this BitSet should be
   * significantly lower than allocating the `rawData` array.
   */
  private final BitSet isLongCompactedAsDouble;

  InferredDoubleBuilder(int initialSize, ProblemAggregator problemAggregator) {
    super(initialSize, problemAggregator);
    rawData = null;
    isLongCompactedAsDouble = new BitSet();
  }

  /** The value at a valid row as it was appended: a whole number is not rounded to its double. */
  private Object appendedValue(int i) {
    if (isLongCompactedAsDouble.get(i)) {
      return (long) getData(i);
    }
    if (rawData != null && i < rawData.length && rawData[i] != null) {
      return rawData[i];
    }
    return getData(i);
  }

  @Override
  public void copyDataTo(Object[] items) {
    for (int i = 0; i < currentSize; i++) {
      items[i] = isValid(i) ? appendedValue(i) : null;
    }

    // Since we are retyping to Mixed, the precision loss warnings should not be inherited - thus we
    // discard them.
    precisionLossAggregator.detachFromParent();
  }

  @Override
  public void appendBulkStorage(ColumnStorage<?> storage) {
    throw new UnsupportedOperationException(
        "appendBulkStorage is not supported on InferredDoubleBuilder. A DoubleBuilder or"
            + " MixedBuilder should be used instead. This is a bug in the Table library.");
  }

  @Override
  public InferredDoubleBuilder appendLong(long integer) {
    double convertedFloatValue = (double) integer;
    if (isLostAsDouble(integer, convertedFloatValue)) {
      setRaw(currentSize, integer);
      precisionLossAggregator.reportIntegerPrecisionLoss(integer, convertedFloatValue);
    } else {
      isLongCompactedAsDouble.set(currentSize, true);
    }
    appendDouble(convertedFloatValue);
    return this;
  }

  @Override
  public InferredDoubleBuilder append(Object o) {
    if (o == null) {
      return appendNulls(1);
    }

    if (NumericConverter.isFloatLike(o)) {
      double value = NumericConverter.coerceToDouble(o);
      hasNonFinite |= !Double.isFinite(value);
      appendDouble(value);
    } else if (NumericConverter.isCoercibleToLong(o)) {
      appendLong(NumericConverter.coerceToLong(o));
    } else if (o instanceof BigInteger bigInteger) {
      setRaw(currentSize, bigInteger);
      appendConverted(convertBigIntegerToDouble(bigInteger));
    } else if (o instanceof BigDecimal bigDecimal) {
      setRaw(currentSize, bigDecimal);
      appendConverted(convertBigDecimalToDouble(bigDecimal));
    } else {
      throw new ValueTypeMismatchException(FloatType.FLOAT_64, o);
    }
    return this;
  }

  private void appendConverted(double value) {
    // A number too large for any double is infinite, which no decimal can be.
    hasNonFinite |= !Double.isFinite(value);
    appendDouble(value);
  }

  @Override
  public InferredDoubleBuilder appendNulls(int count) {
    super.appendNulls(count);
    return this;
  }

  private void setRaw(int ix, Number o) {
    if (rawData == null) {
      rawData = new Number[ix + 1];
    }

    if (rawData.length <= ix) {
      int newLength = Math.max(rawData.length * 3 / 2 + 1, ix + 1);
      Number[] newRawData = new Number[newLength];
      System.arraycopy(rawData, 0, newRawData, 0, rawData.length);
      rawData = newRawData;
    }

    rawData[ix] = o;
  }

  @Override
  public boolean accepts(Object o) {
    return NumericConverter.isCoercibleToDouble(o) || (o instanceof BigDecimal && hasNonFinite);
  }

  @Override
  public boolean canRetypeTo(StorageType<?> type) {
    return type instanceof BigDecimalType && !hasNonFinite;
  }

  @Override
  public Builder retypeTo(StorageType<?> type) {
    if (type instanceof BigDecimalType) {
      Builder res = Builder.getForBigDecimal(getDataSize());
      for (int i = 0; i < currentSize; i++) {
        if (!isValid(i)) {
          res.appendNulls(1);
        } else {
          var value = appendedValue(i);
          res.append(value instanceof Double d ? BigDecimal.valueOf(d) : value);
        }
      }
      // The decimals hold the integers exactly: nothing is lost after all.
      precisionLossAggregator.detachFromParent();
      return res;
    } else {
      throw new UnsupportedOperationException();
    }
  }
}

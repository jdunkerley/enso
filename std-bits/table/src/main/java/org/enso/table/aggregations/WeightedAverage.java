package org.enso.table.aggregations;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.util.List;
import org.enso.base.polyglot.NumericConverter;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.BigDecimalType;
import org.enso.table.data.column.storage.type.BigIntegerType;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.IntegerType;
import org.enso.table.data.column.storage.type.NullType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;
import org.enso.table.data.table.problems.ArithmeticError;
import org.enso.table.problems.ColumnAggregatedProblemAggregator;
import org.enso.table.problems.ProblemAggregator;
import org.graalvm.polyglot.Context;

/**
 * The sum of value times weight over the sum of the weights, of the rows of a group that have both.
 */
public class WeightedAverage extends KnownTypeAggregator {
  private static final String ZERO_WEIGHTS =
      "The weights add up to 0, so the weighted average is Nothing";

  private final ColumnStorage<?> values;
  private final ColumnStorage<?> weights;

  /** Whether both are whole numbers, whose sums can be kept exact. */
  private final boolean wholeNumbers;

  /** Shared by the groups, so that those without a result are reported in one warning. */
  private ColumnAggregatedProblemAggregator problems;

  public WeightedAverage(String name, Column column, Column weight) {
    super(name, resultType(typeOf(column), typeOf(weight)));
    this.values = column.getStorage();
    this.weights = weight.getStorage();
    this.wholeNumbers =
        typeOf(column) instanceof IntegerType && typeOf(weight) instanceof IntegerType;
  }

  private static StorageType<?> typeOf(Column column) {
    return StorageType.ofStorage(
        ColumnStorageWithInferredStorage.resolveStorage(column.getStorage()));
  }

  private static StorageType<?> resultType(StorageType<?> value, StorageType<?> weight) {
    if (value instanceof NullType || weight instanceof NullType) {
      return NullType.INSTANCE;
    }
    boolean exact = isExact(value) || isExact(weight);
    return exact ? BigDecimalType.INSTANCE : FloatType.FLOAT_64;
  }

  private static boolean isExact(StorageType<?> type) {
    return type instanceof BigIntegerType || type instanceof BigDecimalType;
  }

  @Override
  public Object aggregate(List<Integer> indexes, ProblemAggregator problemAggregator) {
    return switch (getStorageType()) {
      case FloatType _ ->
          wholeNumbers
              ? wholeAverage(indexes, problemAggregator)
              : floatAverage(indexes, problemAggregator);
      case BigDecimalType _ -> decimalAverage(indexes, problemAggregator);
      default -> null;
    };
  }

  private Double floatAverage(List<Integer> indexes, ProblemAggregator problemAggregator) {
    Context context = Context.getCurrent();
    double total = 0;
    double totalWeight = 0;
    int firstRow = -1;
    for (int row : indexes) {
      Object value = values.getItemBoxed(row);
      Object weight = weights.getItemBoxed(row);
      if (value != null && weight != null) {
        double weightValue = NumericConverter.coerceToDouble(weight);
        total += NumericConverter.coerceToDouble(value) * weightValue;
        totalWeight += weightValue;
        firstRow = firstRow < 0 ? row : firstRow;
      }
      context.safepoint();
    }

    if (firstRow < 0) {
      return null;
    }
    if (totalWeight == 0) {
      reportZeroWeights(firstRow, problemAggregator);
      return null;
    }
    return total / totalWeight;
  }

  /**
   * The average of whole numbers. Their sums are exact, so that only the ratio is rounded: in
   * {@code long} for as long as they fit one, which is the usual case.
   */
  private Double wholeAverage(List<Integer> indexes, ProblemAggregator problemAggregator) {
    Context context = Context.getCurrent();
    long total = 0;
    long totalWeight = 0;
    // What the sums held each time they were about to overflow.
    BigInteger carried = null;
    BigInteger carriedWeight = null;
    int firstRow = -1;
    for (int row : indexes) {
      Object value = values.getItemBoxed(row);
      Object weight = weights.getItemBoxed(row);
      if (value != null && weight != null) {
        long valueNumber = NumericConverter.coerceToLong(value);
        long weightNumber = NumericConverter.coerceToLong(weight);
        try {
          long nextTotal = Math.addExact(total, Math.multiplyExact(valueNumber, weightNumber));
          totalWeight = Math.addExact(totalWeight, weightNumber);
          total = nextTotal;
        } catch (ArithmeticException overflow) {
          if (carried == null) {
            carried = BigInteger.ZERO;
            carriedWeight = BigInteger.ZERO;
          }
          carried =
              carried
                  .add(BigInteger.valueOf(total))
                  .add(BigInteger.valueOf(valueNumber).multiply(BigInteger.valueOf(weightNumber)));
          carriedWeight =
              carriedWeight
                  .add(BigInteger.valueOf(totalWeight))
                  .add(BigInteger.valueOf(weightNumber));
          total = 0;
          totalWeight = 0;
        }
        firstRow = firstRow < 0 ? row : firstRow;
      }
      context.safepoint();
    }

    if (firstRow < 0) {
      return null;
    }
    double sum = total;
    double sumOfWeights = totalWeight;
    if (carried != null) {
      sum = carried.add(BigInteger.valueOf(total)).doubleValue();
      sumOfWeights = carriedWeight.add(BigInteger.valueOf(totalWeight)).doubleValue();
    }
    // Only a sum of exactly 0 converts to 0.
    if (sumOfWeights == 0) {
      reportZeroWeights(firstRow, problemAggregator);
      return null;
    }
    return sum / sumOfWeights;
  }

  private BigDecimal decimalAverage(List<Integer> indexes, ProblemAggregator problemAggregator) {
    Context context = Context.getCurrent();
    BigDecimal total = BigDecimal.ZERO;
    BigDecimal totalWeight = BigDecimal.ZERO;
    int firstRow = -1;
    for (int row : indexes) {
      Object value = values.getItemBoxed(row);
      Object weight = weights.getItemBoxed(row);
      if (value != null && weight != null) {
        BigDecimal weightValue = NumericConverter.coerceToBigDecimal(weight);
        total = total.add(NumericConverter.coerceToBigDecimal(value).multiply(weightValue));
        totalWeight = totalWeight.add(weightValue);
        firstRow = firstRow < 0 ? row : firstRow;
      }
      context.safepoint();
    }

    if (firstRow < 0) {
      return null;
    }
    if (totalWeight.signum() == 0) {
      reportZeroWeights(firstRow, problemAggregator);
      return null;
    }
    return total.divide(totalWeight, MathContext.DECIMAL128);
  }

  private void reportZeroWeights(int row, ProblemAggregator problemAggregator) {
    if (problems == null) {
      problems = new ColumnAggregatedProblemAggregator(problemAggregator);
    }
    problems.reportColumnAggregatedProblem(new ArithmeticError(getName(), ZERO_WEIGHTS, row));
  }
}

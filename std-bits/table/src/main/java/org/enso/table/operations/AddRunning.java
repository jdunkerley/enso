package org.enso.table.operations;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.util.function.BinaryOperator;
import org.enso.base.polyglot.NumericConverter;
import org.enso.base.statistics.Statistic;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.BuilderForDouble;
import org.enso.table.data.column.builder.BuilderForLong;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.BigDecimalType;
import org.enso.table.data.column.storage.type.BigIntegerType;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.IntegerType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;
import org.enso.table.data.table.problems.IgnoredNaN;
import org.enso.table.data.table.problems.IgnoredNothing;
import org.enso.table.problems.ColumnAggregatedProblemAggregator;
import org.enso.table.problems.ProblemAggregator;

public class AddRunning {
  public static ColumnStorage<?> create_running(
      Statistic statistic,
      Column sourceColumn,
      Column[] groupingColumns,
      Column[] orderingColumns,
      int[] directions,
      ProblemAggregator problemAggregator) {
    var runningStatistic =
        new RunningStatisticRowVisitorFactory(statistic, sourceColumn, problemAggregator);
    return GroupingOrderingVisitor.visit(
        groupingColumns,
        orderingColumns,
        directions,
        problemAggregator,
        runningStatistic,
        sourceColumn.getSize());
  }

  private static class RunningStatisticRowVisitorFactory implements RowVisitorFactory {
    RunningStatistic<?> runningStatistic;

    RunningStatisticRowVisitorFactory(
        Statistic statistic, Column sourceColumn, ProblemAggregator problemAggregator) {
      runningStatistic = createRunningStatistic(statistic, sourceColumn, problemAggregator);
    }

    @Override
    public GroupRowVisitor getNewRowVisitor() {
      return new RunningStatisticRowVisitor<>(runningStatistic);
    }

    @Override
    public ColumnStorage<?> seal() {
      return runningStatistic.getResult();
    }

    private static class RunningStatisticRowVisitor<T> implements GroupRowVisitor {
      RunningStatistic<T> runningStatistic;
      RunningIterator<T> iterator;

      RunningStatisticRowVisitor(RunningStatistic<T> runningStatistic) {
        this.runningStatistic = runningStatistic;
        iterator = runningStatistic.getNewIterator();
      }

      @Override
      public void visit(long row) {
        runningStatistic.calculateNextValue(Math.toIntExact(row), iterator);
      }
    }
  }

  private static RunningStatistic<?> createRunningStatistic(
      Statistic statistic, Column sourceColumn, ProblemAggregator problemAggregator) {
    var exactStatistic = createExactStatistic(statistic, sourceColumn, problemAggregator);
    if (exactStatistic != null) {
      return exactStatistic;
    }

    switch (statistic) {
      case Sum -> {
        return new RunningSumStatistic(sourceColumn, problemAggregator);
      }
      case Mean -> {
        return new RunningMeanStatistic(sourceColumn, problemAggregator);
      }
      case Product -> {
        return new RunningProductStatistic(sourceColumn, problemAggregator);
      }
      case Minimum -> {
        if (StorageType.ofStorage(sourceColumn.getStorage()) instanceof IntegerType type) {
          return new RunningMinLongStatistic(sourceColumn, problemAggregator, type);
        }
        return new RunningMinStatistic(sourceColumn, problemAggregator);
      }
      case Maximum -> {
        if (StorageType.ofStorage(sourceColumn.getStorage()) instanceof IntegerType type) {
          return new RunningMaxLongStatistic(sourceColumn, problemAggregator, type);
        }
        return new RunningMaxStatistic(sourceColumn, problemAggregator);
      }
      case VariancePopulation -> {
        return new RunningVarianceStatistic(sourceColumn, problemAggregator, true);
      }
      case VarianceSample -> {
        return new RunningVarianceStatistic(sourceColumn, problemAggregator, false);
      }
      case StandardDeviationPopulation -> {
        return new RunningStandardDeviationStatistic(sourceColumn, problemAggregator, true);
      }
      case StandardDeviationSample -> {
        return new RunningStandardDeviationStatistic(sourceColumn, problemAggregator, false);
      }
      case SkewPopulation -> {
        return new RunningSkewStatistic(sourceColumn, problemAggregator, true);
      }
      case SkewSample -> {
        return new RunningSkewStatistic(sourceColumn, problemAggregator, false);
      }
      case Kurtosis -> {
        return new RunningKurtosisStatistic(sourceColumn, problemAggregator);
      }

      default -> throw new IllegalArgumentException("Unsupported statistic: " + statistic);
    }
  }

  /**
   * Big integers and decimals keep their type, as a float would lose digits of them. This returns
   * null for other types, and for the statistics that are floats of any type: the mean of big
   * integers, and those above the first order.
   */
  private static RunningStatistic<?> createExactStatistic(
      Statistic statistic, Column sourceColumn, ProblemAggregator problemAggregator) {
    var storage = ColumnStorageWithInferredStorage.resolveStorage(sourceColumn);
    return switch (StorageType.ofStorage(storage)) {
      case BigIntegerType type -> {
        BinaryOperator<BigInteger> combine =
            switch (statistic) {
              case Sum -> BigInteger::add;
              case Product -> BigInteger::multiply;
              case Minimum -> BigInteger::min;
              case Maximum -> BigInteger::max;
              default -> null;
            };
        yield combine == null
            ? null
            : new RunningExactStatistic<>(
                sourceColumn,
                type.asTypedStorage(storage),
                type,
                combine,
                (total, _) -> total,
                problemAggregator);
      }
      case BigDecimalType type -> {
        BinaryOperator<BigDecimal> combine =
            switch (statistic) {
              case Sum, Mean -> BigDecimal::add;
              case Product -> BigDecimal::multiply;
              case Minimum -> BigDecimal::min;
              case Maximum -> BigDecimal::max;
              default -> null;
            };
        yield combine == null
            ? null
            : new RunningExactStatistic<>(
                sourceColumn,
                type.asTypedStorage(storage),
                type,
                combine,
                statistic == Statistic.Mean
                    ? (total, count) ->
                        total.divide(BigDecimal.valueOf(count), MathContext.DECIMAL128)
                    : (total, _) -> total,
                problemAggregator);
      }
      default -> null;
    };
  }

  /** Makes the value of a statistic from the combination of the values so far, and their count. */
  @FunctionalInterface
  private interface Summary<T> {
    T of(T total, long count);
  }

  /** A running statistic of the same type as the values. */
  private static final class RunningExactStatistic<T> implements RunningStatistic<T> {
    private final String columnName;
    private final ColumnStorage<T> source;
    private final BinaryOperator<T> combine;
    private final Summary<T> summary;
    private final Builder builder;
    private final ColumnAggregatedProblemAggregator problemAggregator;

    private RunningExactStatistic(
        Column sourceColumn,
        ColumnStorage<T> source,
        StorageType<T> type,
        BinaryOperator<T> combine,
        Summary<T> summary,
        ProblemAggregator problemAggregator) {
      this.columnName = sourceColumn.getName();
      this.source = source;
      this.combine = combine;
      this.summary = summary;
      this.problemAggregator = new ColumnAggregatedProblemAggregator(problemAggregator);
      this.builder = type.makeBuilder(source.getSize(), this.problemAggregator);
    }

    @Override
    public void calculateNextValue(int i, RunningIterator<T> it) {
      T value = source.getItemBoxed(i);
      if (value == null) {
        problemAggregator.reportColumnAggregatedProblem(new IgnoredNothing(columnName, i));
      }
      builder.append(it.next(value));
    }

    @Override
    public ColumnStorage<?> getResult() {
      return builder.seal();
    }

    @Override
    public RunningIterator<T> getNewIterator() {
      return new RunningIterator<>() {
        private T total = null;
        private long count = 0;

        @Override
        public T next(T value) {
          if (value != null) {
            total = total == null ? value : combine.apply(total, value);
            count++;
          }
          return currentValue();
        }

        @Override
        public T currentValue() {
          return total == null ? null : summary.of(total, count);
        }
      };
    }
  }

  private interface RunningStatistic<T> {
    void calculateNextValue(int i, RunningIterator<T> it);

    ColumnStorage<?> getResult();

    RunningIterator<T> getNewIterator();
  }

  private abstract static class RunningStatisticDouble implements RunningStatistic<Double> {
    BuilderForDouble builder;
    ColumnAggregatedProblemAggregator columnAggregatedProblemAggregator;
    Column sourceColumn;

    RunningStatisticDouble(Column sourceColumn, ProblemAggregator problemAggregator) {
      columnAggregatedProblemAggregator = new ColumnAggregatedProblemAggregator(problemAggregator);
      this.sourceColumn = sourceColumn;
      this.builder =
          Builder.getForDouble(
              FloatType.FLOAT_64, sourceColumn.getSize(), columnAggregatedProblemAggregator);
    }

    public void calculateNextValue(int i, RunningIterator<Double> it) {
      Object value = sourceColumn.getStorage().getItemBoxed(i);
      if (value == null) {
        columnAggregatedProblemAggregator.reportColumnAggregatedProblem(
            new IgnoredNothing(sourceColumn.getName(), i));
      }

      Double dValue = NumericConverter.tryConvertingToDouble(value);
      if (dValue != null && dValue.equals(Double.NaN)) {
        columnAggregatedProblemAggregator.reportColumnAggregatedProblem(
            new IgnoredNaN(sourceColumn.getName(), (long) i));
        builder.append(it.currentValue());
      } else {
        builder.append(it.next(dValue));
      }
    }

    public ColumnStorage<?> getResult() {
      return builder.seal();
    }
  }

  private abstract static class RunningStatisticLong implements RunningStatistic<Long> {
    BuilderForLong builder;
    ColumnAggregatedProblemAggregator columnAggregatedProblemAggregator;
    Column sourceColumn;

    RunningStatisticLong(
        Column sourceColumn, IntegerType type, ProblemAggregator problemAggregator) {
      columnAggregatedProblemAggregator = new ColumnAggregatedProblemAggregator(problemAggregator);
      this.sourceColumn = sourceColumn;
      this.builder =
          Builder.getForLong(type, sourceColumn.getSize(), columnAggregatedProblemAggregator);
    }

    public void calculateNextValue(int i, RunningIterator<Long> it) {
      Object value = sourceColumn.getStorage().getItemBoxed(i);
      if (value == null) {
        columnAggregatedProblemAggregator.reportColumnAggregatedProblem(
            new IgnoredNothing(sourceColumn.getName(), i));
        builder.append(it.currentValue());
      } else {
        builder.append(it.next(NumericConverter.coerceToLong(value)));
      }
    }

    public ColumnStorage<?> getResult() {
      return builder.seal();
    }
  }

  private abstract static class RunningIteratorBase implements RunningIterator<Double> {

    protected double current;
    private boolean isInitialized = false;

    @Override
    public Double next(Double value) {
      if (value != null) {
        if (!isInitialized) {
          isInitialized = true;
          initialize(value);
        } else {
          increment(value);
        }
      }
      return isInitialized ? getCurrent() : null;
    }

    @Override
    public Double currentValue() {
      return isInitialized ? getCurrent() : null;
    }

    protected void initialize(double value) {
      current = value;
    }

    protected abstract void increment(double value);

    protected double getCurrent() {
      return current;
    }
  }

  private static class RunningSumStatistic extends RunningStatisticDouble {
    RunningSumStatistic(Column sourceColumn, ProblemAggregator problemAggregator) {
      super(sourceColumn, problemAggregator);
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningSumIterator();
    }
  }

  private static class RunningMeanStatistic extends RunningStatisticDouble {
    RunningMeanStatistic(Column sourceColumn, ProblemAggregator problemAggregator) {
      super(sourceColumn, problemAggregator);
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningMeanIterator();
    }
  }

  private static class RunningProductStatistic extends RunningStatisticDouble {
    RunningProductStatistic(Column sourceColumn, ProblemAggregator problemAggregator) {
      super(sourceColumn, problemAggregator);
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningProductIterator();
    }
  }

  private static class RunningVarianceStatistic extends RunningStatisticDouble {
    private final boolean isPopulationVariance;

    RunningVarianceStatistic(
        Column sourceColumn, ProblemAggregator problemAggregator, boolean isPopulationVariance) {
      super(sourceColumn, problemAggregator);
      this.isPopulationVariance = isPopulationVariance;
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningVarianceIterator(isPopulationVariance);
    }
  }

  private static class RunningStandardDeviationStatistic extends RunningStatisticDouble {
    private final boolean isPopulation;

    RunningStandardDeviationStatistic(
        Column sourceColumn, ProblemAggregator problemAggregator, boolean isPopulation) {
      super(sourceColumn, problemAggregator);
      this.isPopulation = isPopulation;
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningStandardDeviationIterator(isPopulation);
    }
  }

  private static class RunningSkewStatistic extends RunningStatisticDouble {
    private final boolean isPopulation;

    RunningSkewStatistic(
        Column sourceColumn, ProblemAggregator problemAggregator, boolean isPopulation) {
      super(sourceColumn, problemAggregator);
      this.isPopulation = isPopulation;
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningSkewIterator(isPopulation);
    }
  }

  private static class RunningKurtosisStatistic extends RunningStatisticDouble {
    RunningKurtosisStatistic(Column sourceColumn, ProblemAggregator problemAggregator) {
      super(sourceColumn, problemAggregator);
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningKurtosisIterator();
    }
  }

  private static class RunningSumIterator extends RunningIteratorBase {
    protected double sum;

    @Override
    public void initialize(double value) {
      super.initialize(value);
      sum = value;
    }

    @Override
    public void increment(double value) {
      sum += value;
    }

    @Override
    public double getCurrent() {
      return sum;
    }
  }

  private static class RunningProductIterator extends RunningIteratorBase {
    @Override
    public void increment(double value) {
      current *= value;
    }
  }

  private static class RunningMeanIterator extends RunningSumIterator {
    protected int currentCount;

    @Override
    public void increment(double value) {
      super.increment(value);
      currentCount++;
    }

    @Override
    public void initialize(double value) {
      super.initialize(value);
      currentCount = 1;
    }

    @Override
    public double getCurrent() {
      return sum / currentCount;
    }
  }

  /**
   * The sums of powers are of the deviations from the first value: of the values themselves, large
   * numbers that lie close together would have no digits left for the differences between them.
   */
  private static class RunningVarianceIterator extends RunningMeanIterator {
    private double origin;
    protected double deviationSum;
    protected double sumSquares;
    protected boolean isPopulation;

    RunningVarianceIterator(boolean isPopulation) {
      this.isPopulation = isPopulation;
    }

    protected double deviation(double value) {
      return value - origin;
    }

    @Override
    public void increment(double value) {
      super.increment(value);
      double deviation = deviation(value);
      deviationSum += deviation;
      sumSquares += deviation * deviation;
    }

    @Override
    public void initialize(double value) {
      super.initialize(value);
      origin = value;
      // Not zero where the first value is infinite or not a number.
      deviationSum = deviation(value);
      sumSquares = deviationSum * deviationSum;
    }

    @Override
    public double getCurrent() {
      double mean = deviationSum / currentCount;
      double denominator = isPopulation ? currentCount : currentCount - 1;
      return (sumSquares - 2 * mean * deviationSum + currentCount * mean * mean) / denominator;
    }
  }

  private static class RunningStandardDeviationIterator extends RunningVarianceIterator {
    RunningStandardDeviationIterator(boolean isPopulation) {
      super(isPopulation);
    }

    @Override
    public double getCurrent() {
      return Math.sqrt(super.getCurrent());
    }
  }

  private static class RunningSkewIterator extends RunningStandardDeviationIterator {
    protected double sumCubes;

    RunningSkewIterator(boolean isPopulation) {
      super(isPopulation);
    }

    @Override
    public void increment(double value) {
      super.increment(value);
      double deviation = deviation(value);
      sumCubes += deviation * deviation * deviation;
    }

    @Override
    public void initialize(double value) {
      super.initialize(value);
      double deviation = deviation(value);
      sumCubes = deviation * deviation * deviation;
    }

    @Override
    public double getCurrent() {
      if (currentCount <= 2) {
        return Double.NaN;
      }
      double mean = deviationSum / currentCount;
      double standardDeviation = super.getCurrent();
      double denominator =
          isPopulation
              ? currentCount
              : ((double) ((currentCount - 1) * (currentCount - 2)) / (double) currentCount);
      double scale =
          1.0 / (standardDeviation * standardDeviation * standardDeviation) / denominator;
      return (sumCubes - 3 * mean * sumSquares + 2 * mean * mean * deviationSum) * scale;
    }
  }

  private static class RunningKurtosisIterator extends RunningVarianceIterator {
    private double sumCubes;
    private double sumQuads;

    RunningKurtosisIterator() {
      super(false);
    }

    @Override
    public void increment(double value) {
      super.increment(value);
      double deviation = deviation(value);
      sumCubes += deviation * deviation * deviation;
      sumQuads += deviation * deviation * deviation * deviation;
    }

    @Override
    public void initialize(double value) {
      super.initialize(value);
      double deviation = deviation(value);
      sumCubes = deviation * deviation * deviation;
      sumQuads = deviation * deviation * deviation * deviation;
      currentCount = 1;
    }

    @Override
    public double getCurrent() {
      if (currentCount <= 3) {
        return Double.NaN;
      }
      double mean = deviationSum / currentCount;
      double variance = super.getCurrent();
      double scale =
          (double) (currentCount * (currentCount + 1))
              / (double)
                  ((currentCount - 1)
                      * (currentCount - 2)
                      * (currentCount - 3)
                      * variance
                      * variance);
      double shift =
          (double) (3 * (currentCount - 1) * (currentCount - 1))
              / (double) ((currentCount - 2) * (currentCount - 3));
      double kurtosis =
          (sumQuads
                      - 4 * mean * sumCubes
                      + 6 * mean * mean * sumSquares
                      - 3 * mean * mean * mean * deviationSum)
                  * scale
              - shift;
      return kurtosis;
    }
  }

  private static class RunningMinStatistic extends RunningStatisticDouble {
    RunningMinStatistic(Column sourceColumn, ProblemAggregator problemAggregator) {
      super(sourceColumn, problemAggregator);
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningMinIterator();
    }

    private static class RunningMinIterator extends RunningIteratorBase {

      @Override
      public void increment(double value) {
        current = Math.min(current, value);
      }
    }
  }

  private static class RunningMaxStatistic extends RunningStatisticDouble {
    RunningMaxStatistic(Column sourceColumn, ProblemAggregator problemAggregator) {
      super(sourceColumn, problemAggregator);
    }

    @Override
    public RunningIterator<Double> getNewIterator() {
      return new RunningMaxIterator();
    }

    private static class RunningMaxIterator extends RunningIteratorBase {

      @Override
      public void increment(double value) {
        current = Math.max(current, value);
      }
    }
  }

  private static class RunningMinLongStatistic extends RunningStatisticLong {
    RunningMinLongStatistic(
        Column sourceColumn, ProblemAggregator problemAggregator, IntegerType type) {
      super(sourceColumn, type, problemAggregator);
    }

    @Override
    public RunningIterator<Long> getNewIterator() {
      return new RunningMinLongIterator();
    }

    private static class RunningMinLongIterator extends RunningIteratorLong {

      @Override
      public void increment(long value) {
        current = Math.min(current, value);
      }
    }
  }

  private static class RunningMaxLongStatistic extends RunningStatisticLong {
    RunningMaxLongStatistic(
        Column sourceColumn, ProblemAggregator problemAggregator, IntegerType type) {
      super(sourceColumn, type, problemAggregator);
    }

    @Override
    public RunningIterator<Long> getNewIterator() {
      return new RunningMaxLongIterator();
    }

    private static class RunningMaxLongIterator extends RunningIteratorLong {

      @Override
      public void increment(long value) {
        current = Math.max(current, value);
      }
    }
  }

  private abstract static class RunningIteratorLong implements RunningIterator<Long> {
    protected long current;
    private boolean isInitialized = false;

    @Override
    public Long next(Long value) {
      if (value != null) {
        if (!isInitialized) {
          isInitialized = true;
          initialize(value);
        } else {
          increment(value);
        }
      }
      return isInitialized ? getCurrent() : null;
    }

    @Override
    public Long currentValue() {
      return isInitialized ? getCurrent() : null;
    }

    protected void initialize(long value) {
      current = value;
    }

    protected abstract void increment(long value);

    protected long getCurrent() {
      return current;
    }
  }
}

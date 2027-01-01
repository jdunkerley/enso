package org.enso.table.aggregations;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.List;
import org.enso.base.polyglot.NumericConverter;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.InferredIntegerBuilder;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.ColumnStorageWithInferredStorage;
import org.enso.table.data.column.storage.type.BigDecimalType;
import org.enso.table.data.column.storage.type.BigIntegerType;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.IntegerType;
import org.enso.table.data.column.storage.type.NullType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;
import org.enso.table.problems.ProblemAggregator;
import org.graalvm.polyglot.Context;

/** Aggregate Column multiplying the values of a group. */
public class Product extends Aggregator {
  private final ColumnStorage<?> inputStorage;
  private final StorageType<?> inputType;

  public Product(String name, Column column) {
    super(name);
    inputStorage = ColumnStorageWithInferredStorage.resolveStorage(column.getStorage());
    inputType = StorageType.ofStorage(inputStorage);
  }

  @Override
  public Builder makeBuilder(int size, ProblemAggregator problemAggregator) {
    return switch (inputType) {
      // As for Sum: a column of whole numbers grows to a big integer one where it has to.
      case IntegerType _ -> new InferredIntegerBuilder(size, problemAggregator);
      case BigIntegerType _ -> Builder.getForBigInteger(size, problemAggregator);
      case FloatType floatType -> Builder.getForDouble(floatType, size, problemAggregator);
      case BigDecimalType bigDecimalType ->
          Builder.getForType(bigDecimalType, size, problemAggregator);
      case NullType nullType -> Builder.getForType(nullType, size, problemAggregator);
      default ->
          throw new IllegalStateException(
              "Unexpected input type for Product aggregate: " + inputType);
    };
  }

  @Override
  public Object aggregate(List<Integer> indexes, ProblemAggregator problemAggregator) {
    Context context = Context.getCurrent();
    Object product = null;
    for (int row : indexes) {
      Object value = inputStorage.getItemBoxed(row);
      if (value != null) {
        product = multiply(product, value);
      }
      context.safepoint();
    }
    return product;
  }

  private Object multiply(Object product, Object value) {
    return switch (inputType) {
      case FloatType _ -> {
        double factor = NumericConverter.coerceToDouble(value);
        yield product == null ? factor : (Double) product * factor;
      }
      case BigDecimalType _ -> {
        BigDecimal factor = NumericConverter.coerceToBigDecimal(value);
        yield product == null ? factor : ((BigDecimal) product).multiply(factor);
      }
      default -> multiplyIntegers(product, value);
    };
  }

  /** A Long for as long as the product fits one, then a BigInteger. */
  private static Object multiplyIntegers(Object product, Object value) {
    Long factor =
        NumericConverter.isCoercibleToLong(value) ? NumericConverter.coerceToLong(value) : null;
    if (product == null) {
      return factor != null ? factor : NumericConverter.coerceToBigInteger(value);
    }
    if (product instanceof Long soFar && factor != null) {
      try {
        return Math.multiplyExact(soFar.longValue(), factor.longValue());
      } catch (ArithmeticException overflow) {
        return BigInteger.valueOf(soFar).multiply(BigInteger.valueOf(factor));
      }
    }
    return NumericConverter.coerceToBigInteger(product)
        .multiply(NumericConverter.coerceToBigInteger(value));
  }
}

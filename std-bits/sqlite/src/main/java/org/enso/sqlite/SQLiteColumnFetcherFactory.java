package org.enso.sqlite;

import java.sql.ResultSet;
import java.sql.SQLException;
import org.enso.database.fetchers.BaseColumnFetcher;
import org.enso.database.fetchers.ColumnFetcher;
import org.enso.database.fetchers.ColumnFetcherFactory;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.BuilderForLong;
import org.enso.table.data.column.storage.type.IntegerType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;
import org.enso.table.data.table.problems.ArithmeticOverflow;
import org.enso.table.problems.ProblemAggregator;

public class SQLiteColumnFetcherFactory extends ColumnFetcherFactory.DefaultColumnFetcherFactory {
  public static final ColumnFetcherFactory INSTANCE = new SQLiteColumnFetcherFactory();

  @Override
  public ColumnFetcher forStorageType(
      StorageType<?> storageType,
      int index,
      String columnName,
      ProblemAggregator problemAggregator) {
    return storageType instanceof IntegerType type
        // JDBC column indices are 1-based.
        ? new IntegerFetcher(index + 1, columnName, type, problemAggregator)
        : super.forStorageType(storageType, index, columnName, problemAggregator);
  }

  /**
   * Where a calculation with whole numbers overflows, SQLite goes on with a float. Read as a whole
   * number that would be the largest or the smallest one there is; here it is missing, with the
   * warning that the in-memory table gives.
   */
  private static final class IntegerFetcher extends BaseColumnFetcher {
    private static final Object OVERFLOW = new Object();
    private final BuilderForLong longBuilder;
    private final IntegerType type;
    private final ProblemAggregator problemAggregator;
    private long overflows = 0;

    IntegerFetcher(int index, String name, IntegerType type, ProblemAggregator problemAggregator) {
      super(index, name, Builder.getForLong(type, DEFAULT_SIZE, problemAggregator));
      this.longBuilder = (BuilderForLong) builder;
      this.type = type;
      this.problemAggregator = problemAggregator;
    }

    @Override
    public void append(ResultSet resultSet) throws SQLException {
      long value = resultSet.getLong(index());
      if (resultSet.wasNull()) {
        longBuilder.appendNulls(1);
      } else if (isOverflow(value, resultSet)) {
        appendOverflow();
      } else {
        longBuilder.appendLong(value);
      }
    }

    @Override
    public Object getValue(ResultSet resultSet) throws SQLException {
      long value = resultSet.getLong(index());
      if (resultSet.wasNull()) {
        return null;
      }
      // It is reported only if it is appended: of the rows read so, only the last one is.
      return isOverflow(value, resultSet) ? OVERFLOW : (Object) value;
    }

    @Override
    public void appendValue(Object value) {
      if (value == OVERFLOW) {
        appendOverflow();
      } else {
        super.appendValue(value);
      }
    }

    private void appendOverflow() {
      overflows++;
      longBuilder.appendNulls(1);
    }

    private boolean isOverflow(long value, ResultSet resultSet) throws SQLException {
      return (value == Long.MAX_VALUE || value == Long.MIN_VALUE)
          && resultSet.getObject(index()) instanceof Double;
    }

    @Override
    public Column seal() {
      if (overflows > 0) {
        problemAggregator.report(new ArithmeticOverflow(type, overflows, null));
      }
      return super.seal();
    }
  }
}

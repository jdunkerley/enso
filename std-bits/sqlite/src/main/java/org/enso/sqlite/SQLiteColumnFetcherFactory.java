package org.enso.sqlite;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import org.enso.database.fetchers.BaseColumnFetcher;
import org.enso.database.fetchers.ColumnFetcher;
import org.enso.database.fetchers.ColumnFetcherFactory;
import org.enso.database.fetchers.GenericColumnFetcher;
import org.enso.polyglot.common_utils.Core_Date_Utils;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.builder.BuilderForLong;
import org.enso.table.data.column.storage.type.DateTimeType;
import org.enso.table.data.column.storage.type.DateType;
import org.enso.table.data.column.storage.type.IntegerType;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.column.storage.type.TimeOfDayType;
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
    // JDBC column indices are 1-based.
    return switch (storageType) {
      case IntegerType type ->
          new IntegerFetcher(index + 1, columnName, type, problemAggregator);
      case DateType type ->
          new TextDateFetcher<>(
              index + 1,
              columnName,
              type,
              problemAggregator,
              SQLiteDates::parseDate,
              SQLiteDates.DATE);
      case TimeOfDayType type ->
          new TextDateFetcher<>(
              index + 1,
              columnName,
              type,
              problemAggregator,
              SQLiteDates::parseTime,
              SQLiteDates.TIME);
      case DateTimeType type ->
          // The storage type that keeps a time zone is the one of a column without a zone here: see
          // `result_set_to_table`.
          new TextDateFetcher<>(
              index + 1,
              columnName,
              DateTimeType.INSTANCE,
              problemAggregator,
              SQLiteColumnFetcherFactory::parseDateTime,
              type.hasTimeZone() ? SQLiteDates.LOCAL : SQLiteDates.ZONED);
      default -> super.forStorageType(storageType, index, columnName, problemAggregator);
    };
  }

  /**
   * A moment with an offset is given in the system zone, as PostgreSQL gives it. One without is
   * taken as a time of that zone, since a Date_Time in memory always has one.
   */
  private static ZonedDateTime parseDateTime(String text) {
    var zone = Core_Date_Utils.defaultSystemZone();
    var instant = SQLiteDates.parseZoned(text);
    if (instant != null) {
      return instant.atZone(zone);
    }
    var local = SQLiteDates.parseLocal(text);
    return local == null ? null : local.atZone(zone);
  }

  /**
   * Reads dates and times from their text: the driver reads {@code 10:11:12.5} as 5 milliseconds and
   * fails on a date. A value that is none is missing, with a warning; see {@link SQLiteDates}.
   */
  private static final class TextDateFetcher<T> extends GenericColumnFetcher<T> {
    private static final Object UNREADABLE = new Object();
    private static final int MAX_EXAMPLES = 3;
    private final Function<String, T> parse;
    private final ProblemAggregator problemAggregator;
    private final List<String> examples = new ArrayList<>();
    private long unreadable = 0;
    private String last = null;
    private final String kind;
    private final List<String> otherForms = new ArrayList<>();
    private long otherFormCount = 0;

    TextDateFetcher(
        int index,
        String name,
        StorageType<T> type,
        ProblemAggregator problemAggregator,
        Function<String, T> parse,
        String kind) {
      super(index, name, type, problemAggregator);
      this.kind = kind;
      this.parse = parse;
      this.problemAggregator = problemAggregator;
    }

    @Override
    public Object getValue(ResultSet resultSet) throws SQLException {
      var value = resultSet.getObject(index());
      if (value == null) {
        return null;
      }
      var parsed = value instanceof String text ? parse.apply(text) : null;
      if (parsed != null) {
        // The query brings a column that has other forms into Enso's, so such a value is newer.
        if (!value.equals(SQLiteDates.canonical(value, kind))) {
          otherFormCount++;
          if (otherForms.size() < MAX_EXAMPLES) {
            otherForms.add((String) value);
          }
        }
        return parsed;
      }
      last = value instanceof byte[] ? "binary data" : value.toString();
      return UNREADABLE;
    }

    @Override
    public void appendValue(Object value) {
      if (value == UNREADABLE) {
        unreadable++;
        if (examples.size() < MAX_EXAMPLES) {
          examples.add(last);
        }
        super.appendValue(null);
      } else {
        super.appendValue(value);
      }
    }

    @Override
    public Column seal() {
      if (unreadable > 0) {
        problemAggregator.report(new UnreadableDates(name(), unreadable, examples));
      }
      if (otherFormCount > 0) {
        problemAggregator.report(new UnexpectedDateForms(name(), otherFormCount, otherForms));
      }
      return super.seal();
    }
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

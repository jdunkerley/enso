package org.enso.microsoft;

import com.microsoft.sqlserver.jdbc.ISQLServerBulkData;
import com.microsoft.sqlserver.jdbc.SQLServerBulkCopy;
import com.microsoft.sqlserver.jdbc.SQLServerBulkCopyOptions;
import com.microsoft.sqlserver.jdbc.SQLServerConnection;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.enso.base.ProgressReporter;
import org.enso.database.BulkInsert;
import org.enso.database.JDBCBatchInsert;
import org.enso.database.JDBCValueSetter;
import org.enso.database.audit.LocalAuditedConnection;
import org.enso.table.data.column.storage.ColumnStorage;
import org.graalvm.polyglot.Value;

/**
 * Uploads rows to SQL Server with its bulk copy, on the caller's connection and transaction. The
 * columns are mapped by position and each value is converted and checked here ({@link
 * SQLServerColumn}): the driver would otherwise match names that it has trimmed, cut numbers to the
 * width of their column and hide why a value is refused.
 *
 * <p>Plain inserts are used for a few rows, which bulk copy takes longer to start than to write,
 * and for whatever bulk copy would not write as an insert does.
 */
public final class SQLServerBulkInsert implements BulkInsert {
  /** Below this many rows plain inserts are the quicker, with 40 ms to the server and back. */
  static final int BULK_ROWS = 300;

  private static final int BATCH_ROWS = 10_000;

  private final JDBCBatchInsert plain = new JDBCBatchInsert();

  @Override
  public String statement(String insertTemplate, String tableName, String[] columnNames) {
    return plain.statement(insertTemplate, tableName, columnNames);
  }

  @Override
  public Value batchInsert(
      Connection connection,
      String insertTemplate,
      String tableName,
      String[] columnNames,
      JDBCValueSetter jdbcValueSetter,
      ColumnStorage<?>[] storages,
      int batchSize,
      boolean[] dateTimeWithTimezone,
      int[] sqlTypeHintIds,
      boolean useSqlTypeHintsForNullValues,
      boolean supportsSeparateNaN,
      boolean supportsInfinity,
      int numRows) {
    if (numRows >= BULK_ROWS) {
      try {
        var columns = match(SQLServerColumn.of(connection, tableName), columnNames);
        if (columns != null && checked(columns, storages, numRows)) {
          copy(connection, insertTemplate, tableName, columns, storages, numRows);
          return Value.asValue(null);
        }
      } catch (Exception e) {
        return JDBCBatchInsert.wrapException(e, insertTemplate);
      }
    }
    return plain.batchInsert(
        connection,
        insertTemplate,
        tableName,
        columnNames,
        jdbcValueSetter,
        storages,
        batchSize,
        dateTimeWithTimezone,
        sqlTypeHintIds,
        useSqlTypeHintsForNullValues,
        supportsSeparateNaN,
        supportsInfinity,
        numRows);
  }

  /**
   * The column of the table for each name, or {@code null} if bulk copy cannot write them all: a
   * name that is none, or of more than one, or a column that bulk copy leaves to an insert.
   */
  private static SQLServerColumn[] match(List<SQLServerColumn> columns, String[] names) {
    var matched = new SQLServerColumn[names.length];
    for (int i = 0; i < names.length; i++) {
      var name = names[i];
      var found = columns.stream().filter(column -> column.name().equals(name)).toList();
      if (found.isEmpty()) {
        found = columns.stream().filter(column -> column.name().equalsIgnoreCase(name)).toList();
      }
      if (found.size() != 1 || !found.get(0).isWritable()) {
        return null;
      }
      matched[i] = found.get(0);
    }
    return matched;
  }

  /**
   * Whether every value is of a kind that its column takes. A value that does not fit is an error
   * here, before anything is sent: the driver would say only that it could not read the data.
   */
  private static boolean checked(
      SQLServerColumn[] columns, ColumnStorage<?>[] storages, int numRows) throws SQLException {
    for (int row = 0; row < numRows; row++) {
      for (int c = 0; c < columns.length; c++) {
        var value = storages[c].getItemBoxed(row);
        if (value != null && !columns[c].takes(value)) {
          return false;
        }
        columns[c].convert(value, row + 1);
      }
    }
    return true;
  }

  private static void copy(
      Connection connection,
      String statement,
      String tableName,
      SQLServerColumn[] columns,
      ColumnStorage<?>[] storages,
      int numRows)
      throws SQLException {
    // The driver's own copy API passes the audit wrapper by, so the statement is logged here.
    LocalAuditedConnection.auditStatement(connection, "bulk", statement);
    var options = new SQLServerBulkCopyOptions();
    // Without these a `NULL` would become the column's default, and checks and triggers be passed
    // by.
    options.setKeepNulls(true);
    options.setCheckConstraints(true);
    options.setFireTriggers(true);
    options.setBatchSize(BATCH_ROWS);
    options.setBulkCopyTimeout(copyTimeout(connection, numRows));
    try (var bulk = new SQLServerBulkCopy(connection.unwrap(SQLServerConnection.class));
        var progress = ProgressReporter.createWithStep("batchInsert", numRows, BATCH_ROWS)) {
      bulk.setBulkCopyOptions(options);
      bulk.setDestinationTableName(SQLServerColumn.quote(tableName));
      for (int c = 0; c < columns.length; c++) {
        bulk.addColumnMapping(c + 1, columns[c].position());
      }
      var rows = new Rows(columns, storages, numRows, progress);
      try {
        bulk.writeToServer(rows);
      } catch (SQLException e) {
        // The driver says of any exception from the data only that it could not read it.
        if (rows.stopped != null) {
          throw rows.stopped;
        }
        throw e;
      }
    }
  }

  /**
   * The `queryTimeout` of the connection for each batch, as it applies to each batch of plain
   * inserts; 0, which is no limit, if it has none.
   */
  private static int copyTimeout(Connection connection, int numRows) throws SQLException {
    // A statement starts with the timeout that the connection was given.
    try (var statement = connection.createStatement()) {
      long batches = (numRows + BATCH_ROWS - 1L) / BATCH_ROWS;
      long seconds = Math.max(0, statement.getQueryTimeout()) * batches;
      return (int) Math.min(seconds, Integer.MAX_VALUE);
    }
  }

  private static final class Rows implements ISQLServerBulkData {
    private final SQLServerColumn[] columns;
    private final ColumnStorage<?>[] storages;
    private final int numRows;
    private final ProgressReporter progress;
    private int next = 0;
    private RuntimeException stopped;

    private Rows(
        SQLServerColumn[] columns,
        ColumnStorage<?>[] storages,
        int numRows,
        ProgressReporter progress) {
      this.columns = columns;
      this.storages = storages;
      this.numRows = numRows;
      this.progress = progress;
    }

    @Override
    public Set<Integer> getColumnOrdinals() {
      var ordinals = new LinkedHashSet<Integer>();
      for (int i = 1; i <= columns.length; i++) {
        ordinals.add(i);
      }
      return ordinals;
    }

    @Override
    public String getColumnName(int column) {
      return columns[column - 1].name();
    }

    @Override
    public int getColumnType(int column) {
      return columns[column - 1].jdbcType();
    }

    @Override
    public int getPrecision(int column) {
      return columns[column - 1].declaredPrecision();
    }

    @Override
    public int getScale(int column) {
      return columns[column - 1].scale();
    }

    @Override
    public boolean next() {
      return next++ < numRows;
    }

    @Override
    public Object[] getRowData() {
      var row = new Object[columns.length];
      try {
        for (int c = 0; c < columns.length; c++) {
          row[c] = columns[c].convert(storages[c].getItemBoxed(next - 1), next);
        }
      } catch (SQLException e) {
        // Not to be reached: every value was converted before the first was sent.
        throw new IllegalStateException(e);
      }
      // Also where an interrupt from the engine stops the upload. Not in next(): the driver closes
      // the connection on an exception from there, and keeps it on one from here.
      try {
        progress.advance();
      } catch (RuntimeException e) {
        stopped = e;
        throw e;
      }
      return row;
    }
  }
}

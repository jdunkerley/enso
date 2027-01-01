package org.enso.microsoft;

import java.sql.Connection;
import org.enso.database.BulkInsert;
import org.enso.database.JDBCBatchInsert;
import org.enso.database.JDBCValueSetter;
import org.enso.table.data.column.storage.ColumnStorage;
import org.graalvm.polyglot.Value;

/**
 * Uploads rows to SQL Server through its bulk copy. The driver turns a batch of inserts into one
 * where the connection's properties say so (see {@code SQLServer_Details}), which pays only in
 * large batches: in batches of a hundred rows it is slower than plain inserts.
 */
public final class SQLServerBulkInsert implements BulkInsert {
  private static final int BATCH_ROWS = 10_000;

  private final JDBCBatchInsert batches = new JDBCBatchInsert();

  @Override
  public String statement(String insertTemplate, String tableName, String[] columnNames) {
    return batches.statement(insertTemplate, tableName, columnNames);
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
    return batches.batchInsert(
        connection,
        insertTemplate,
        tableName,
        columnNames,
        jdbcValueSetter,
        storages,
        BATCH_ROWS,
        dateTimeWithTimezone,
        sqlTypeHintIds,
        useSqlTypeHintsForNullValues,
        supportsSeparateNaN,
        supportsInfinity,
        numRows);
  }
}

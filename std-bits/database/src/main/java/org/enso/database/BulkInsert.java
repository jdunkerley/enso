package org.enso.database;

import java.sql.Connection;
import org.enso.table.data.column.storage.ColumnStorage;
import org.graalvm.polyglot.Value;

/**
 * Writes the rows of an in-memory table into a table of a database. {@link JDBCBatchInsert} is the
 * default; a backend with a faster way gives its own to {@code JDBC_Connection.create}.
 */
public interface BulkInsert {
  /**
   * The statement that {@link #batchInsert} runs, for logs and errors.
   *
   * @param insertTemplate the prepared `INSERT` of one row into the table
   * @param tableName the table's name, not quoted
   * @param columnNames the names of the columns written, not quoted
   */
  String statement(String insertTemplate, String tableName, String[] columnNames);

  /**
   * Writes the first {@code numRows} rows. It is the caller's responsibility to run this within a
   * transaction.
   *
   * @param storages the columns, in the order of {@code columnNames}
   * @param dateTimeWithTimezone for each column, whether its date-times keep their zone
   * @param sqlTypeHintIds for each column, the {@link java.sql.Types} id of the column written to
   * @return Nothing; or the names of the columns whose times were cut to the precision of the
   *     database; or a dataflow error
   */
  Value batchInsert(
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
      int numRows);
}

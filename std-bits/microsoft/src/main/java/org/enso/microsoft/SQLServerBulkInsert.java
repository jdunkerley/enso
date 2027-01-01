package org.enso.microsoft;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;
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
    JDBCValueSetter setter;
    try {
      setter = new SQLServerJDBCValueSetter(placesOfSeconds(connection, tableName, columnNames));
    } catch (SQLException e) {
      return JDBCBatchInsert.wrapException(e, insertTemplate);
    }
    return batches.batchInsert(
        connection,
        insertTemplate,
        tableName,
        columnNames,
        setter,
        storages,
        BATCH_ROWS,
        dateTimeWithTimezone,
        sqlTypeHintIds,
        useSqlTypeHintsForNullValues,
        supportsSeparateNaN,
        supportsInfinity,
        numRows);
  }

  private static final Set<String> TIMES =
      Set.of("time", "datetime", "datetime2", "datetimeoffset", "smalldatetime");

  /** For each column, the places of a second it keeps; -1 for one that is no time. */
  private static int[] placesOfSeconds(
      Connection connection, String tableName, String[] columnNames) throws SQLException {
    var columns =
        Arrays.stream(columnNames)
            .map(SQLServerBulkInsert::quote)
            .collect(Collectors.joining(", "));
    try (var statement = connection.createStatement();
        var empty =
            statement.executeQuery("SELECT TOP 0 " + columns + " FROM " + quote(tableName))) {
      var metadata = empty.getMetaData();
      var places = new int[columnNames.length];
      for (int i = 0; i < places.length; i++) {
        boolean isTime = TIMES.contains(metadata.getColumnTypeName(i + 1));
        places[i] = isTime ? metadata.getScale(i + 1) : -1;
      }
      return places;
    }
  }

  private static String quote(String identifier) {
    return '"' + identifier.replace("\"", "\"\"") + '"';
  }
}

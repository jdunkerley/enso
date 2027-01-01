package org.enso.postgres;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.stream.Collectors;
import org.enso.base.ProgressReporter;
import org.enso.database.BulkInsert;
import org.enso.database.JDBCBatchInsert;
import org.enso.database.JDBCValueSetter;
import org.enso.database.audit.LocalAuditedConnection;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.AnyObjectType;
import org.enso.table.geometry.Geometry;
import org.graalvm.polyglot.Value;
import org.postgresql.PGConnection;
import org.postgresql.copy.CopyIn;

/**
 * Uploads rows to PostgreSQL with {@code COPY … FROM STDIN}, in its text format, on the caller's
 * connection and transaction.
 *
 * <p>The text format escapes line breaks, so a row is a line, and the line the server names in an
 * error is the row.
 *
 * <p>The server parses each value as the type of its column, so a value is written as PostgreSQL
 * would have converted it from the parameter {@link JDBCBatchInsert} binds.
 */
public final class PostgresCopyInsert implements BulkInsert {
  private static final int FLUSH_CHARS = 64 * 1024;

  /** The significant digits PostgreSQL keeps when it converts a `float8` to `numeric`. */
  private static final MathContext FLOAT8_AS_NUMERIC = new MathContext(15, RoundingMode.HALF_EVEN);

  @Override
  public String statement(String insertTemplate, String tableName, String[] columnNames) {
    var columns =
        Arrays.stream(columnNames).map(PostgresCopyInsert::quote).collect(Collectors.joining(", "));
    return "COPY " + quote(tableName) + " (" + columns + ") FROM STDIN";
  }

  private static String quote(String identifier) {
    return '"' + identifier.replace("\"", "\"\"") + '"';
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
    var copyStatement = statement(insertTemplate, tableName, columnNames);
    try {
      // Objects of other classes (a driver's own types) are only known to the driver's binding.
      if (!allHaveText(storages, numRows)) {
        return new JDBCBatchInsert()
            .batchInsert(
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

      var rows =
          new Rows(
              columnNames,
              storages,
              dateTimeWithTimezone,
              sqlTypeHintIds,
              supportsSeparateNaN,
              supportsInfinity);
      copy(connection, copyStatement, rows, numRows, batchSize);
      return Value.asValue(
          rows.cutColumns.isEmpty() ? null : rows.cutColumns.toArray(String[]::new));
    } catch (Exception e) {
      return JDBCBatchInsert.wrapException(e, copyStatement);
    }
  }

  private static void copy(
      Connection connection, String copyStatement, Rows rows, int numRows, int progressStep)
      throws SQLException {
    // The driver's own copy API passes the audit wrapper by, so the statement is logged here.
    LocalAuditedConnection.auditStatement(connection, "copy", copyStatement);
    CopyIn copy = connection.unwrap(PGConnection.class).getCopyAPI().copyIn(copyStatement);
    try (var progress = ProgressReporter.createWithStep("batchInsert", numRows, progressStep)) {
      var buffer = new StringBuilder(FLUSH_CHARS + 1024);
      for (int row = 0; row < numRows; row++) {
        rows.append(buffer, row);
        if (buffer.length() >= FLUSH_CHARS) {
          send(copy, buffer);
        }
        // Also where an interrupt from the engine stops the upload.
        progress.advance();
      }
      send(copy, buffer);
      long written = copy.endCopy();
      if (written != numRows) {
        throw new IllegalStateException(
            "The upload unexpectedly wrote " + written + " rows instead of " + numRows + " rows.");
      }
    } finally {
      // Left open, the connection could neither roll back nor run anything else.
      if (copy.isActive()) {
        try {
          copy.cancelCopy();
        } catch (SQLException e) {
          // What ended the copy is what to report. The rollback that follows closes a connection
          // that is broken.
        }
      }
    }
  }

  private static void send(CopyIn copy, StringBuilder buffer) throws SQLException {
    var bytes = buffer.toString().getBytes(StandardCharsets.UTF_8);
    copy.writeToCopy(bytes, 0, bytes.length);
    buffer.setLength(0);
  }

  /** Whether every value can be written as text. A typed column's can. */
  private static boolean allHaveText(ColumnStorage<?>[] storages, int numRows) {
    for (var storage : storages) {
      if (storage.typeChar() != AnyObjectType.INSTANCE.typeChar()) {
        continue;
      }
      for (int row = 0; row < numRows; row++) {
        var value = storage.getItemBoxed(row);
        if (value != null && !hasText(value)) {
          return false;
        }
      }
    }
    return true;
  }

  private static boolean hasText(Object value) {
    return switch (value) {
      case Boolean b -> true;
      case Byte b -> true;
      case Short s -> true;
      case Integer i -> true;
      case Long l -> true;
      case BigInteger i -> true;
      case Float f -> true;
      case Double d -> true;
      case BigDecimal d -> true;
      case String s -> true;
      case ZonedDateTime t -> true;
      case LocalTime t -> true;
      case LocalDate d -> true;
      case byte[] b -> true;
      case Geometry g -> true;
      default -> false;
    };
  }

  /** Writes rows in the text format of {@code COPY}. */
  private static final class Rows {
    private final String[] columnNames;
    private final ColumnStorage<?>[] storages;
    private final boolean[] dateTimeWithTimezone;
    private final int[] sqlTypeHintIds;
    private final boolean supportsSeparateNaN;
    private final boolean supportsInfinity;

    /** The columns with a time that had more digits than PostgreSQL keeps. */
    private final Set<String> cutColumns = new LinkedHashSet<>();

    Rows(
        String[] columnNames,
        ColumnStorage<?>[] storages,
        boolean[] dateTimeWithTimezone,
        int[] sqlTypeHintIds,
        boolean supportsSeparateNaN,
        boolean supportsInfinity) {
      this.columnNames = columnNames;
      this.storages = storages;
      this.dateTimeWithTimezone = dateTimeWithTimezone;
      this.sqlTypeHintIds = sqlTypeHintIds;
      this.supportsSeparateNaN = supportsSeparateNaN;
      this.supportsInfinity = supportsInfinity;
    }

    void append(StringBuilder out, int row) throws SQLException {
      for (int column = 0; column < storages.length; column++) {
        if (column > 0) {
          out.append('\t');
        }
        appendValue(out, row, column, storages[column].getItemBoxed(row));
      }
      out.append('\n');
    }

    private void appendValue(StringBuilder out, int row, int column, Object value)
        throws SQLException {
      switch (value) {
        case null -> appendNull(out);
        case Boolean b -> out.append(b ? 't' : 'f');
        case Float f -> appendFloat(out, column, f.doubleValue());
        case Double d -> appendFloat(out, column, d);
        case BigDecimal d -> out.append(d.toPlainString());
        case String s -> appendText(out, row, column, s);
        case ZonedDateTime t -> appendDateTime(out, column, t);
        case LocalTime t -> appendTime(out, column, t);
        case LocalDate d -> {
          appendDate(out, d);
          appendEra(out, d);
        }
        // The backslash of `\x` is itself escaped.
        case byte[] bytes -> out.append("\\\\x").append(HexFormat.of().formatHex(bytes));
        // As `PostGISValueSetter` sends it; no character of it needs an escape.
        case Geometry g -> out.append("SRID=").append(g.getCrs()).append(';').append(g.toWkt());
        // The integers.
        default -> out.append(value);
      }
    }

    private static void appendNull(StringBuilder out) {
      out.append("\\N");
    }

    private void appendFloat(StringBuilder out, int column, double value) {
      if ((Double.isNaN(value) && !supportsSeparateNaN)
          || (Double.isInfinite(value) && !supportsInfinity)) {
        appendNull(out);
      } else if (Double.isFinite(value) && isNumeric(column)) {
        out.append(new BigDecimal(value).round(FLOAT8_AS_NUMERIC).stripTrailingZeros());
      } else {
        // `NaN`, `Infinity` and `-Infinity` are spelled as PostgreSQL reads them.
        out.append(value);
      }
    }

    private boolean isNumeric(int column) {
      return sqlTypeHintIds[column] == Types.DECIMAL || sqlTypeHintIds[column] == Types.NUMERIC;
    }

    private void appendText(StringBuilder out, int row, int column, String text)
        throws SQLException {
      for (int i = 0; i < text.length(); i++) {
        char c = text.charAt(i);
        switch (c) {
          case '\\' -> out.append("\\\\");
          case '\t' -> out.append("\\t");
          case '\n' -> out.append("\\n");
          case '\r' -> out.append("\\r");
          case '\0' ->
              throw new SQLException(
                  "Row "
                      + (row + 1)
                      + ", column "
                      + quote(columnNames[column])
                      + ": the text contains the NUL character (U+0000), which PostgreSQL cannot"
                      + " store.",
                  "22021");
          default -> out.append(c);
        }
      }
    }

    private void appendDateTime(StringBuilder out, int column, ZonedDateTime dateTime) {
      var date = dateTime.toLocalDate();
      appendDate(out, date);
      out.append(' ');
      appendTime(out, column, dateTime.toLocalTime());
      if (dateTimeWithTimezone[column]) {
        int seconds = dateTime.getOffset().getTotalSeconds();
        out.append(seconds < 0 ? '-' : '+');
        seconds = Math.abs(seconds);
        appendPadded(out, seconds / 3600, 2);
        out.append(':');
        appendPadded(out, seconds / 60 % 60, 2);
        // The zones of before standard time are offset by seconds.
        if (seconds % 60 != 0) {
          out.append(':');
          appendPadded(out, seconds % 60, 2);
        }
      }
      appendEra(out, date);
    }

    private static void appendDate(StringBuilder out, LocalDate date) {
      int year = date.getYear();
      appendPadded(out, year > 0 ? year : 1 - year, 4);
      out.append('-');
      appendPadded(out, date.getMonthValue(), 2);
      out.append('-');
      appendPadded(out, date.getDayOfMonth(), 2);
    }

    /** Year 0 is 1 BC. The era is written after the whole of the value. */
    private static void appendEra(StringBuilder out, LocalDate date) {
      if (date.getYear() <= 0) {
        out.append(" BC");
      }
    }

    private void appendTime(StringBuilder out, int column, LocalTime time) {
      appendPadded(out, time.getHour(), 2);
      out.append(':');
      appendPadded(out, time.getMinute(), 2);
      out.append(':');
      appendPadded(out, time.getSecond(), 2);
      int nanos = time.getNano();
      if (nanos % 1000 != 0) {
        cutColumns.add(columnNames[column]);
      }
      if (nanos >= 1000) {
        out.append('.');
        appendPadded(out, nanos / 1000, 6);
      }
    }

    private static void appendPadded(StringBuilder out, int number, int width) {
      var digits = Integer.toString(number);
      for (int i = digits.length(); i < width; i++) {
        out.append('0');
      }
      out.append(digits);
    }
  }
}

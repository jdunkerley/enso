package org.enso.microsoft;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.RoundingMode;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.temporal.ChronoField;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * A column that bulk copy writes, and how each value is turned into what it is to be given for it.
 * What is not here, and any value that is not of a kind its column takes, is left to a plain
 * insert, where the server converts or refuses as it does for any statement.
 *
 * @param position of the column in the table, from 1
 * @param name of the column, as the table has it
 * @param type the SQL Server type, such as {@code nvarchar}
 * @param precision digits, or characters or bytes of a text or binary column
 * @param scale places after the point, or of a second
 * @param generated whether the server makes the values: identity, computed or rowversion
 */
record SQLServerColumn(
    int position, String name, String type, int precision, int scale, boolean generated) {
  private static final int LONGEST_SHORT_TEXT = 4000;
  private static final int LONGEST_SHORT_BINARY = 8000;
  private static final int UNBOUNDED = Integer.MAX_VALUE / 2;
  private static final BigInteger LEAST_LONG = BigInteger.valueOf(Long.MIN_VALUE);
  private static final BigInteger MOST_LONG = BigInteger.valueOf(Long.MAX_VALUE);

  // Each has one more at its lower end than at its upper one.
  private static final BigDecimal LEAST_MONEY = new BigDecimal("-922337203685477.5808");
  private static final BigDecimal MOST_MONEY = new BigDecimal("922337203685477.5807");
  private static final BigDecimal LEAST_SMALLMONEY = new BigDecimal("-214748.3648");
  private static final BigDecimal MOST_SMALLMONEY = new BigDecimal("214748.3647");

  private static final LocalDateTime FIRST_DATETIME = LocalDateTime.of(1753, 1, 1, 0, 0);
  private static final LocalDateTime FIRST_SMALLDATETIME = LocalDateTime.of(1900, 1, 1, 0, 0);
  private static final LocalDateTime LAST_SMALLDATETIME = LocalDateTime.of(2079, 6, 6, 23, 59);

  // Built once: a formatter for each value is a large part of the time of an upload.
  private static final DateTimeFormatter[] TIME = new DateTimeFormatter[8];
  private static final DateTimeFormatter[] DATE_TIME = new DateTimeFormatter[8];
  private static final DateTimeFormatter[] WITH_OFFSET = new DateTimeFormatter[8];

  static {
    for (int places = 0; places < 8; places++) {
      TIME[places] =
          fraction(new DateTimeFormatterBuilder().appendPattern("HH:mm:ss"), places).toFormatter();
      DATE_TIME[places] = dateTime(places).toFormatter();
      WITH_OFFSET[places] = dateTime(places).appendOffset("+HH:MM", "+00:00").toFormatter();
    }
  }

  private static DateTimeFormatterBuilder dateTime(int places) {
    return fraction(new DateTimeFormatterBuilder().appendPattern("uuuu-MM-dd'T'HH:mm:ss"), places);
  }

  private static DateTimeFormatterBuilder fraction(DateTimeFormatterBuilder text, int places) {
    return places == 0
        ? text
        : text.appendFraction(ChronoField.NANO_OF_SECOND, places, places, true);
  }

  /** The columns of {@code table}, in their order. */
  static List<SQLServerColumn> of(Connection connection, String table) throws SQLException {
    var sql = "SELECT TOP 0 * FROM " + quote(table);
    try (var statement = connection.createStatement();
        var empty = statement.executeQuery(sql)) {
      var metadata = empty.getMetaData();
      var columns = new ArrayList<SQLServerColumn>();
      for (int i = 1; i <= metadata.getColumnCount(); i++) {
        // An identity column is named with the word after its type.
        var type = metadata.getColumnTypeName(i).split(" ")[0].toLowerCase(Locale.ROOT);
        var generated =
            metadata.isAutoIncrement(i) || metadata.isReadOnly(i) || type.equals("timestamp");
        columns.add(
            new SQLServerColumn(
                i,
                metadata.getColumnName(i),
                type,
                metadata.getPrecision(i),
                metadata.getScale(i),
                generated));
      }
      return columns;
    }
  }

  static String quote(String identifier) {
    return '[' + identifier.replace("]", "]]") + ']';
  }

  /** Whether bulk copy writes a column of this type, with the server's own values left to it. */
  boolean isWritable() {
    return !generated && jdbcType() != null;
  }

  /** The type that bulk copy is told the values have. */
  Integer jdbcType() {
    return switch (type) {
      case "bit" -> Types.BIT;
      case "tinyint" -> Types.TINYINT;
      case "smallint" -> Types.SMALLINT;
      case "int" -> Types.INTEGER;
      case "bigint" -> Types.BIGINT;
      case "real" -> Types.REAL;
      case "float" -> Types.DOUBLE;
      case "decimal", "numeric", "money", "smallmoney" -> Types.DECIMAL;
      // As Unicode also where the column is not, so that the server converts to its code page.
      case "char", "varchar", "nchar", "nvarchar" -> isLong() ? Types.LONGNVARCHAR : Types.NVARCHAR;
      case "binary", "varbinary" -> Types.VARBINARY;
      case "date" -> Types.DATE;
      case "time" -> Types.TIME;
      case "datetime", "smalldatetime", "datetime2" -> Types.TIMESTAMP;
      case "datetimeoffset" -> microsoft.sql.Types.DATETIMEOFFSET;
      default -> null;
    };
  }

  private boolean isText() {
    return type.endsWith("char");
  }

  private boolean isLong() {
    return precision > (isText() ? LONGEST_SHORT_TEXT : LONGEST_SHORT_BINARY);
  }

  int declaredPrecision() {
    return switch (jdbcType()) {
      case Types.DATE, Types.TIME, Types.TIMESTAMP, microsoft.sql.Types.DATETIMEOFFSET -> 50;
      case Types.LONGNVARCHAR -> UNBOUNDED;
      default -> precision;
    };
  }

  /** Whether {@code value} is of a kind that this column takes as it is. */
  boolean takes(Object value) {
    return switch (type) {
      case "bit" -> value instanceof Boolean;
      case "tinyint", "smallint", "int", "bigint" -> isWhole(value);
      case "real", "float" -> value instanceof Double || value instanceof Float || isWhole(value);
      case "decimal", "numeric", "money", "smallmoney" ->
          value instanceof BigDecimal || value instanceof Double || isWhole(value);
      case "char", "varchar", "nchar", "nvarchar" -> value instanceof String;
      case "binary", "varbinary" -> value instanceof byte[];
      case "date" -> value instanceof LocalDate;
      case "time" -> value instanceof LocalTime;
      case "datetime", "smalldatetime", "datetime2", "datetimeoffset" ->
          value instanceof ZonedDateTime;
      default -> false;
    };
  }

  private static boolean isWhole(Object value) {
    return value instanceof Long
        || value instanceof Integer
        || value instanceof Short
        || value instanceof Byte
        || value instanceof BigInteger;
  }

  /**
   * The object that bulk copy is given for {@code value}, which this column {@link #takes}. A value
   * that does not fit is an error that names the column, the row and the value.
   */
  Object convert(Object value, long row) throws SQLException {
    if (value == null) {
      return null;
    }
    return switch (type) {
      case "bit" -> value;
      case "tinyint" -> (short) whole(value, 0, 255, row);
      case "smallint" -> (short) whole(value, Short.MIN_VALUE, Short.MAX_VALUE, row);
      case "int" -> (int) whole(value, Integer.MIN_VALUE, Integer.MAX_VALUE, row);
      case "bigint" -> whole(value, Long.MIN_VALUE, Long.MAX_VALUE, row);
      case "real" -> real(((Number) value).doubleValue(), value, row);
      // SQL Server has neither NaN nor infinity.
      case "float" -> finite(((Number) value).doubleValue());
      case "decimal", "numeric", "money", "smallmoney" -> decimal(value, row);
      case "char", "varchar", "nchar", "nvarchar" -> text((String) value, row);
      case "binary", "varbinary" -> binary((byte[]) value, row);
      case "date" -> year(((LocalDate) value).getYear(), value, row, value.toString());
      case "time" -> time((LocalTime) value);
      case "datetimeoffset" -> withOffset((ZonedDateTime) value, row);
      default -> local((ZonedDateTime) value, row);
    };
  }

  private SQLException doesNotFit(Object value, long row) {
    var shown = String.valueOf(value);
    if (shown.length() > 60) {
      shown = shown.substring(0, 60) + "…";
    }
    var length = isText() || type.endsWith("binary") ? "(" + precision + ")" : "";
    var digits =
        type.equals("decimal") || type.equals("numeric")
            ? "(" + precision + "," + scale + ")"
            : length;
    return new SQLException(
        "Column \""
            + name
            + "\", row "
            + row
            + ": "
            + shown
            + " does not fit "
            + type.toUpperCase(Locale.ROOT)
            + digits
            + ".",
        "22003");
  }

  private long whole(Object value, long least, long most, long row) throws SQLException {
    if (value instanceof BigInteger big
        && (big.compareTo(LEAST_LONG) < 0 || big.compareTo(MOST_LONG) > 0)) {
      throw doesNotFit(value, row);
    }
    long number = ((Number) value).longValue();
    if (number < least || number > most) {
      throw doesNotFit(value, row);
    }
    return number;
  }

  private static Double finite(double value) {
    return Double.isFinite(value) ? value : null;
  }

  private Float real(double number, Object value, long row) throws SQLException {
    if (!Double.isFinite(number)) {
      return null;
    }
    if (Math.abs(number) > Float.MAX_VALUE) {
      throw doesNotFit(value, row);
    }
    return (float) number;
  }

  private BigDecimal decimal(Object value, long row) throws SQLException {
    BigDecimal number;
    if (value instanceof BigDecimal decimal) {
      number = decimal;
    } else if (value instanceof BigInteger big) {
      number = new BigDecimal(big);
    } else if (value instanceof Double real) {
      if (!Double.isFinite(real)) {
        return null;
      }
      number = BigDecimal.valueOf(real);
    } else {
      number = BigDecimal.valueOf(((Number) value).longValue());
    }
    var rounded = number.setScale(scale, RoundingMode.HALF_UP);
    boolean tooLarge =
        switch (type) {
          case "money" -> outside(rounded, LEAST_MONEY, MOST_MONEY);
          case "smallmoney" -> outside(rounded, LEAST_SMALLMONEY, MOST_SMALLMONEY);
          default ->
              rounded.signum() != 0 && rounded.precision() - rounded.scale() > precision - scale;
        };
    if (tooLarge) {
      throw doesNotFit(value, row);
    }
    return rounded;
  }

  private static <T extends Comparable<? super T>> boolean outside(T value, T least, T most) {
    return value.compareTo(least) < 0 || value.compareTo(most) > 0;
  }

  /** As the server does, spaces that end a text are cut where they are all that does not fit. */
  private String text(String value, long row) throws SQLException {
    if (value.length() <= precision) {
      return value;
    }
    for (int i = precision; i < value.length(); i++) {
      if (value.charAt(i) != ' ') {
        throw doesNotFit(value, row);
      }
    }
    return value.substring(0, precision);
  }

  private byte[] binary(byte[] value, long row) throws SQLException {
    if (value.length > precision) {
      throw doesNotFit(value.length + " bytes", row);
    }
    return value;
  }

  private String year(int year, Object value, long row, String text) throws SQLException {
    if (year < 1 || year > 9999) {
      throw doesNotFit(value, row);
    }
    return text;
  }

  /** The places of a second that the column keeps; a plain insert rounds to them too. */
  private int places() {
    return switch (type) {
      case "datetime" -> 3;
      case "smalldatetime" -> 0;
      default -> Math.min(scale, 7);
    };
  }

  private static long unit(int places) {
    long unit = 1_000_000_000L;
    for (int i = 0; i < places; i++) {
      unit /= 10;
    }
    return unit;
  }

  private String time(LocalTime value) {
    long unit = unit(places());
    long nanos = (value.toNanoOfDay() + unit / 2) / unit * unit;
    // The last moment of a day is not rounded up into the next one.
    if (nanos >= 86_400_000_000_000L) {
      nanos = value.toNanoOfDay() / unit * unit;
    }
    return TIME[places()].format(LocalTime.ofNanoOfDay(nanos));
  }

  private String local(ZonedDateTime value, long row) throws SQLException {
    var given = value.toLocalDateTime();
    var rounded =
        switch (type) {
          case "datetime" -> toTick(given);
          // The server rounds to the minute itself, from the seconds as they are.
          case "smalldatetime" -> given.truncatedTo(ChronoUnit.SECONDS);
          default -> {
            long unit = unit(places());
            var later = given.plusNanos(unit / 2);
            yield later.withNano((int) (later.getNano() / unit * unit));
          }
        };
    checkRange(rounded, value, row);
    return DATE_TIME[places()].format(rounded);
  }

  /**
   * `DATETIME` counts in three hundredths of a second. The nearest is taken from the nanoseconds at
   * once, and written as the milliseconds the server reads as that count.
   */
  private static LocalDateTime toTick(LocalDateTime value) {
    long ticks = (value.getNano() * 300L + 500_000_000L) / 1_000_000_000L;
    long millis = (ticks * 10 + 1) / 3;
    return value.withNano(0).plusNanos(millis * 1_000_000);
  }

  private void checkRange(LocalDateTime rounded, Object value, long row) throws SQLException {
    boolean outside =
        switch (type) {
          case "datetime" -> rounded.isBefore(FIRST_DATETIME) || rounded.getYear() > 9999;
          case "smalldatetime" -> {
            var minute = rounded.plusSeconds(30).truncatedTo(ChronoUnit.MINUTES);
            yield outside(minute, FIRST_SMALLDATETIME, LAST_SMALLDATETIME);
          }
          default -> rounded.getYear() < 1 || rounded.getYear() > 9999;
        };
    if (outside) {
      throw doesNotFit(value, row);
    }
  }

  /**
   * The column keeps its offset in whole minutes. One with seconds, as places had before their time
   * zones, is written as the same moment at the offset without them.
   */
  static ZonedDateTime atWholeMinutes(ZonedDateTime value) {
    int seconds = value.getOffset().getTotalSeconds();
    return seconds % 60 == 0
        ? value
        : value.withZoneSameInstant(ZoneOffset.ofTotalSeconds(seconds / 60 * 60));
  }

  private String withOffset(ZonedDateTime value, long row) throws SQLException {
    long unit = unit(places());
    var later = atWholeMinutes(value).toOffsetDateTime().plusNanos(unit / 2);
    var rounded = later.withNano((int) (later.getNano() / unit * unit));
    return year(rounded.getYear(), value, row, WITH_OFFSET[places()].format(rounded));
  }
}

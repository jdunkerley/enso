package org.enso.sqlite;

import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import org.enso.base.polyglot.NumericConverter;

/**
 * {@code enso_mode}: the most common value, and the smallest of those that are equally common.
 *
 * <p>In memory ({@code org.enso.table.aggregations.Mode}) it is the one of them that was the first
 * to be so, which needs an order of the rows (see {@link GroupFunction}). PostgreSQL and DuckDB
 * give the smallest one too.
 */
final class ModeFunction extends GroupFunction {
  /** How many rows hold a value: as a whole number (2), and as another one (2.0, or a text). */
  private static final class Seen {
    private long wholes;
    private long others;

    private long count() {
      return wholes + others;
    }

    private void add(Object value, int rows) {
      if (value instanceof Long) {
        wholes += rows;
      } else {
        others += rows;
      }
    }
  }

  /** The keys are a String, a Long for every whole number, or a Double. */
  private Map<Object, Seen> rows;

  ModeFunction() {
    super("enso_mode");
  }

  @Override
  void reset() {
    rows = new HashMap<>();
  }

  @Override
  void add() throws SQLException {
    var value = value();
    rows.computeIfAbsent(key(value), _ -> new Seen()).add(value, 1);
  }

  @Override
  void remove() throws SQLException {
    var value = value();
    var key = key(value);
    var seen = rows.get(key);
    seen.add(value, -1);
    if (seen.count() == 0) {
      rows.remove(key);
    }
  }

  @Override
  Object compute() {
    Map.Entry<Object, Seen> mostCommon = null;
    for (var seen : rows.entrySet()) {
      long difference =
          mostCommon == null ? 1 : seen.getValue().count() - mostCommon.getValue().count();
      if (difference > 0 || (difference == 0 && compare(seen.getKey(), mostCommon.getKey()) < 0)) {
        mostCommon = seen;
      }
    }
    if (mostCommon == null) {
      return null;
    }
    var isFloat = mostCommon.getKey() instanceof Long && mostCommon.getValue().wholes == 0;
    return isFloat ? ((Long) mostCommon.getKey()).doubleValue() : mostCommon.getKey();
  }

  private static Object key(Object value) {
    var number = NumericConverter.canonical(value);
    return number == null ? value : number;
  }

  /** The order of SQLite: numbers, then texts. */
  private static int compare(Object a, Object b) {
    if (a instanceof Long x && b instanceof Long y) {
      return Long.compare(x, y);
    } else if (a instanceof Number x && b instanceof Number y) {
      return Double.compare(x.doubleValue(), y.doubleValue());
    } else if (a instanceof String x && b instanceof String y) {
      return compareTexts(x, y);
    } else {
      return a instanceof Number ? -1 : 1;
    }
  }
}

package org.enso.sqlite;

import java.util.ArrayDeque;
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
  /** For each value, the rows that hold it, such as 2 and 2.0, in their order. */
  private Map<Object, ArrayDeque<Object>> rows;

  ModeFunction() {
    super("enso_mode");
  }

  @Override
  void reset() {
    rows = new HashMap<>();
  }

  @Override
  void add(Object value) {
    rows.computeIfAbsent(key(value), _ -> new ArrayDeque<>()).add(value);
  }

  @Override
  void remove(Object value) {
    var key = key(value);
    var equal = rows.get(key);
    equal.remove();
    if (equal.isEmpty()) {
      rows.remove(key);
    }
  }

  @Override
  Object compute() {
    ArrayDeque<Object> mostCommon = null;
    for (var equal : rows.values()) {
      if (mostCommon == null
          || equal.size() > mostCommon.size()
          || (equal.size() == mostCommon.size() && compare(equal.peek(), mostCommon.peek()) < 0)) {
        mostCommon = equal;
      }
    }
    return mostCommon == null ? null : mostCommon.peek();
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

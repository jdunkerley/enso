package org.enso.sqlite;

import java.sql.SQLException;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import org.enso.base.polyglot.NumericConverter;
import org.sqlite.Function;
import org.sqlite.core.Codes;

/**
 * {@code enso_mode}: the most common value of a group, or of a window, as {@code
 * org.enso.table.aggregations.Mode} finds it. Of values that are equally common it is the one that
 * was the first to be so, in the order of the rows.
 */
final class ModeFunction extends Function.Window {
  /** The rows that hold equal values, such as 2 and 2.0. */
  private static final class Seen {
    /** In the order of the rows. */
    private final ArrayDeque<Object> values = new ArrayDeque<>();

    private long lastRow;
  }

  // Each group is computed by a clone of its own.
  private Map<Object, Seen> counts = new HashMap<>();
  private long row = 0;

  @Override
  public Object clone() throws CloneNotSupportedException {
    var clone = (ModeFunction) super.clone();
    clone.counts = new HashMap<>();
    clone.row = 0;
    return clone;
  }

  @Override
  protected void xStep() throws SQLException {
    row++;
    var value = value();
    if (value == null) {
      return;
    }
    var seen = counts.computeIfAbsent(key(value), _ -> new Seen());
    seen.values.add(value);
    seen.lastRow = row;
  }

  /** A row leaves the window, at its start. */
  @Override
  protected void xInverse() throws SQLException {
    var value = value();
    if (value == null) {
      return;
    }
    var key = key(value);
    var seen = counts.get(key);
    seen.values.remove();
    if (seen.values.isEmpty()) {
      counts.remove(key);
    }
  }

  @Override
  protected void xValue() throws SQLException {
    Seen mostCommon = null;
    for (var seen : counts.values()) {
      // Of two that are equally common, the one that was first has its last row before the other.
      if (mostCommon == null
          || seen.values.size() > mostCommon.values.size()
          || (seen.values.size() == mostCommon.values.size()
              && seen.lastRow < mostCommon.lastRow)) {
        mostCommon = seen;
      }
    }

    switch (mostCommon == null ? null : mostCommon.values.peek()) {
      case null -> result();
      case String text -> result(text);
      case Long number -> result(number.longValue());
      case Object number -> result((Double) number);
    }
  }

  @Override
  protected void xFinal() throws SQLException {
    xValue();
  }

  private static Object key(Object value) {
    var number = NumericConverter.canonical(value);
    return number == null ? value : number;
  }

  private Object value() throws SQLException {
    return switch (value_type(0)) {
      case Codes.SQLITE_NULL -> null;
      case Codes.SQLITE_INTEGER -> (Object) value_long(0);
      case Codes.SQLITE_FLOAT -> (Object) value_double(0);
      case Codes.SQLITE_TEXT -> value_text(0);
      default -> {
        error("enso_mode: It cannot be used with binary data.");
        yield null;
      }
    };
  }
}

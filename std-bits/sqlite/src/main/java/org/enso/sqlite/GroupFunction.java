package org.enso.sqlite;

import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.Arrays;
import org.sqlite.Function;
import org.sqlite.core.Codes;

/**
 * An aggregate: a function of the values of a group, or of a window. Missing values are skipped.
 *
 * <p>The rows of a group come in no order that could be relied on: it changes with the other
 * aggregates of the query, as {@code First} sorts the rows for itself. So the result must not
 * depend on it, as it does in memory where several values are equally good.
 */
abstract class GroupFunction extends Function.Window {
  private final String name;

  GroupFunction(String name) {
    this.name = name;
  }

  /** Forgets all values. Called on a clone that is to compute another group. */
  abstract void reset();

  /**
   * Adds the value of the next row, which {@link #value} or {@link #text} gives.
   *
   * @throws IllegalArgumentException if the value makes no sense: the query fails with the message
   */
  abstract void add() throws SQLException;

  /** Takes away the value that was added first, when its row leaves the window. */
  void remove() throws SQLException {
    throw new IllegalArgumentException("It needs a window that begins at the first row.");
  }

  /**
   * @return a String, Long or Double, or null for a missing value
   */
  abstract Object compute();

  @Override
  public final Object clone() throws CloneNotSupportedException {
    var clone = (GroupFunction) super.clone();
    clone.reset();
    return clone;
  }

  @Override
  protected final void xStep() throws SQLException {
    try {
      if (value_type(0) != Codes.SQLITE_NULL) {
        add();
      }
    } catch (IllegalArgumentException e) {
      fail(e);
    }
  }

  @Override
  protected final void xInverse() throws SQLException {
    try {
      if (value_type(0) != Codes.SQLITE_NULL) {
        remove();
      }
    } catch (IllegalArgumentException e) {
      fail(e);
    }
  }

  @Override
  protected final void xValue() throws SQLException {
    try {
      switch (compute()) {
        case null -> result();
        case String text -> result(text);
        case Long number -> result(number.longValue());
        case Object number -> result((Double) number);
      }
    } catch (IllegalArgumentException e) {
      fail(e);
    }
  }

  @Override
  protected final void xFinal() throws SQLException {
    xValue();
    // The driver keeps the clones of all groups until the query ends.
    reset();
  }

  /** The second argument, a number. */
  final double parameter() throws SQLException {
    return value_double(1);
  }

  /** Compares as SQLite does: by the bytes in UTF-8. */
  static int compareTexts(String a, String b) {
    return Arrays.compareUnsigned(
        a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
  }

  private void fail(IllegalArgumentException e) throws SQLException {
    error(name + ": " + e.getMessage());
  }

  /** The value of the row as a text, as SQLite's own functions read it. */
  final String text() throws SQLException {
    return value_text(0);
  }

  /** The value of the row as it is stored: a String, Long or Double. */
  final Object value() throws SQLException {
    return switch (value_type(0)) {
      case Codes.SQLITE_INTEGER -> (Object) value_long(0);
      case Codes.SQLITE_FLOAT -> (Object) value_double(0);
      case Codes.SQLITE_TEXT -> value_text(0);
      default -> throw new IllegalArgumentException("It cannot be used with binary data.");
    };
  }
}

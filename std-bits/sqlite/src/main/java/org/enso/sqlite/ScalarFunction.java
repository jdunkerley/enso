package org.enso.sqlite;

import java.sql.SQLException;
import org.sqlite.Function;
import org.sqlite.core.Codes;

/** A function of one row. */
final class ScalarFunction extends Function {
  /** What the function does, when none of its arguments is missing. */
  interface Body {
    /**
     * @return a String, Long, Double or Boolean, or null for a missing value
     * @throws IllegalArgumentException if the arguments make no sense: the query fails with the
     *     message
     */
    Object apply(ScalarFunction call) throws SQLException;
  }

  private final String name;
  private final Body body;

  ScalarFunction(String name, Body body) {
    this.name = name;
    this.body = body;
  }

  @Override
  protected void xFunc() throws SQLException {
    for (int i = 0; i < args(); i++) {
      if (value_type(i) == Codes.SQLITE_NULL) {
        result();
        return;
      }
    }

    try {
      switch (body.apply(this)) {
        case null -> result();
        case String text -> result(text);
        case Long number -> result(number.longValue());
        case Double number -> result(number.doubleValue());
        case Boolean bool -> result(bool ? 1 : 0);
        case Object other -> throw new IllegalStateException("No SQLite type for " + other);
      }
    } catch (IllegalArgumentException e) {
      // An exception would arrive with the text "java exception" only in front of its own, and
      // without the name of the function. `SQLite_Error_Mapper` knows this form.
      error(name + ": " + e.getMessage());
    }
  }

  /** The number of arguments. */
  int count() throws SQLException {
    return args();
  }

  /** The argument as a text; numbers are written as SQLite writes them. */
  String text(int argument) throws SQLException {
    requireNoBinary(argument);
    return value_text(argument);
  }

  /** The argument as it is stored: a String, Long or Double. */
  Object value(int argument) throws SQLException {
    return switch (value_type(argument)) {
      case Codes.SQLITE_INTEGER -> (Object) value_long(argument);
      case Codes.SQLITE_FLOAT -> (Object) value_double(argument);
      default -> text(argument);
    };
  }

  private void requireNoBinary(int argument) throws SQLException {
    if (value_type(argument) == Codes.SQLITE_BLOB) {
      throw new IllegalArgumentException("It cannot be used with binary data.");
    }
  }
}

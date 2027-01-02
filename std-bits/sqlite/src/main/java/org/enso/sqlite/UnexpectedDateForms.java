package org.enso.sqlite;

import java.util.List;
import org.enso.base.polyglot.EnsoMeta;
import org.enso.table.problems.Problem;
import org.graalvm.polyglot.Value;

/** Values of a column of dates or times that are not in the form the query takes them to be. */
public record UnexpectedDateForms(String column, long count, List<String> examples)
    implements Problem {
  @Override
  public Value asEnsoValue() {
    return EnsoMeta.makeInstance(
        "Standard.SQLite.Errors",
        "Unexpected_Date_Forms",
        "Warning",
        column,
        count,
        examples.toArray(new String[0]));
  }
}

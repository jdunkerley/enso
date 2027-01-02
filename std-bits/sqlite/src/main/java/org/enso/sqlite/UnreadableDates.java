package org.enso.sqlite;

import java.util.List;
import org.enso.base.polyglot.EnsoMeta;
import org.enso.table.problems.Problem;
import org.graalvm.polyglot.Value;

/** Values of a column of dates or times that are none, and so were read as missing. */
public record UnreadableDates(String column, long count, List<String> examples) implements Problem {
  @Override
  public Value asEnsoValue() {
    return EnsoMeta.makeInstance(
        "Standard.SQLite.Errors",
        "Unreadable_Date_Values",
        "Warning",
        column,
        count,
        examples.toArray(new String[0]));
  }
}

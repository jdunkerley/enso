package org.enso.table.aggregations;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.enso.base.polyglot.NumericConverter;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.StorageType;
import org.enso.table.data.table.Column;
import org.enso.table.data.table.problems.FloatingPointGrouping;
import org.enso.table.problems.ColumnAggregatedProblemAggregator;
import org.enso.table.problems.ProblemAggregator;
import org.graalvm.polyglot.Context;

/** Aggregate Column computing the most common value in a group (ignoring Nothing). */
public class Mode extends KnownTypeAggregator {
  private final ColumnStorage<?> storage;

  public Mode(String name, Column column) {
    super(name, StorageType.ofStorage(column.getStorage()));
    this.storage = column.getStorage();
  }

  @Override
  public Object aggregate(List<Integer> indexes, ProblemAggregator problemAggregator) {
    ColumnAggregatedProblemAggregator innerAggregator =
        new ColumnAggregatedProblemAggregator(problemAggregator);
    Context context = Context.getCurrent();
    Seen mostCommon = null;
    Map<Object, Seen> counts = new HashMap<>();
    for (int row : indexes) {
      Object value = storage.getItemBoxed(row);
      if (value != null) {
        Object number = NumericConverter.canonical(value);
        Object key = number == null ? value : number;
        if (NumericConverter.isFloatLike(value) && !(number instanceof Long)) {
          innerAggregator.reportColumnAggregatedProblem(
              new FloatingPointGrouping(this.getName(), row));
        }

        // Of equal numbers, such as 2.5 and 2.50, the first is given.
        var seen = counts.computeIfAbsent(key, _ -> new Seen(value));
        seen.count++;
        if (mostCommon == null || seen.count > mostCommon.count) {
          mostCommon = seen;
        }
      }

      context.safepoint();
    }
    return mostCommon == null ? null : mostCommon.first;
  }

  private static final class Seen {
    private final Object first;
    private int count = 0;

    private Seen(Object first) {
      this.first = first;
    }
  }
}

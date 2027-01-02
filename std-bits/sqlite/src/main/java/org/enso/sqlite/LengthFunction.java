package org.enso.sqlite;

import org.enso.base.Text_Utils;

/**
 * {@code enso_shortest} and {@code enso_longest}, as {@code
 * org.enso.table.aggregations.ShortestOrLongest}, but the smallest of texts that are equally long
 * (see {@link GroupFunction}).
 */
final class LengthFunction extends GroupFunction {
  private final boolean isLongest;
  private String found;
  private long length;

  LengthFunction(String name, boolean isLongest) {
    super(name);
    this.isLongest = isLongest;
  }

  @Override
  void reset() {
    found = null;
  }

  @Override
  void add(Object value) {
    var text = value.toString();
    long textLength = Text_Utils.grapheme_length(text);
    boolean isBetter =
        textLength == length
            ? found == null || compareTexts(text, found) < 0
            : found == null || isLongest == textLength > length;
    if (isBetter) {
      found = text;
      length = textLength;
    }
  }

  @Override
  Object compute() {
    return found;
  }
}

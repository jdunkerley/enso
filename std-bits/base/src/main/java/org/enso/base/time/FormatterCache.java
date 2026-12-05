package org.enso.base.time;

import org.enso.base.Cache;
import org.graalvm.polyglot.Value;

public class FormatterCache extends Cache<FormatterCacheKey, Value> {
  /**
   * Holds every pattern of the format widget at once.
   *
   * <p>{@code make_format_chooser} formats an example with 15 patterns (dates, date-times, times
   * and one French-locale pattern) every time a {@code format} or {@code parse} widget is asked
   * for. With the default five slots each of them evicted another, so every pattern was parsed
   * again on each query: the chooser took about 15 ms warm, 0.5 ms once they all fit. 32 slots
   * leave room for the user's own patterns besides them; a lookup is a linear scan, which stays
   * cheap at this size.
   */
  private static final int SIMPLE_FORMAT_LRU_SIZE = 32;

  protected FormatterCache(int lruSize) {
    super(lruSize);
  }

  public static FormatterCache SIMPLE_FORMAT = new FormatterCache(SIMPLE_FORMAT_LRU_SIZE);
  public static FormatterCache ISO_WEEK_DATE_FORMAT = new FormatterCache(DEFAULT_LRU_SIZE);
}

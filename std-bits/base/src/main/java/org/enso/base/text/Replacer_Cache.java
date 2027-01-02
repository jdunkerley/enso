package org.enso.base.text;

import java.util.function.Function;
import org.enso.base.Cache;
import org.graalvm.polyglot.Value;

/**
 * Keeps what the last replacement texts of regular expressions mean.
 *
 * <p>That depends on the pattern too: a name such as {@code $<year>} stands for the number that the
 * group has in it, and a group that it does not have is an error.
 */
public class Replacer_Cache extends Cache<Replacer_Cache.Key, Value> {
  public record Key(String replacement, String pattern) {}

  public static Replacer_Cache INSTANCE = new Replacer_Cache(DEFAULT_LRU_SIZE);

  protected Replacer_Cache(int lruSize) {
    super(lruSize);
  }

  public Value getOrSet(String replacement, String pattern, Function<Void, Value> producer) {
    return get_or_set(new Key(replacement, pattern), producer);
  }

  // Visible for testing.
  public Value lookup(String replacement, String pattern) {
    return get(new Key(replacement, pattern));
  }
}

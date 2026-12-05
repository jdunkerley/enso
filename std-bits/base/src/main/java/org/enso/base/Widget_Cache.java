package org.enso.base;

import org.graalvm.polyglot.Value;

/**
 * Widgets that depend only on a few flags, kept for the life of the engine process.
 *
 * <p>A widget query rebuilds its widget every time the IDE asks. Most widgets are cheap, but a
 * builder that formats examples or reflects on a type (Base's {@code make_format_chooser}) costs
 * milliseconds, and it is part of {@code format}, {@code parse} and {@code Table.set}'s widgets.
 * The key must name the builder and every argument it depends on; never a table or other user
 * value.
 */
public final class Widget_Cache extends Cache<String, Value> {
  /** Room for every combination of {@code make_format_chooser}'s five flags. */
  private static final int LRU_SIZE = 32;

  public static final Widget_Cache INSTANCE = new Widget_Cache(LRU_SIZE);

  private Widget_Cache(int lruSize) {
    super(lruSize);
  }
}

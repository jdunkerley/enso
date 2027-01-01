package org.enso.table.geometry;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.enso.table.data.column.builder.Builder;

/**
 * A growing list of geometries in a few large arrays. A million points take 29 MB here, and would
 * take 80 MB as objects.
 *
 * <p>An array that has something in it is never changed there or moved, so that geometries can
 * share it while the list grows.
 */
final class PackedWkb {
  private static final int FIRST_PAGE = 1 << 10;
  private static final int LARGEST_PAGE = 1 << 24;

  private final List<byte[]> pages = new ArrayList<>();

  /**
   * Where each value ends: its page in the upper half, and the offset there. It starts where the
   * one before it ends, or at the start of its page. Nothing has no bytes.
   */
  private long[] ends;

  private int size = 0;
  private byte[] page = null;
  private int used = 0;

  PackedWkb(int capacity) {
    ends = new long[capacity];
  }

  int size() {
    return size;
  }

  boolean isNothing(int index) {
    return ends[index] == (index == 0 ? 0 : ends[index - 1]);
  }

  /** The geometry at the index, or null. It shares its bytes with this list. */
  Geometry get(int index, int crs) {
    if (isNothing(index)) {
      return null;
    }
    long end = ends[index];
    int pageOfEnd = (int) (end >>> 32);
    long before = index == 0 ? 0 : ends[index - 1];
    int start = (int) (before >>> 32) == pageOfEnd ? (int) before : 0;
    return Geometry.ofNormalised(pages.get(pageOfEnd), start, (int) end - start, crs);
  }

  void addNothing(int count) {
    long last = size == 0 ? 0 : ends[size - 1];
    ensureCapacity((long) size + count);
    Arrays.fill(ends, size, size + count, last);
    size += count;
  }

  void add(Geometry geometry) {
    int at = reserve(geometry.length());
    geometry.copyTo(page, at);
  }

  /** Makes place for a value at the end of the current page, and gives where. */
  private int reserve(int length) {
    ensureCapacity((long) size + 1);
    if (page == null || length > page.length - used) {
      int next = page == null ? FIRST_PAGE : (int) Math.min(2L * page.length, LARGEST_PAGE);
      trimPage();
      page = new byte[Math.max(next, length)];
      pages.add(page);
      used = 0;
    }
    int at = used;
    used += length;
    ends[size++] = (long) (pages.size() - 1) << 32 | used;
    return at;
  }

  private void ensureCapacity(long needed) {
    if (needed > ends.length) {
      int atLeast = Builder.checkSize(needed);
      ends =
          Arrays.copyOf(
              ends, Math.max(atLeast, (int) Math.min(ends.length * 3L / 2, Builder.MAX_SIZE)));
    }
  }

  /** Gives back what is not used, when nothing more is added. */
  void trim() {
    trimPage();
    page = null;
    if (size < ends.length) {
      ends = Arrays.copyOf(ends, size);
    }
  }

  private void trimPage() {
    if (page != null && used < page.length) {
      pages.set(pages.size() - 1, Arrays.copyOf(page, used));
    }
  }
}

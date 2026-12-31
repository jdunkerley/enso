package org.enso.base.cache;

import org.graalvm.polyglot.Value;

/** Names an Enso list without holding it, so that two requests can tell whether they mean one. */
public final class ListVersion {
  private ListVersion() {}

  /**
   * The version of a list: its length and the identity of its object. Another list has another
   * version, but for a chance of one in two thousand million for lists of one length. Its length is
   * part of it, so that a Java list to which items were added is another list.
   *
   * <p>Enso takes the warnings off each argument of a call to Java, and for a list with a warning
   * on some item that makes a copy. The caller passes the list twice: when two objects arrive,
   * neither is the caller's, and the version is made from the items, which costs a look at each.
   */
  public static String of(Value list, Value sameList) {
    var length = list.getArraySize();
    return list.equals(sameList)
        ? Long.toHexString(length) + "-" + Integer.toHexString(list.hashCode())
        : Long.toHexString(length) + "-items-" + Long.toHexString(hashOfItems(list));
  }

  private static long hashOfItems(Value list) {
    var hash = 1L;
    var length = list.getArraySize();
    for (var i = 0L; i < length; i++) {
      hash = hash * 0x9E3779B97F4A7C15L + hashOf(list.getArrayElement(i));
    }
    return hash;
  }

  private static long hashOf(Value item) {
    // A list in the list was copied too if there is a warning in it.
    if (item.hasArrayElements()) return hashOfItems(item);
    // Values without an object of their own; a list that is a view makes its texts anew.
    if (item.fitsInLong()) return Long.hashCode(item.asLong());
    if (item.fitsInDouble()) return Double.hashCode(item.asDouble());
    if (item.isBoolean()) return Boolean.hashCode(item.asBoolean());
    if (item.isString()) return item.asString().hashCode();
    // The copies share the other objects.
    return item.hashCode();
  }
}

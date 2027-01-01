package org.enso.base.cache;

import org.graalvm.polyglot.Value;

/**
 * Names an Enso list, dictionary or object without holding it, so that two requests can tell
 * whether they mean one.
 */
public final class ListVersion {
  private ListVersion() {}

  /**
   * The version of a list: its length and the identity of its object. Another list has another
   * version, but for a chance of one in two thousand million for lists of one length. The same goes
   * for a dictionary and its size; any other object has only its identity.
   *
   * <p>Enso takes the warnings off each argument of a call to Java, and for a list with a warning
   * on some item that makes a copy. The caller passes the list twice: when two objects arrive,
   * neither is the caller's, and the version is made from the items, which costs a look at each: up
   * to a tenth of a second for a million numbers, and a few for a dictionary. So is that of a list
   * or dictionary of Java or Python, which can be changed in place.
   */
  public static String of(Value list, Value sameList) {
    var length = sizeOf(list);
    return list.equals(sameList) && !canChange(list)
        ? Long.toHexString(length) + "-" + Integer.toHexString(list.hashCode())
        : Long.toHexString(length) + "-items-" + Long.toHexString(hashOf(list, 0));
  }

  private static long sizeOf(Value value) {
    if (value.hasArrayElements()) return value.getArraySize();
    return value.hasHashEntries() ? value.getHashSize() : 0;
  }

  /** Whether it is a list or dictionary of another language: those of Enso never change. */
  private static boolean canChange(Value value) {
    if (!value.hasArrayElements() && !value.hasHashEntries()) return false;
    if (value.isHostObject() || value.isProxyObject()) return true;
    var type = value.getMetaObject();
    return type == null || !type.getMetaQualifiedName().startsWith("Standard.Base.");
  }

  private static long hashOfItems(Value list, int depth) {
    var length = list.getArraySize();
    var hash = length;
    for (var i = 0L; i < length; i++) {
      hash = mix(hash + hashOf(list.getArrayElement(i), depth));
    }
    return hash;
  }

  private static long hashOfEntries(Value dictionary, int depth) {
    var hash = dictionary.getHashSize();
    var entries = dictionary.getHashEntriesIterator();
    while (entries.hasIteratorNextElement()) {
      var entry = entries.getIteratorNextElement();
      hash = mix(hash + hashOf(entry.getArrayElement(0), depth));
      hash = mix(hash + hashOf(entry.getArrayElement(1), depth));
    }
    return hash;
  }

  private static long hashOf(Value item, int depth) {
    // A list in the list was copied too if there is a warning in it. One of another language can
    // have itself as an item.
    if (depth < MAX_DEPTH) {
      if (item.hasArrayElements()) return hashOfItems(item, depth + 1);
      if (item.hasHashEntries()) return hashOfEntries(item, depth + 1);
    }
    // Values without an object of their own; a list that is a view makes its texts and dates anew.
    if (item.fitsInLong()) return item.asLong();
    if (item.fitsInDouble()) return Double.doubleToLongBits(item.asDouble());
    if (item.isBoolean()) return item.asBoolean() ? TRUE : FALSE;
    if (item.isString()) return hashOfText(item.asString());
    if (item.isDate() || item.isTime()) {
      var hash = 0L;
      if (item.isDate()) hash += mix(item.asDate().toEpochDay() + DATE);
      if (item.isTime()) hash += mix(item.asTime().toNanoOfDay() + TIME);
      if (item.isTimeZone()) hash += hashOfText(item.asTimeZone().toString());
      // The hour that comes twice when the summer time ends.
      if (item.isInstant()) hash += mix(item.asInstant().getEpochSecond());
      return hash;
    }
    if (item.isDuration()) {
      return mix(item.asDuration().toSeconds() + mix(item.asDuration().toNanosPart() + DURATION));
    }
    // The copies share the other objects.
    return mix(item.hashCode() + OBJECT);
  }

  private static long hashOfText(String text) {
    var hash = (long) text.length();
    for (var i = 0; i < text.length(); i++) {
      hash = hash * MULTIPLIER + text.charAt(i);
    }
    return mix(hash);
  }

  /** Spreads each bit over all, a different result for each {@code x} (SplitMix64's last step). */
  private static long mix(long x) {
    x = (x ^ (x >>> 30)) * 0xBF58476D1CE4E5B9L;
    x = (x ^ (x >>> 27)) * 0x94D049BB133111EBL;
    return x ^ (x >>> 31);
  }

  /** How deep in a list its lists are looked into; deeper ones are known by their identity. */
  private static final int MAX_DEPTH = 5;

  private static final long MULTIPLIER = 0x9E3779B97F4A7C15L;

  // Apart from each other and from the numbers a list is likely to have.
  private static final long TRUE = mix(1) * MULTIPLIER;
  private static final long FALSE = mix(2) * MULTIPLIER;
  private static final long DATE = mix(3);
  private static final long TIME = mix(4);
  private static final long DURATION = mix(5);
  private static final long OBJECT = mix(6);
}

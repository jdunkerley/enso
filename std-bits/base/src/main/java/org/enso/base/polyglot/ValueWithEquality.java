package org.enso.base.polyglot;

/**
 * A Java value whose {@code equals} and {@code hashCode} are also its equality in Enso, so that
 * grouping, joining and comparing such values need not ask Enso.
 */
public interface ValueWithEquality {}

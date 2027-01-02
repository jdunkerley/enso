package org.enso.base.polyglot;

import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import org.enso.base.ObjectComparator;
import org.enso.base.text.TextFoldingStrategy;

public final class EnsoObjectWrapper implements Comparable<EnsoObjectWrapper> {
  /**
   * Folds the value to ensure consistency with Enso's equality.
   *
   * <p>Case-sensitivity of text folding is controlled by {@code textFoldingStrategy}.
   */
  public static Object foldObject(Object value, TextFoldingStrategy textFoldingStrategy) {
    if (value == null) {
      return null;
    }

    if (value instanceof String s) {
      return textFoldingStrategy.fold(s);
    }

    Object numeric = NumericConverter.canonical(value);
    if (numeric != null) {
      return numeric;
    }

    if (value instanceof Boolean) {
      return value;
    }

    if (value instanceof LocalDate
        || value instanceof LocalTime
        || value instanceof ZonedDateTime
        || value instanceof ValueWithEquality) {
      return value;
    }

    return new EnsoObjectWrapper(value);
  }

  private final Object value;
  private final int ensoHashCode;

  public EnsoObjectWrapper(Object value) {
    this.value = value;
    this.ensoHashCode = ObjectComparator.ensoHashCode(value);
  }

  public Object getValue() {
    return value;
  }

  @Override
  public int hashCode() {
    return ensoHashCode;
  }

  @Override
  public boolean equals(Object obj) {
    if (obj instanceof EnsoObjectWrapper that) {
      return ensoHashCode == that.ensoHashCode && ObjectComparator.areEqual(this.value, that.value);
    } else {
      return false;
    }
  }

  @Override
  public int compareTo(EnsoObjectWrapper o) {
    return ObjectComparator.ensoCompare(this.value, o.value);
  }
}

package org.enso.table.parsing;

import org.enso.base.parser.FormatDetectingNumberParser;
import org.enso.base.parser.NegativeSign;
import org.enso.base.parser.NumberWithSeparators;
import org.enso.table.data.column.builder.Builder;
import org.enso.table.data.column.storage.ColumnStorage;
import org.enso.table.data.column.storage.type.FloatType;
import org.enso.table.data.column.storage.type.IntegerType;
import org.enso.table.parsing.problems.CommonParseProblemAggregator;
import org.enso.table.parsing.problems.ParseProblemAggregator;
import org.enso.table.problems.ProblemAggregator;
import org.graalvm.polyglot.Context;

public class NumberParser extends IncrementalDatatypeParser {
  /**
   * Creates a new integer instance of this parser.
   *
   * @param integerTargetType the target type describing how large integer values can be accepted
   * @param trimValues whether to trim the input values
   * @param decimalPoint the decimal point set for the current format, or null if not specified;
   *     this parser does not use decimal point (since it is for integers) but it ensure that if a
   *     decimal point is chosen, the inferred thousand separator will not clash with that specific
   *     decimal point
   * @param thousandSeparator the thousand separator to use (if null then will be inferred)
   */
  public static NumberParser createIntegerParser(
      IntegerType integerTargetType,
      boolean allowSymbol,
      boolean allowLeadingZeroes,
      boolean trimValues,
      String decimalPoint,
      String thousandSeparator) {
    assert integerTargetType != null;
    return new NumberParser(
        integerTargetType,
        allowSymbol,
        allowLeadingZeroes,
        trimValues,
        false,
        decimalPoint,
        thousandSeparator);
  }

  /**
   * Creates a new decimal instance of this parser.
   *
   * @param allowSymbol whether to allow symbols in the input
   * @param allowLeadingZeroes whether to allow leading zeroes in the input
   * @param trimValues whether to trim the input values
   * @param allowExponentialNotation whether to allow exponential notation in the input
   * @param decimalPoint the decimal point set for the current format (if null then will be
   *     inferred)
   * @param thousandSeparator the thousand separator to use (if null then will be inferred)
   * @param readLargeWholeNumbers whether a whole number that 64 bits cannot hold is read as a
   *     decimal one
   */
  public static NumberParser createDecimalParser(
      boolean allowSymbol,
      boolean allowLeadingZeroes,
      boolean trimValues,
      boolean allowExponentialNotation,
      String decimalPoint,
      String thousandSeparator,
      boolean readLargeWholeNumbers) {
    return new NumberParser(
        null,
        allowSymbol,
        allowLeadingZeroes,
        trimValues,
        allowExponentialNotation,
        NumberWithSeparators.fromSeparators(thousandSeparator, decimalPoint),
        readLargeWholeNumbers);
  }

  private final IntegerType integerTargetType;
  private final boolean allowSymbol;
  private final boolean allowLeadingZeroes;
  private final boolean allowLeadingTrailingWhitespace;
  private final boolean allowExponentialNotation;
  private final boolean readLargeWholeNumbers;

  /** The separators as given: some may be unsettled. */
  private final NumberWithSeparators separators;

  private final FormatDetectingNumberParser parser;

  private NumberParser(
      IntegerType integerTargetType,
      boolean allowSymbol,
      boolean allowLeadingZeroes,
      boolean allowLeadingTrailingWhitespace,
      boolean allowExponentialNotation,
      String decimalPoint,
      String thousandSeparator) {
    this(
        integerTargetType,
        allowSymbol,
        allowLeadingZeroes,
        allowLeadingTrailingWhitespace,
        allowExponentialNotation,
        NumberWithSeparators.fromSeparators(thousandSeparator, decimalPoint),
        false);
  }

  private NumberParser(
      IntegerType integerTargetType,
      boolean allowSymbol,
      boolean allowLeadingZeroes,
      boolean allowLeadingTrailingWhitespace,
      boolean allowExponentialNotation,
      NumberWithSeparators separators,
      boolean readLargeWholeNumbers) {
    this.readLargeWholeNumbers = readLargeWholeNumbers;
    this.integerTargetType = integerTargetType;
    this.allowSymbol = allowSymbol;
    this.allowLeadingZeroes = allowLeadingZeroes;
    this.allowLeadingTrailingWhitespace = allowLeadingTrailingWhitespace;
    this.allowExponentialNotation = allowExponentialNotation;
    this.separators = separators;
    this.parser = newParser(separators);
  }

  private FormatDetectingNumberParser newParser(NumberWithSeparators format) {
    return newParser(format, NegativeSign.UNKNOWN);
  }

  private FormatDetectingNumberParser newParser(
      NumberWithSeparators format, NegativeSign negativeSign) {
    return new FormatDetectingNumberParser(
        allowSymbol,
        allowLeadingZeroes,
        allowLeadingTrailingWhitespace,
        allowExponentialNotation,
        negativeSign,
        format);
  }

  private boolean isInteger() {
    return integerTargetType != null;
  }

  @Override
  protected Builder makeBuilderWithCapacity(long capacity, ProblemAggregator problemAggregator) {
    return isInteger()
        ? Builder.getForLong(integerTargetType, capacity, problemAggregator)
        : Builder.getForDouble(FloatType.FLOAT_64, capacity, problemAggregator);
  }

  /**
   * A parser with one meaning for each separator, chosen from the whole column: the one that reads
   * the most cells, the English one where several read as many.
   */
  @Override
  NumberParser forColumn(ColumnStorage<String> column, boolean mustFitAll) {
    var meanings = separators.meanings();
    var chosen = meanings.get(0);
    // Without a separator in the column, every meaning reads it alike.
    if (meanings.size() > 1 && anyHasSeparator(column)) {
      var context = Context.getCurrent();
      long fewestFailures = Long.MAX_VALUE;
      for (var meaning : meanings) {
        var candidate = newParser(meaning);
        long failures = 0;
        for (long i = 0; i < column.getSize() && failures < fewestFailures; i++) {
          var text = column.getItemBoxed(i);
          // In order, as the column is read: the first sign settles how negatives are written. A
          // cell with neither a separator nor a sign says nothing of either, in any meaning.
          if (text != null && (hasSeparator(text) || hasSign(text)) && !reads(candidate, text)) {
            failures++;
            if (mustFitAll) {
              break;
            }
          }
          context.safepoint();
        }
        if (failures < fewestFailures) {
          chosen = meaning;
          fewestFailures = failures;
        }
        if (fewestFailures == 0) {
          break;
        }
      }
    }
    return new NumberParser(
        integerTargetType,
        allowSymbol,
        allowLeadingZeroes,
        allowLeadingTrailingWhitespace,
        allowExponentialNotation,
        chosen,
        readLargeWholeNumbers);
  }

  private static boolean anyHasSeparator(ColumnStorage<String> column) {
    var context = Context.getCurrent();
    for (long i = 0; i < column.getSize(); i++) {
      var text = column.getItemBoxed(i);
      if (text != null && hasSeparator(text)) {
        return true;
      }
      context.safepoint();
    }
    return false;
  }

  /** Whether the text has a character that says how negative numbers are written. */
  private static boolean hasSign(String text) {
    for (int i = 0; i < text.length(); i++) {
      switch (text.charAt(i)) {
        case '-', '\u2212', '+', '(' -> {
          return true;
        }
        default -> {}
      }
    }
    return false;
  }

  private static boolean hasSeparator(String text) {
    for (int i = 0; i < text.length(); i++) {
      switch (text.charAt(i)) {
        case '.', ',', ' ', '\'', '_' -> {
          return true;
        }
        default -> {}
      }
    }
    return false;
  }

  private boolean reads(FormatDetectingNumberParser candidate, String text) {
    return isValue(candidate.parse(text, isInteger()));
  }

  /** Whether what the text was parsed to is a value of the column. */
  private boolean isValue(FormatDetectingNumberParser.NumberParseResult result) {
    return switch (result) {
      case FormatDetectingNumberParser.NumberParseFailure _ -> false;
      // A whole number beyond 64 bits is a Float only where asked for, and where one can hold it.
      case FormatDetectingNumberParser.NumberParseLargeWhole large ->
          readLargeWholeNumbers && Double.isFinite(large.number().doubleValue());
      default -> true;
    };
  }

  @Override
  public ColumnStorage<?> parseColumn(
      ColumnStorage<String> sourceStorage, CommonParseProblemAggregator problemAggregator) {
    long size = sourceStorage.getSize();
    Builder builder = makeBuilderWithCapacity(size, problemAggregator.createSimpleChild());
    var columnParser = forColumn(sourceStorage, false);
    var otherMeanings =
        separators.meanings().stream()
            .filter(meaning -> meaning != columnParser.separators)
            .toList();
    boolean otherSeparatorsUsed = false;

    var context = Context.getCurrent();
    for (long i = 0; i < size; i++) {
      var text = sourceStorage.getItemBoxed(i);
      var result = text == null ? null : columnParser.parseSingleValue(text, problemAggregator);
      if (result == null) {
        builder.appendNulls(1);
        if (text != null && !otherSeparatorsUsed) {
          // With the column's way of writing negatives, so that only the separators differ.
          var sign = columnParser.parser.negativeSign();
          otherSeparatorsUsed =
              otherMeanings.stream().anyMatch(meaning -> reads(newParser(meaning, sign), text));
        }
      } else {
        builder.append(result);
      }

      context.safepoint();
    }

    if (otherSeparatorsUsed) {
      problemAggregator.reportSeparators(columnParser.describeSeparators());
    }
    return builder.seal();
  }

  private String describeSeparators() {
    var thousands =
        switch (separators.getThousands()) {
          case '\0' -> "no thousands separator";
          case ' ' -> "a space as the thousands separator";
          default -> "`" + separators.getThousands() + "` as the thousands separator";
        };
    return isInteger()
        ? thousands
        : "`" + separators.getDecimal() + "` as the decimal point and " + thousands;
  }

  @Override
  public Object parseSingleValue(String text, ParseProblemAggregator problemAggregator) {
    var result = parser.parse(text, isInteger());

    // TODO: Capture the message into the problem aggregator.
    if (!isValue(result)) {
      problemAggregator.reportInvalidFormat(text);
      return null;
    }

    return switch (result) {
      case FormatDetectingNumberParser.NumberParseDouble doubleResult -> doubleResult.number();
      case FormatDetectingNumberParser.NumberParseLong longResult -> longResult.number();
      // Only a decimal parser meets one; the column builder says what of it is lost.
      case FormatDetectingNumberParser.NumberParseLargeWhole large -> large.number();
      default -> throw new IllegalStateException("Unexpected result type: " + result.getClass());
    };
  }
}

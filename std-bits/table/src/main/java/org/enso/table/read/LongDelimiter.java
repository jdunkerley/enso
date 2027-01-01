package org.enso.table.read;

import java.io.IOException;
import java.io.Reader;

/**
 * A delimiter of more than one character.
 *
 * <p>The parser library has a setting for a longer delimiter, but its path through it loses the
 * match of a delimiter that overlaps itself and reorders the characters of some quoted values. So
 * each delimiter in the input is instead replaced by one character, which the parser splits on as
 * it does on any other, and is put back into the cells that kept it, such as quoted ones. That is
 * safe because a delimiter may contain neither the quote nor a line end: one never starts inside a
 * quoted value or a line and ends outside of it.
 */
public record LongDelimiter(String delimiter) {
  /** Stands for the delimiter while parsing; a noncharacter, which text does not contain. */
  public static final char PLACEHOLDER = (char) 0xFDD0;

  /**
   * Checks that the delimiter can be told from the rest of a file.
   *
   * @param quote the quote character, or {@code null} without quoting
   * @param quoteEscape the quote escape character, or {@code null}
   * @param comment the comment character, or {@code null}
   */
  public LongDelimiter validated(String quote, String quoteEscape, String comment) {
    if (delimiter.indexOf('\n') >= 0 || delimiter.indexOf('\r') >= 0) {
      throw new IllegalArgumentException("A delimiter cannot contain a line end.");
    }
    refuse(quote, "quote");
    refuse(quoteEscape, "quote escape");
    refuse(comment, "comment");
    if (delimiter.indexOf(PLACEHOLDER) >= 0) {
      throw new IllegalArgumentException("A delimiter cannot contain the character U+FDD0.");
    }
    return this;
  }

  private void refuse(String character, String name) {
    if (character != null && !character.isEmpty() && delimiter.contains(character)) {
      throw new IllegalArgumentException(
          "A delimiter longer than one character cannot contain the "
              + name
              + " character `"
              + character
              + "`.");
    }
  }

  /** Whether the delimiter, written after this value, would be found before the value's end. */
  public boolean isFoundIn(String value) {
    if (value.contains(delimiter)) {
      return true;
    }
    // A value that ends with the start of the delimiter can complete it early.
    int length = delimiter.length();
    for (int kept = 1; kept < length && kept <= value.length(); kept++) {
      if (value.regionMatches(value.length() - kept, delimiter, 0, kept)
          && delimiter.regionMatches(kept, delimiter, 0, length - kept)) {
        return true;
      }
    }
    return false;
  }

  /** Puts the delimiter back where the parser kept a placeholder for it. */
  public String restore(String cell) {
    if (cell == null || cell.indexOf(PLACEHOLDER) < 0) {
      return cell;
    }
    return cell.replace(String.valueOf(PLACEHOLDER), delimiter);
  }

  /** Reads {@code input} with each delimiter, from the left, replaced by the placeholder. */
  public Reader replacingIn(Reader input) {
    return new Replacing(input, delimiter);
  }

  private static final class Replacing extends Reader {
    private final Reader input;
    private final String delimiter;
    private final char[] buffer;
    private int start = 0;
    private int end = 0;
    private boolean atEnd = false;

    Replacing(Reader input, String delimiter) {
      this.input = input;
      this.delimiter = delimiter;
      this.buffer = new char[Math.max(65536, 2 * delimiter.length())];
    }

    @Override
    public int read(char[] output, int offset, int length) throws IOException {
      int written = 0;
      while (written < length) {
        // A match can only be ruled out with the whole length of the delimiter at hand.
        if (!atEnd && end - start < delimiter.length()) {
          fill();
          continue;
        }
        if (start == end) {
          break;
        }
        if (matchesAtStart()) {
          output[offset + written] = PLACEHOLDER;
          start += delimiter.length();
        } else {
          char next = buffer[start++];
          if (next == PLACEHOLDER) {
            throw new IOException(
                "The text contains the character U+FDD0, which cannot be read with a delimiter"
                    + " longer than one character.");
          }
          output[offset + written] = next;
        }
        written++;
      }
      return written == 0 && length > 0 ? -1 : written;
    }

    private boolean matchesAtStart() {
      if (end - start < delimiter.length() || buffer[start] != delimiter.charAt(0)) {
        return false;
      }
      for (int i = 1; i < delimiter.length(); i++) {
        if (buffer[start + i] != delimiter.charAt(i)) {
          return false;
        }
      }
      return true;
    }

    private void fill() throws IOException {
      System.arraycopy(buffer, start, buffer, 0, end - start);
      end -= start;
      start = 0;
      int read = input.read(buffer, end, buffer.length - end);
      if (read < 0) {
        atEnd = true;
      } else {
        end += read;
      }
    }

    @Override
    public void close() throws IOException {
      input.close();
    }
  }
}

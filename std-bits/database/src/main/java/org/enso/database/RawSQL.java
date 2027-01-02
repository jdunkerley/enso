package org.enso.database;

import java.util.ArrayList;
import java.util.regex.Pattern;

/** The SQL of a user. */
public final class RawSQL {
  // Gaps and `;` are named; the rest is what may hold a `;` without ending a statement.
  private static final Pattern TOKEN =
      Pattern.compile(
          "(?<gap>\\s++|--[^\\n\\r]*+|/\\*[^*]*+\\*++(?:[^/*][^*]*+\\*++)*+/)"
              + "|(?<end>;)"
              + "|'[^']*+(?:''[^']*+)*+'"
              + "|[Ee]'[^'\\\\]*+(?:(?:\\\\.|'')[^'\\\\]*+)*+'"
              + "|\"[^\"]*+\""
              + "|`[^`]*+`"
              + "|\\[[^\\]\\['\"]*+\\]"
              + "|(?<tag>\\$(?:[A-Za-z_]\\w*+)?+\\$).*?\\k<tag>"
              + "|\\w[\\w$]*+"
              + "|.",
          Pattern.DOTALL);

  private RawSQL() {}

  /**
   * Makes a statement fit into a subquery: the `;` that end it are cut, and a comment at its end is
   * closed by a new line.
   */
  public static String asSubquery(String sql) {
    var result = new StringBuilder(sql);
    if (sql.indexOf(';') >= 0) {
      var ends = new ArrayList<Integer>();
      var tokens = TOKEN.matcher(sql);
      while (tokens.find()) {
        if (tokens.group("end") != null) {
          ends.add(tokens.start());
        } else if (tokens.group("gap") == null) {
          ends.clear();
        }
      }
      for (var i = ends.size() - 1; i >= 0; i--) {
        result.deleteCharAt(ends.get(i));
      }
    }
    // A new line too many does no harm, so there is no need to know whether this is a comment.
    var lastLine = result.substring(result.lastIndexOf("\n") + 1);
    if (lastLine.contains("--") || lastLine.contains("//")) {
      result.append('\n');
    }
    return result.toString();
  }
}

package org.enso.duckdb;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.regex.Pattern;

/** DuckDB's spatial extension on one connection. */
public final class SpatialExtension {
  /* Note [The Spatial Extension Is Loaded When Needed]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The extension is not part of the driver: DuckDB downloads it once per user and version, so a
   * connection that installed it at once did not open without a network, even to read a Parquet
   * file. It is loaded before the first statement whose text uses something of it (`isNeededBy`).
   *
   * - Not after the error that DuckDB gives without it: in a transaction, that error ends the
   *   transaction, and a text of several statements would run the first ones twice.
   * - A database file can need it by what is in it. A table with an RTree index cannot be changed
   *   without it: the first change fails, and after that a `DELETE` never ends (1.5.5). So such a
   *   file is opened with it, or for reading only. A view or a macro that uses it can be made
   *   later than we look, or in an attached database, so there we only try to have it. The same
   *   for a column of boxes (`BOX_2D`): it can be read without the extension, but no function
   *   takes it, and a statement that names the column does not show its type.
   * - `geometry_always_xy` comes from the extension, so it is set when that is loaded. Without it,
   *   the functions that give metres take the first coordinate of a point for its latitude, while
   *   everything else, here and in map files, has the longitude first. London to Washington was
   *   8,574 km, and is 5,913 km.
   */

  /** What only has words in it, and no SQL: comments, texts and quoted names. */
  private static final Pattern NOT_CODE =
      Pattern.compile("--[^\n]*|/\\*.*?\\*/|'[^']*'|\"[^\"]*\"", Pattern.DOTALL);

  /** Without the functions that read and write a geometry, which DuckDB itself has since 1.5. */
  private static final Pattern SPATIAL =
      Pattern.compile(
          "\\bst_(?!(?:astext|aswkt|aswkb|asbinary|geomfromwkb|crs)\\b)\\w+\\s*\\(|\\b(?:spatial|gdal|rtree)\\b"
              + "|\\b(?:point|linestring|polygon|box)_[234]df?\\b|\\bgeometry\\s*\\(",
          Pattern.CASE_INSENSITIVE);

  private static final Pattern ATTACH = Pattern.compile("\\battach\\b", Pattern.CASE_INSENSITIVE);

  private static final String INDEXES = "SELECT sql FROM duckdb_indexes()";
  private static final String VIEWS_MACROS_AND_TYPES =
      "SELECT sql FROM duckdb_views() WHERE NOT internal UNION ALL SELECT macro_definition FROM"
          + " duckdb_functions() WHERE NOT internal AND macro_definition IS NOT NULL UNION ALL"
          + " SELECT DISTINCT data_type FROM duckdb_columns() WHERE NOT internal AND data_type NOT"
          + " LIKE 'GEOMETRY%'";

  private boolean isLoaded = false;

  /** Whether a statement uses something that is only in the extension. */
  private static boolean isNeededBy(String sql) {
    return SPATIAL.matcher(codeOf(sql)).find();
  }

  /** The SQL without its comments and with every text and quoted name empty. */
  private static String codeOf(String sql) {
    return NOT_CODE.matcher(sql).replaceAll(" ");
  }

  /** To be called before each statement. See Note [The Spatial Extension Is Loaded When Needed]. */
  public void beforeStatement(Connection connection, String sql) throws SQLException {
    if (isLoaded) {
      return;
    }
    if (isNeededBy(sql)) {
      load(connection, "This needs DuckDB's spatial extension", "");
    } else if (ATTACH.matcher(codeOf(sql)).find()) {
      tryToLoad(connection);
    }
  }

  /** To be called when a database file was opened. */
  public void afterOpening(Connection connection) throws SQLException {
    if (isNeededByAny(connection, INDEXES)) {
      if (connection.getMetaData().isReadOnly()) {
        tryToLoad(connection);
      } else {
        load(
            connection,
            "This file has a spatial index, and changing it needs DuckDB's spatial extension",
            " Or open the file with `read_only=True`.");
      }
    } else if (isNeededByAny(connection, VIEWS_MACROS_AND_TYPES)) {
      tryToLoad(connection);
    }
  }

  private static boolean isNeededByAny(Connection connection, String query) throws SQLException {
    try (var statement = connection.createStatement();
        var definitions = statement.executeQuery(query)) {
      while (definitions.next()) {
        var sql = definitions.getString(1);
        if (sql != null && isNeededBy(sql)) {
          return true;
        }
      }
      return false;
    }
  }

  private void tryToLoad(Connection connection) {
    try {
      load(connection, "", "");
    } catch (SQLException e) {
      // What needs it will say so.
    }
  }

  private void load(Connection connection, String reason, String otherwise) throws SQLException {
    try {
      if (!isInstalled(connection)) {
        execute(connection, "INSTALL spatial");
      }
      execute(connection, "LOAD spatial");
    } catch (SQLException e) {
      var message =
          reason
              + ", which could not be loaded. DuckDB downloads it once: connect to the internet and"
              + " try again."
              + otherwise
              + " ("
              + e.getMessage().lines().findFirst().orElse("");
      // `SQL_Error` takes the middle out of a message of 300 characters.
      throw new SQLException(message.substring(0, Math.min(message.length(), 290)) + ")", e);
    }
    execute(connection, "SET geometry_always_xy = true");
    isLoaded = true;
  }

  private static boolean isInstalled(Connection connection) throws SQLException {
    try (var statement = connection.createStatement();
        var result =
            statement.executeQuery(
                "SELECT installed FROM duckdb_extensions() WHERE extension_name = 'spatial'")) {
      return result.next() && result.getBoolean(1);
    }
  }

  /** A statement of its own each: the driver closes one that failed. */
  private static void execute(Connection connection, String sql) throws SQLException {
    try (Statement statement = connection.createStatement()) {
      statement.execute(sql);
    }
  }
}

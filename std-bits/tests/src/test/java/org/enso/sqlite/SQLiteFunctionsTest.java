package org.enso.sqlite;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.lang.ref.WeakReference;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;
import org.sqlite.Function;

/** What the functions give is compared with the in-memory table in {@code test/SQLite_Tests}. */
public class SQLiteFunctionsTest {
  private static Connection connect() throws SQLException {
    var connection = DriverManager.getConnection("jdbc:sqlite::memory:");
    SQLiteFunctions.register(connection);
    return connection;
  }

  private static List<Object> column(Connection connection, String sql) throws SQLException {
    try (var statement = connection.createStatement();
        var rows = statement.executeQuery(sql)) {
      var values = new ArrayList<>();
      while (rows.next()) {
        values.add(rows.getObject(1));
      }
      return values;
    }
  }

  @Test
  public void aClosedConnectionIsFreedWithItsFunctions() throws Exception {
    var connections = new ArrayList<WeakReference<Connection>>();
    for (int i = 0; i < 20; i++) {
      var connection = connect();
      assertEquals(List.of("É"), column(connection, "SELECT enso_upper('é')"));
      assertEquals(List.of(1), column(connection, "SELECT enso_mode(1)"));
      connection.close();
      connections.add(new WeakReference<>(connection));
    }

    for (int i = 0; i < 50 && connections.stream().anyMatch(c -> c.get() != null); i++) {
      System.gc();
      Thread.sleep(50);
    }
    // The last one may still be on the stack.
    assertTrue(connections.stream().filter(c -> c.get() != null).count() <= 1);
  }

  /** Each has its own compiled pattern, which the other must not change. */
  @Test
  public void twoCallsInOneQueryDoNotShareTheirPattern() throws SQLException {
    try (var connection = connect()) {
      var sql =
          """
          WITH t(v, p) AS (VALUES ('a', 'a'), ('b', 'a'), ('b', 'b'))
          SELECT enso_regex_match(v, p) || enso_regex_match(v, 'b') FROM t\
          """;
      assertEquals(List.of("10", "01", "11"), column(connection, sql));
    }
  }

  @Test
  public void groupsComputedAtOnceDoNotMix() throws SQLException {
    try (var connection = connect()) {
      var sql =
          """
          WITH t(a, b) AS (VALUES (1, 'x'), (1, 'y'), (2, 'y'), (2.0, NULL))
          SELECT enso_mode(a) || enso_mode(b) || enso_mode(a) FILTER (WHERE b = 'x') FROM t\
          """;
      assertEquals(List.of("1y1"), column(connection, sql));
      var empty = column(connection, "SELECT enso_mode(a) FROM (SELECT 1 AS a) WHERE 0");
      assertEquals(1, empty.size());
      assertNull(empty.get(0));
    }
  }

  @Test
  public void equalNumbersAreCountedTogetherAlsoInASlidingWindow() throws SQLException {
    try (var connection = connect()) {
      var sql =
          """
          WITH t(k, v) AS (VALUES (1, 2), (2, 2.0), (3, 2.0), (4, 2.5), (5, 2.5))
          SELECT enso_mode(v) OVER (ORDER BY k ROWS 1 PRECEDING) FROM t\
          """;
      // A whole number, if one of the equal ones is one.
      assertEquals(List.<Object>of(2, 2, 2.0, 2.0, 2.5), column(connection, sql));
    }
  }

  /** The driver keeps what computes a group until the query ends: it must not keep the values. */
  @Test
  public void aGroupThatIsDoneForgetsItsValues() throws SQLException {
    var resets = new AtomicInteger();
    try (var connection = connect()) {
      var function =
          new GroupFunction("counting") {
            @Override
            void reset() {
              resets.incrementAndGet();
            }

            @Override
            void add() {}

            @Override
            Object compute() {
              return null;
            }
          };
      Function.create(connection, "counting", function, 1, 0);
      column(
          connection, "WITH t(v) AS (VALUES (1), (2), (3)) SELECT counting(v) FROM t GROUP BY v");
      // At the start and at the end of each of the three.
      assertEquals(6, resets.get());
    }
  }

  @Test
  public void sqliteKeepsTheFunctionsOutOfTheFileButNotRegexp() throws SQLException {
    try (var connection = connect();
        var statement = connection.createStatement()) {
      statement.executeUpdate("CREATE TABLE t(a TEXT CHECK (a REGEXP '^a'))");
      var index = "CREATE INDEX i ON t(enso_upper(a))";
      var error = assertThrows(SQLException.class, () -> statement.executeUpdate(index));
      assertTrue(error.getMessage(), error.getMessage().contains("unsafe use of enso_upper()"));
      assertEquals(1, statement.executeUpdate("INSERT INTO t VALUES ('abc')"));
      assertThrows(
          SQLException.class, () -> statement.executeUpdate("INSERT INTO t VALUES ('bc')"));
    }
  }
}

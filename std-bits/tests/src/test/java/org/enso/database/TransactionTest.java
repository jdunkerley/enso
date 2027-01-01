package org.enso.database;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** See Note [A Transaction Ends In Java] in {@link Transaction}. */
public class TransactionTest {
  private Connection sqlite;

  /** The calls that begin or end a transaction, in order. */
  private final List<String> calls = new ArrayList<>();

  @Before
  public void setUp() throws SQLException {
    sqlite = DriverManager.getConnection("jdbc:sqlite::memory:");
    execute(sqlite, "CREATE TABLE t(x INTEGER)");
    execute(sqlite, "INSERT INTO t VALUES (1), (2)");
  }

  @After
  public void tearDown() throws SQLException {
    sqlite.close();
  }

  @Test
  public void commits() throws SQLException {
    Transaction.run(
        failing(null),
        transaction -> {
          replaceRows();
          commit(transaction);
          return null;
        });
    assertEquals(List.of("setAutoCommit false", "commit", "setAutoCommit true"), calls);
    assertEquals(1, countRows());
  }

  @Test
  public void rollsBackWhenTheActionReturnsWithoutACommit() throws SQLException {
    Transaction.run(
        failing(null),
        transaction -> {
          replaceRows();
          return null;
        });
    assertEquals(List.of("setAutoCommit false", "rollback", "setAutoCommit true"), calls);
    assertEquals(2, countRows());
  }

  @Test
  public void rollsBackWhenTheActionThrows() throws SQLException {
    var error = new Error("not even an exception");
    var thrown =
        assertThrows(
            Error.class,
            () ->
                Transaction.run(
                    failing(null),
                    transaction -> {
                      replaceRows();
                      throw error;
                    }));
    assertSame(error, thrown);
    assertEquals(List.of("setAutoCommit false", "rollback", "setAutoCommit true"), calls);
    assertEquals(2, countRows());
  }

  @Test
  public void rollsBackWhenTheCommitFails() throws SQLException {
    assertThrows(
        IllegalStateException.class,
        () ->
            Transaction.run(
                failing("commit"),
                transaction -> {
                  replaceRows();
                  commit(transaction);
                  return null;
                }));
    assertEquals(List.of("setAutoCommit false", "commit", "rollback", "setAutoCommit true"), calls);
    assertEquals(2, countRows());
  }

  @Test
  public void keepsAutoCommitOffWhenItWasOff() throws SQLException {
    sqlite.setAutoCommit(false);
    Transaction.run(failing(null), transaction -> null);
    assertEquals(List.of("setAutoCommit false", "rollback", "setAutoCommit false"), calls);
    assertFalse(sqlite.getAutoCommit());
  }

  @Test
  public void closesTheConnectionWhenTheRollbackFails() throws SQLException {
    var error = new IllegalStateException("the action failed");
    var thrown =
        assertThrows(
            SQLException.class,
            () ->
                Transaction.run(
                    failing("rollback"),
                    transaction -> {
                      throw error;
                    }));
    // Turning auto-commit on would commit what could not be rolled back.
    assertEquals(List.of("setAutoCommit false", "rollback", "close"), calls);
    assertTrue(sqlite.isClosed());
    assertEquals(
        "The transaction could not be rolled back, so the connection has been closed: rollback"
            + " failed",
        thrown.getMessage());
    assertEquals("08006", thrown.getSQLState());
    assertSame(error, thrown.getSuppressed()[0]);
  }

  @Test
  public void closesTheConnectionWhenAutoCommitStaysOff() throws SQLException {
    assertThrows(
        SQLException.class,
        () ->
            Transaction.run(
                failing("setAutoCommit true"),
                transaction -> {
                  commit(transaction);
                  return null;
                }));
    assertEquals(List.of("setAutoCommit false", "commit", "setAutoCommit true", "close"), calls);
    assertTrue(sqlite.isClosed());
  }

  private static void commit(Transaction transaction) {
    try {
      transaction.commit();
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  private void replaceRows() {
    try {
      execute(sqlite, "DELETE FROM t");
      execute(sqlite, "INSERT INTO t VALUES (3)");
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  private int countRows() throws SQLException {
    try (var statement = sqlite.createStatement();
        var rows = statement.executeQuery("SELECT COUNT(*) FROM t")) {
      rows.next();
      return rows.getInt(1);
    }
  }

  private static void execute(Connection connection, String sql) throws SQLException {
    try (var statement = connection.createStatement()) {
      statement.execute(sql);
    }
  }

  /** The SQLite connection, recording its calls, with {@code failingCall} failing. */
  private Connection failing(String failingCall) {
    return (Connection)
        Proxy.newProxyInstance(
            getClass().getClassLoader(),
            new Class<?>[] {Connection.class},
            (self, method, args) -> {
              if (!method.getName().equals("getAutoCommit")) {
                var call = method.getName() + (args == null ? "" : " " + args[0]);
                calls.add(call);
                if (call.equals(failingCall)) {
                  throw new SQLException(call + " failed", "08006");
                }
              }
              try {
                return method.invoke(sqlite, args);
              } catch (InvocationTargetException e) {
                throw e.getCause();
              }
            });
  }
}

package org.enso.database;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.SQLFeatureNotSupportedException;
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

  @Test
  public void aReadIsRolledBack() throws SQLException {
    Transaction.runRolledBack(
        failing(null),
        transaction -> {
          replaceRows();
          return null;
        });
    assertEquals(List.of("setAutoCommit false", "rollback", "setAutoCommit true"), calls);
    assertEquals(2, countRows());
  }

  @Test
  public void aReadThatThrowsIsRolledBack() throws SQLException {
    var error = new IllegalStateException("the read failed");
    var thrown =
        assertThrows(
            IllegalStateException.class,
            () ->
                Transaction.runRolledBack(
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
  public void aReadInsideAnOpenTransactionIsLeftToIt() throws SQLException {
    sqlite.setAutoCommit(false);
    replaceRows();
    Transaction.runRolledBack(failing(null), transaction -> null);
    assertEquals(List.of(), calls);
    assertEquals(1, countRows());
  }

  @Test
  public void aDriverWithoutTransactionsReadsPlainly() throws SQLException {
    readsPlainly(withoutTransactions(), List.of());
  }

  @Test
  public void aDriverThatDoesNotSayReadsPlainly() throws SQLException {
    for (var refusal : refusals()) {
      readsPlainly(refusing("getAutoCommit", refusal), List.of("getAutoCommit"));
      readsPlainly(refusing("getMetaData", refusal), List.of("getMetaData"));
      readsPlainly(refusing("setAutoCommit false", refusal), List.of("setAutoCommit false"));
    }
  }

  @Test
  public void aDriverWithoutRollbackKeepsTheConnection() throws SQLException {
    var refusals =
        List.<Throwable>of(
            new SQLFeatureNotSupportedException("no rollback"),
            new SQLException("no rollback", "0A000"),
            new UnsupportedOperationException("no rollback"),
            new AbstractMethodError("no rollback"));
    for (var refusal : refusals) {
      calls.clear();
      var ran = new boolean[1];
      Transaction.runRolledBack(
          refusing("rollback", refusal),
          transaction -> {
            ran[0] = true;
            return null;
          });
      assertTrue(ran[0]);
      assertEquals(List.of("setAutoCommit false", "rollback", "setAutoCommit true"), calls);
      assertFalse(sqlite.isClosed());
      assertTrue(sqlite.getAutoCommit());
    }
  }

  @Test
  public void aReadKeepsItsErrorWhenTheRollbackFails() throws SQLException {
    var error = new IllegalStateException("the connection was lost");
    var thrown =
        assertThrows(
            IllegalStateException.class,
            () ->
                Transaction.runRolledBack(
                    failing("rollback"),
                    transaction -> {
                      throw error;
                    }));
    assertSame(error, thrown);
    assertEquals("rollback failed", thrown.getSuppressed()[0].getCause().getMessage());
    assertTrue(sqlite.isClosed());
  }

  /** An error that the action returned, rather than threw. */
  @Test
  public void aReadKeepsTheErrorItReturnsWhenTheRollbackFails() throws SQLException {
    var ran = new boolean[1];
    Transaction.runRolledBack(
        failing("rollback"),
        transaction -> {
          transaction.fail();
          ran[0] = true;
          return null;
        });
    assertTrue(ran[0]);
    assertTrue(sqlite.isClosed());
  }

  @Test
  public void aReadSaysSoWhenOnlyTheRollbackFails() throws SQLException {
    var thrown =
        assertThrows(
            SQLException.class,
            () -> Transaction.runRolledBack(failing("rollback"), transaction -> null));
    assertEquals(
        "The transaction could not be rolled back, so the connection has been closed: rollback"
            + " failed",
        thrown.getMessage());
    assertTrue(sqlite.isClosed());
  }

  private static List<Throwable> refusals() {
    return List.of(
        new SQLFeatureNotSupportedException("refused"),
        new SQLException("refused"),
        new UnsupportedOperationException("refused"),
        new AbstractMethodError("refused"));
  }

  /** Checks that a read runs, and that no transaction is ended after it. */
  private void readsPlainly(Connection connection, List<String> expected) throws SQLException {
    calls.clear();
    var ran = new boolean[1];
    Transaction.runRolledBack(
        connection,
        transaction -> {
          ran[0] = true;
          return null;
        });
    assertTrue(ran[0]);
    assertEquals(expected, calls);
    assertFalse(sqlite.isClosed());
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
    return refusing(
        failingCall,
        failingCall == null ? null : new SQLException(failingCall + " failed", "08006"));
  }

  /**
   * The SQLite connection, with {@code refusedCall} throwing {@code refusal}. Its calls are
   * recorded, but for those that only ask something and are answered.
   */
  private Connection refusing(String refusedCall, Throwable refusal) {
    return proxy(
        Connection.class,
        (self, method, args) -> {
          var name = method.getName();
          var call = name + (args == null ? "" : " " + args[0]);
          var asks = name.equals("getAutoCommit") || name.equals("getMetaData");
          if (call.equals(refusedCall)) {
            calls.add(call);
            throw refusal;
          }
          if (!asks && !name.startsWith("is")) {
            calls.add(call);
          }
          return invoke(sqlite, method, args);
        });
  }

  private Connection withoutTransactions() {
    var connection = failing(null);
    return proxy(
        Connection.class,
        (self, method, args) -> {
          if (!method.getName().equals("getMetaData")) {
            return invoke(connection, method, args);
          }
          var metadata = sqlite.getMetaData();
          return proxy(
              DatabaseMetaData.class,
              (ignored, metadataMethod, metadataArgs) ->
                  metadataMethod.getName().equals("supportsTransactions")
                      ? false
                      : invoke(metadata, metadataMethod, metadataArgs));
        });
  }

  private <T> T proxy(Class<T> type, InvocationHandler handler) {
    return type.cast(
        Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {type}, handler));
  }

  private static Object invoke(Object target, Method method, Object[] args) throws Throwable {
    try {
      return method.invoke(target, args);
    } catch (InvocationTargetException e) {
      throw e.getCause();
    }
  }
}

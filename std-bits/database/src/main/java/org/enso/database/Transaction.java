package org.enso.database;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.function.Function;
import org.graalvm.polyglot.Value;

/**
 * A database transaction that is rolled back unless {@link #commit} was called.
 *
 * <p>See Note [A Transaction Ends In Java].
 */
public final class Transaction {
  /* Note [A Transaction Ends In Java]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * JDBC has no call that begins a transaction: auto-commit is turned off, and turned on again at
   * the end. Turning it on commits whatever is still open. So a transaction whose action ended
   * early must be rolled back first, whatever ended it, or its first half is kept.
   *
   * An action can end in ways that Enso code does not see. `Panic.catch Any` does not catch an
   * interrupt from the engine (`ThreadInterruptedException`, sent when an execution is interrupted
   * or a call times out), so a rollback in its handler is skipped. The destructor of
   * `Managed_Resource.bracket` does run after an interrupt, but a second interrupt can stop it.
   * Java's `finally` is skipped by neither, and no safepoint of the engine lies between the calls
   * below, so the whole end of the transaction is here.
   *
   * When the rollback fails, or auto-commit cannot be turned on again, the state of the connection
   * is unknown: the next statement could commit the half that should have gone, or never be
   * committed itself. The connection is closed then. The database rolls back what a closed
   * connection left open.
   */

  private final Connection connection;
  private boolean committed = false;

  private Transaction(Connection connection) {
    this.connection = connection;
  }

  /**
   * Runs {@code action} within a transaction. The action must call {@link #commit} at its end;
   * otherwise its changes are rolled back, whether it returned or threw.
   *
   * <p>The result is a {@code Value} and not an {@code Object} to keep what is specific to Enso,
   * such as warnings and dataflow errors.
   *
   * @throws SQLException if the transaction cannot be started, or if it cannot be ended cleanly; in
   *     the second case the connection has been closed
   */
  public static Value run(Connection connection, Function<Transaction, Value> action)
      throws SQLException {
    var defaultAutoCommit = connection.getAutoCommit();
    var transaction = new Transaction(connection);
    Throwable failure = null;
    try {
      connection.setAutoCommit(false);
      return action.apply(transaction);
    } catch (Throwable e) {
      failure = e;
      throw e;
    } finally {
      transaction.end(defaultAutoCommit, failure);
    }
  }

  /**
   * Runs {@code action}, which only reads, in a transaction that is rolled back however it ends, and
   * that the database is asked to keep read-only: nothing it writes is kept. A driver that cannot
   * make a connection read-only still has the transaction rolled back.
   */
  public static Value runRolledBack(Connection connection, Function<Transaction, Value> action)
      throws SQLException {
    var madeReadOnly = !isReadOnly(connection) && setReadOnly(connection, true);
    try {
      return run(connection, action);
    } finally {
      // A connection that stays read-only would refuse the writes that follow.
      if (madeReadOnly && !connection.isClosed() && !setReadOnly(connection, false)) {
        connection.close();
      }
    }
  }

  private static boolean isReadOnly(Connection connection) {
    try {
      return connection.isReadOnly();
    } catch (SQLException e) {
      return false;
    }
  }

  /** Returns whether the driver took it. */
  private static boolean setReadOnly(Connection connection, boolean readOnly) {
    try {
      connection.setReadOnly(readOnly);
      return true;
    } catch (SQLException e) {
      return false;
    }
  }

  /** Commits the transaction. If this throws, the transaction is rolled back. */
  public void commit() throws SQLException {
    connection.commit();
    committed = true;
  }

  private void end(boolean defaultAutoCommit, Throwable failure) throws SQLException {
    try {
      if (!committed) {
        connection.rollback();
      }
      connection.setAutoCommit(defaultAutoCommit);
    } catch (Throwable e) {
      var closed = closed(e);
      if (failure != null) {
        closed.addSuppressed(failure);
      }
      throw closed;
    }
  }

  /** Closes the connection because of {@code cause}, and returns the exception that says so. */
  private SQLException closed(Throwable cause) {
    var message =
        (committed
                ? "The transaction was committed, but the connection could not be reset"
                : "The transaction could not be rolled back")
            + ", so the connection has been closed: "
            + cause.getMessage();
    var exception =
        cause instanceof SQLException sql
            ? new SQLException(message, sql.getSQLState(), sql.getErrorCode(), sql)
            : new SQLException(message, cause);
    try {
      connection.close();
    } catch (Throwable e) {
      exception.addSuppressed(e);
    }
    return exception;
  }
}

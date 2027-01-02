package org.enso.database;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.SQLFeatureNotSupportedException;
import java.util.function.Function;
import org.enso.database.audit.LocalAuditedConnection;
import org.graalvm.polyglot.Value;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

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
   *
   * A read that is rolled back ({@link #runRolledBack}) differs: a driver that cannot roll back at
   * all keeps what was written, as it would without a transaction, and an error of the read is not
   * replaced by that of a rollback which failed, as when the connection is lost.
   */

  private static final Logger LOGGER = LoggerFactory.getLogger(Transaction.class);

  private final Connection connection;
  private boolean committed = false;
  private boolean failed = false;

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
   * Runs {@code action}, which is to read, in a transaction that is rolled back however it ends, so
   * that what it writes in the database is not kept.
   *
   * <p>It runs without one where there is none to end: a driver without transactions, or that
   * refuses to start one, and a connection whose auto-commit is already off, whose open transaction
   * is not ours to end.
   *
   * <p>An action that returns its error, instead of throwing it, must say so with {@link #fail}.
   *
   * @throws SQLException if the action ended well but the rollback failed; the connection has been
   *     closed
   */
  public static Value runRolledBack(Connection connection, Function<Transaction, Value> action)
      throws SQLException {
    var transaction = new Transaction(connection);
    // The two calls that begin and end it are not statements to audit: one entry says it all.
    var control = LocalAuditedConnection.unaudited(connection);
    if (!startsTransaction(control)) {
      return action.apply(transaction);
    }

    Value result;
    try {
      result = action.apply(transaction);
    } catch (Throwable e) {
      var notRolledBack = transaction.rollBackRead(control);
      if (notRolledBack != null) {
        e.addSuppressed(notRolledBack);
      }
      throw e;
    }

    var notRolledBack = transaction.rollBackRead(control);
    if (notRolledBack != null) {
      if (!transaction.failed) {
        throw notRolledBack;
      }
      // The action's own error says more, and is what is returned.
      LOGGER.warn("{}", notRolledBack.getMessage(), notRolledBack);
    }
    return result;
  }

  /** Turns auto-commit off, and says whether it did: only then is there a transaction to end. */
  private static boolean startsTransaction(Connection connection) {
    try {
      if (!connection.getAutoCommit() || !connection.getMetaData().supportsTransactions()) {
        return false;
      }
      connection.setAutoCommit(false);
      return true;
    } catch (SQLException | UnsupportedOperationException | AbstractMethodError e) {
      return false;
    }
  }

  /** Returns nothing, or why the connection had to be closed. */
  private SQLException rollBackRead(Connection control) {
    try {
      try {
        control.rollback();
      } catch (SQLException | UnsupportedOperationException | AbstractMethodError e) {
        // A driver without rollback keeps what was written, as it does without a transaction.
        if (e instanceof SQLException sql
            && !(sql instanceof SQLFeatureNotSupportedException)
            && !"0A000".equals(sql.getSQLState())) {
          throw sql;
        }
      }
      control.setAutoCommit(true);
      LocalAuditedConnection.auditStatement(connection, "transaction", "rollback after a read");
      return null;
    } catch (Throwable e) {
      return closed(e);
    }
  }

  /** Says that the action of {@link #runRolledBack} ends with an error that it returns. */
  public void fail() {
    failed = true;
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
